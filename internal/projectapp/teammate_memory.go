package projectapp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/projectruntime"
)

var ErrLesson = errors.New("invalid private lesson change")

// MemoryChange represents an explicit operator decision, never model output.
// Replacement wording does not inherit approval to cross project boundaries.
type MemoryChange struct {
	ShareID, RecipientID, RecipientMembershipRevision string
	Version                                           int
	Action, ExpectedRevision, LessonID, Text          string
	SuggestionID                                      string
	ExpiresAt                                         time.Time
	Reusable                                          bool
}

type MemoryView struct {
	Shares        []projectruntime.LessonShare
	Received      []ReceivedLesson
	Book          projectruntime.TeammateMemory
	AsOf          time.Time
	PreviewDigest string
	PriorStatus   string
}

func LessonStatus(lesson projectruntime.TeammateLesson, scope ExperienceScope, now time.Time) string {
	v := lesson.Versions[len(lesson.Versions)-1]
	switch {
	case !v.ExpiresAt.IsZero() && !now.Before(v.ExpiresAt):
		return "expired"
	case v.MembershipRevision != scope.MembershipRevision || lesson.EvidenceStale:
		return "needs_review"
	case lesson.Paused:
		return "paused"
	default:
		return "saved"
	}
}

func (r Roster) loadMemory(ctx context.Context, scope ExperienceScope) (projectruntime.RosterMember, projectruntime.TeammateMemory, error) {
	owner, err := r.ResolveExperience(ctx, scope)
	if err != nil {
		return owner, projectruntime.TeammateMemory{}, err
	}
	book, err := r.Store.GetTeammateMemory(ctx, owner)
	for _, l := range book.Lessons {
		if len(l.Versions) == 0 || l.ID == "" {
			return owner, projectruntime.TeammateMemory{}, errors.New("invalid private lesson record")
		}
	}
	return owner, book, err
}

func (r Roster) ReadMemory(ctx context.Context, scope ExperienceScope) (MemoryView, error) {
	owner, book, err := r.loadMemory(ctx, scope)
	if err != nil {
		return MemoryView{}, err
	}
	return r.memoryView(ctx, owner, book)
}

// An empty digest requests a read-only preview. The confirmation digest is
// an optimistic precondition, not authorization. Re-check the active owner,
// current revision and applicability before writing the reviewed change.
func (r Roster) ChangeMemory(ctx context.Context, scope ExperienceScope, change MemoryChange, digest string) (MemoryView, error) {
	owner, book, err := r.loadMemory(ctx, scope)
	if err != nil {
		return MemoryView{}, err
	}
	if change.ExpectedRevision != book.Revision {
		return MemoryView{}, projectruntime.ErrMemoryChanged
	}
	if change.Action == "share" || change.Action == "retire" {
		return r.changeShare(ctx, owner, book, change, digest)
	}
	if change.ShareID != "" || change.RecipientID != "" || change.RecipientMembershipRevision != "" || change.Version != 0 {
		return MemoryView{}, ErrLesson
	}
	now := time.Now().UTC()
	i := slices.IndexFunc(book.Lessons, func(l projectruntime.TeammateLesson) bool { return l.ID == change.LessonID })
	status := ""
	if i >= 0 {
		status = LessonStatus(book.Lessons[i], scope, now)
	}
	raw, err := json.Marshal([]any{"lesson-v1", scope, change, status})
	if err != nil {
		return MemoryView{}, ErrLesson
	}
	sum := sha256.Sum256(raw)
	expected := hex.EncodeToString(sum[:])
	if digest != "" && digest != expected {
		return MemoryView{}, projectruntime.ErrMemoryChanged
	}
	if err := change.apply(&book, i, status, scope, now); err != nil {
		if digest != "" {
			return MemoryView{}, projectruntime.ErrMemoryChanged
		}
		return MemoryView{}, err
	}
	// Complete fallible projection reads before committing. A failure to
	// read a share must never report a committed edit as unsuccessful.
	view, err := r.memoryView(ctx, owner, book)
	if err != nil {
		return MemoryView{}, err
	}
	if digest == "" {
		view.PreviewDigest, view.PriorStatus = expected, status
		return view, nil
	}
	view.Book.Revision = rand.Text()
	if err := r.Store.CompareAndSetTeammateMemory(ctx, owner, change.ExpectedRevision, view.Book); err != nil {
		return MemoryView{}, err
	}
	return view, nil
}

func validLessonText(text string) bool {
	return text != "" && len(text) <= 1024 && utf8.ValidString(text) && !strings.ContainsFunc(text, func(r rune) bool {
		return unicode.Is(unicode.Bidi_Control, r) || (unicode.IsControl(r) && r != '\n' && r != '\t')
	})
}

func (c MemoryChange) apply(book *projectruntime.TeammateMemory, i int, status string, scope ExperienceScope, now time.Time) error {
	if c.Action == "accept" || c.Action == "dismiss" {
		return c.decidePackage(book, scope, now)
	}
	if c.SuggestionID != "" {
		return ErrLesson
	}
	if c.Action != "add" && i < 0 {
		return ErrLesson
	}
	if c.Action == "correct" || c.Action == "forget" {
		l := &book.Lessons[i]
		v := l.Versions[len(l.Versions)-1]
		// An explicit correction or deletion outranks future inferences.
		// Retain only the suppression marker, not the underlying evidence.
		if v.PackageDirectory != "" && v.MembershipRevision == scope.MembershipRevision {
			for j, p := range book.Packages {
				if p.Directory == v.PackageDirectory && p.MembershipRevision == scope.MembershipRevision {
					book.Packages[j] = projectruntime.PackageEvidence{Directory: p.Directory, MembershipRevision: p.MembershipRevision, Muted: true}
				}
			}
		}
		l.EvidenceStale = false
	}
	if c.Action == "add" || c.Action == "correct" {
		text := strings.TrimSpace(c.Text)
		if !validLessonText(text) || (c.Reusable && scope.ProjectID != "") || (!c.ExpiresAt.IsZero() && !c.ExpiresAt.After(now)) {
			return ErrLesson
		}
		if c.Action == "add" {
			if c.LessonID != "" || len(book.Lessons) >= 20 {
				return ErrLesson
			}
			i = len(book.Lessons)
			book.Lessons = append(book.Lessons, projectruntime.TeammateLesson{ID: rand.Text()})
		}
		l := &book.Lessons[i]
		if len(l.Versions) >= 10 {
			return ErrLesson
		}
		l.Paused = false
		l.Versions = append(l.Versions, projectruntime.TeammateLessonVersion{
			Source: "operator", Text: text, Reusable: c.Reusable, MembershipRevision: scope.MembershipRevision,
			CreatedAt: now, ExpiresAt: c.ExpiresAt.UTC(),
		})
		return nil
	}
	if c.Text != "" || c.Reusable || !c.ExpiresAt.IsZero() {
		return ErrLesson
	}
	switch {
	case c.Action == "pause" && status == "saved":
		book.Lessons[i].Paused = true
		book.Lessons[i].RecallGeneration = rand.Text()
	case c.Action == "resume" && status == "paused":
		book.Lessons[i].Paused = false
	case c.Action == "forget":
		book.Lessons = slices.Delete(book.Lessons, i, i+1)
	default:
		return ErrLesson
	}
	return nil
}
