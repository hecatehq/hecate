package profiler

import (
	"fmt"
	"slices"
	"sync"
	"testing"
	"time"
)

func TestInMemoryTracer_CompletedLimitKeepsActiveTraces(t *testing.T) {
	t.Parallel()
	tr := NewInMemoryTracerWithLimit(nil, 2)
	slow := tr.Start("slow")
	first := tr.Start("first")
	second := tr.Start("second")
	last := tr.Start("last")
	last.Finalize()
	first.Finalize()
	first.Finalize()
	if got := tr.List(0); !slices.Equal(got, []*Trace{last, second, first, slow}) {
		t.Fatal("active requests counted against the limit")
	}

	second.Finalize()
	if _, ok := tr.Get("first"); ok {
		t.Fatal("oldest completed trace still present")
	}
	if got, ok := tr.Get("slow"); !ok || got != slow {
		t.Fatal("active trace was evicted")
	}
	if got := tr.List(2); !slices.Equal(got, []*Trace{last, second}) {
		t.Fatal("wrong start order")
	}
	slow.Finalize()
	if got := tr.List(0); !slices.Equal(got, []*Trace{last, second}) {
		t.Fatal("late finish displaced a newer trace")
	}
}

func TestInMemoryTracer_DefaultAndUnlimitedHistory(t *testing.T) {
	t.Parallel()
	otel := NewOTelTracer(nil)
	for _, tc := range []struct {
		name   string
		tracer *InMemoryTracer
		want   int
	}{
		{"default", NewInMemoryTracer(otel), 2000},
		{"unlimited", NewInMemoryTracerWithLimit(otel, 0), 2001},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for i := range 2001 {
				tc.tracer.Start(fmt.Sprint(i)).Finalize()
			}
			if got := len(tc.tracer.List(0)); got != tc.want {
				t.Fatalf("history length = %d, want %d", got, tc.want)
			}
			if _, ok := tc.tracer.Get("0"); ok != (tc.want == 2001) {
				t.Fatal("unexpected oldest trace availability")
			}
			if _, ok := tc.tracer.Get("2000"); !ok {
				t.Fatal("latest trace missing")
			}
		})
	}
}

func TestInMemoryTracer_PruneReleasesExpiredReferences(t *testing.T) {
	t.Parallel()
	tr := NewInMemoryTracerWithLimit(nil, 0)
	old := time.Now().Add(-2 * time.Hour)
	active := tr.Start("active")
	active.StartedAt = old
	for i := range 3 {
		trace := tr.Start(fmt.Sprint(i))
		trace.StartedAt = old
		trace.Finalize()
	}
	kept := tr.Start("recent")
	kept.Finalize()
	backing := tr.traces
	deleted, err := tr.Prune(t.Context(), time.Hour, 0)
	if err != nil || deleted != 3 || !slices.Equal(tr.List(0), []*Trace{kept, active}) {
		t.Fatalf("age prune deleted %d snapshots, want three expired and no active ones: %v", deleted, err)
	}
	for _, trace := range backing[2:] {
		if trace != nil {
			t.Fatal("pruning retained a reference beyond the history length")
		}
	}
	newer := tr.Start("newer")
	newer.Finalize()
	if n, err := tr.Prune(t.Context(), 0, 1); err != nil || n != 1 || !slices.Equal(tr.List(0), []*Trace{newer, active}) {
		t.Fatalf("count prune deleted %d snapshots, want one and no active ones: %v", n, err)
	}
	active.Finalize()
	if n, err := tr.Prune(t.Context(), time.Hour, 0); err != nil || n != 1 {
		t.Fatalf("finished trace did not expire: %d %v", n, err)
	}
}

func TestInMemoryTracer_ConcurrentHistory(t *testing.T) {
	t.Parallel()
	const limit = 7
	tr := NewInMemoryTracerWithLimit(NewOTelTracer(nil), limit)
	held := tr.Start("held")
	var wg sync.WaitGroup
	for i := range 4 {
		wg.Go(func() {
			for j := range 40 {
				trace := tr.Start(fmt.Sprintf("%d-%d", i, j))
				trace.Finalize()
				if j%5 == 0 {
					if _, err := tr.Prune(t.Context(), time.Hour, limit); err != nil {
						t.Error(err)
					}
					if got, ok := tr.Get("held"); !ok || got != held {
						t.Error("active request not found")
					}
					_ = tr.List(limit)
				}
			}
		})
	}
	wg.Wait()
	held.Finalize()
	if got := len(tr.List(0)); got != limit {
		t.Fatalf("history length = %d, want %d", got, limit)
	}
}
