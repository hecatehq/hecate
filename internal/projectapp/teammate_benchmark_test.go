package projectapp

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/pkg/types"
)

type checkArm func(context.Context, types.ChatRequest, func(context.Context) error) (string, error)

func (f checkArm) CheckTeammateBenchmark(ctx context.Context, req types.ChatRequest, guard func(context.Context) error) (string, error) {
	return f(ctx, req, guard)
}

func TestBenchmarks_PairedChecksHaveNoTaskOrLearning(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: "personal"}
	route := testRecallRoute()
	book := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "In the main repo use Bun."})
	read := func(ctx context.Context) (RecallReview, error) { return r.ReviewRecall(ctx, scope, route) }
	review, err := read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cases := []BenchmarkCase{{"Main package manager?", "Bun"}, {"Which tool does package-lock.json use?", "npm"}, {"2+2?", "4"}}
	var b Benchmarks
	token, err := b.Preview(review, cases)
	if err != nil || token == "" || token == review.token {
		t.Fatal("missing separate confirmation")
	}
	calls := 0
	check := checkArm(func(ctx context.Context, req types.ChatRequest, authorize func(context.Context) error) (string, error) {
		if err := authorize(ctx); err != nil {
			t.Fatal(err)
		}
		i := calls / 2
		with := (i+calls)%2 == 1
		calls++
		if req.MaxTokens != 64 || len(req.Tools) > 0 || req.Model != route.Model || req.Scope.ProviderHint != route.Provider ||
			req.Messages[0].Content != benchmarkPrompt || req.Messages[len(req.Messages)-1].Content != cases[i].Question ||
			req.Requirements.ProviderInstance != route.Instance || providerdispatch.HasTeammateRecall(ctx) != with {
			t.Fatal("unpaired fixture")
		}
		wire, err := providerdispatch.PrepareTeammateRecall(ctx, types.RouteDecision{Provider: route.Provider, Model: route.Model, ProviderInstance: route.Instance}, req)
		if err != nil || (with && (len(wire.Messages) != 3 || !strings.Contains(wire.Messages[1].Content, "In the main repo use Bun."))) ||
			(!with && len(wire.Messages) != 2) {
			t.Fatal("unexpected lesson or history")
		}
		if i == 2 {
			return "4", nil
		}
		if with {
			return "Bun", nil
		}
		return "npm", nil
	})
	got, err := b.Run(ctx, token, cases, read, check)
	want := []BenchmarkPair{{"fail", "pass"}, {"pass", "fail"}, {"pass", "pass"}}
	if err != nil || got.StopReason != "" || !slices.Equal(got.Results, want) || calls != 6 {
		t.Fatalf("paired results %+v, calls %d, err %v", got, calls, err)
	}
	if _, err := b.Run(ctx, token, cases, read, check); !errors.Is(err, types.ErrTeammateRecallStale) || calls != 6 {
		t.Fatal("replayed consumed review")
	}
	after, err := r.ReadMemory(ctx, scope)
	if err != nil || after.Book.Revision != book.Revision {
		t.Fatal("benchmark changed notebook")
	}
}

func TestBenchmarks_SingleActiveComparison(t *testing.T) {
	ctx := t.Context()
	var b Benchmarks
	r := Roster{Store: projectruntime.NewMemoryStore()}
	scope := ExperienceScope{TeammateID: "personal"}
	confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "Use Bun."})
	read := func(ctx context.Context) (RecallReview, error) { return r.ReviewRecall(ctx, scope, testRecallRoute()) }
	review, err := read(ctx)
	if err != nil {
		t.Fatal(err)
	}
	cases := []BenchmarkCase{{"Manager?", "Bun"}}
	first, _ := b.Preview(review, cases)
	second, _ := b.Preview(review, cases)
	started, release := make(chan struct{}, 1), make(chan struct{})
	defer close(release)
	finished := make(chan error, 1)
	go func() {
		_, err := b.Run(ctx, first, cases, read, checkArm(func(ctx context.Context, _ types.ChatRequest, _ func(context.Context) error) (string, error) {
			started <- struct{}{}
			<-release
			return "", errors.New("stop")
		}))
		finished <- err
	}()
	select {
	case <-started:
	case err := <-finished:
		t.Fatalf("first comparison rejected: %v", err)
	}
	if _, err := b.Run(ctx, first, cases, read, nil); !errors.Is(err, types.ErrTeammateRecallStale) {
		t.Fatal("review authorized twice")
	}
	if _, err := b.Run(ctx, second, cases, read, nil); !errors.Is(err, ErrBenchmarkBusy) {
		t.Fatal("second comparison started in parallel")
	}
	release <- struct{}{}
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
}

func TestBenchmarks_StopAtBoundary(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx := t.Context()
		r := Roster{Store: projectruntime.NewMemoryStore()}
		scope := ExperienceScope{TeammateID: "personal"}
		book := confirmLesson(t, r, scope, MemoryChange{Action: "add", Text: "Use Bun."})
		read := func(ctx context.Context) (RecallReview, error) { return r.ReviewRecall(ctx, scope, testRecallRoute()) }
		review, err := read(ctx)
		if err != nil {
			t.Fatal(err)
		}
		cases := []BenchmarkCase{{"Manager?", "Bun"}, {"Lockfile?", "bun.lock"}}
		var b Benchmarks
		for _, mode := range []string{"expired", "limit", "unavailable", "changed"} {
			token, err := b.Preview(review, cases)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "expired" {
				time.Sleep(5 * time.Minute)
			}
			calls := 0
			check := checkArm(func(ctx context.Context, req types.ChatRequest, guard func(context.Context) error) (string, error) {
				if err := guard(ctx); err != nil {
					return "", err
				}
				calls++
				switch mode {
				case "limit":
					<-ctx.Done()
				case "unavailable":
					return "", errors.New("secret")
				case "changed":
					confirmLesson(t, r, scope, MemoryChange{Action: "pause", ExpectedRevision: book.Revision, LessonID: book.Lessons[0].ID})
				}
				return "Bun", nil
			})
			got, err := b.Run(ctx, token, cases, read, check)
			if mode == "expired" {
				if !errors.Is(err, types.ErrTeammateRecallStale) || calls != 0 {
					t.Fatal("expired review ran")
				}
				continue
			}
			want := BenchmarkPair{"inconclusive", "not_run"}
			if mode == "changed" {
				want = BenchmarkPair{"pass", "inconclusive"}
			}
			if calls != 1 || err != nil || got.StopReason != mode || !slices.Equal(got.Results, []BenchmarkPair{want, {"not_run", "not_run"}}) {
				t.Fatalf("%s: calls=%d result=%+v err=%v", mode, calls, got, err)
			}
		}
	})
}
