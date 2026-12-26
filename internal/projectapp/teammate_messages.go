package projectapp

import (
	"context"
	"crypto/rand"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/hecatehq/hecate/internal/projectruntime"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

var ErrMessageUnavailable = errors.New("the reviewed answer is unavailable or has changed")

type MessageReader interface {
	GetTask(context.Context, string) (types.Task, bool, error)
	GetRun(context.Context, string, string) (types.TaskRun, bool, error)
	ListArtifacts(context.Context, taskstate.ArtifactFilter) ([]types.TaskArtifact, error)
}

// A message never has launch authority. Opening one just resolves the
// operator-reviewed source, without mutating tasks, conversations or notebooks.
type Mailbox struct {
	Roster Roster
	Tasks  MessageReader
}

type MessageRequest struct {
	Recipient                               ExperienceScope
	SenderID, SenderRevision, TaskID, RunID string
}

type MessageReview struct {
	Reference projectruntime.TeammateMessage
	Excerpt   string
	Truncated bool
}

func (b Mailbox) Preview(ctx context.Context, c MessageRequest) (MessageReview, error) {
	if c.Recipient.ProjectID == "" || c.SenderID == c.Recipient.TeammateID || !messageRef(c.TaskID) || !messageRef(c.RunID) {
		return MessageReview{}, projectruntime.ErrInvalid
	}
	to, err := b.Roster.ResolveExperience(ctx, c.Recipient)
	if err != nil {
		return MessageReview{}, err
	}
	from, err := b.Roster.ResolveExperience(ctx, ExperienceScope{ProjectID: to.ProjectID, TeammateID: c.SenderID, MembershipRevision: c.SenderRevision})
	if err != nil {
		return MessageReview{}, err
	}
	return b.review(ctx, projectruntime.TeammateMessage{Source: from, Recipient: to, TaskID: c.TaskID, RunID: c.RunID})
}

func messageRef(id string) bool {
	return id != "" && len(id) <= 256 && strings.TrimSpace(id) == id && !strings.ContainsRune(id, 0)
}

func (b Mailbox) Deliver(ctx context.Context, c MessageRequest, digest string) (projectruntime.TeammateMessage, error) {
	var zero projectruntime.TeammateMessage
	if digest == "" {
		return zero, projectruntime.ErrInvalid
	}
	review, err := b.Preview(ctx, c)
	if err != nil {
		return zero, err
	}
	m := review.Reference
	if digest != m.Digest {
		return zero, ErrMessageUnavailable
	}
	m.ID, m.CreatedAt = rand.Text(), time.Now().UTC().Truncate(time.Microsecond)
	if err := b.Roster.Store.DeliverTeammateMessage(ctx, m); err != nil {
		return zero, err
	}
	return m, nil
}

func (b Mailbox) List(ctx context.Context, scope ExperienceScope) ([]projectruntime.TeammateMessage, error) {
	owner, err := b.Roster.ResolveExperience(ctx, scope)
	if err != nil {
		return nil, err
	}
	return b.Roster.Store.ListTeammateMessages(ctx, owner)
}

func (b Mailbox) Open(ctx context.Context, scope ExperienceScope, id string) (MessageReview, error) {
	rows, err := b.List(ctx, scope)
	if err != nil {
		return MessageReview{}, err
	}
	i := slices.IndexFunc(rows, func(row projectruntime.TeammateMessage) bool { return row.ID == id })
	if i < 0 {
		return MessageReview{}, projectruntime.ErrNotFound
	}
	m := rows[i]
	review, err := b.review(ctx, m)
	if err != nil {
		return MessageReview{}, err
	}
	if review.Reference.Digest != m.Digest {
		return MessageReview{}, ErrMessageUnavailable
	}
	// Dismissal or departure can race the Task lookup across stores.
	rows, err = b.Roster.Store.ListTeammateMessages(ctx, m.Recipient)
	if err != nil {
		return MessageReview{}, err
	}
	if !slices.Contains(rows, m) {
		return MessageReview{}, projectruntime.ErrNotFound
	}
	return review, nil
}

func (b Mailbox) Dismiss(ctx context.Context, scope ExperienceScope, id string) error {
	owner, err := b.Roster.ResolveExperience(ctx, scope)
	if err != nil {
		return err
	}
	return b.Roster.Store.DismissTeammateMessage(ctx, owner, id)
}

func (b Mailbox) review(ctx context.Context, m projectruntime.TeammateMessage) (MessageReview, error) {
	var zero MessageReview
	t, ok, err := b.Tasks.GetTask(ctx, m.TaskID)
	if err != nil {
		return zero, err
	}
	from, to := m.Source, m.Recipient
	if !ok || t.ID != m.TaskID || t.ProjectID != from.ProjectID || t.ExecutionKind != "agent_loop" || t.WorkflowMode != "" || t.WorkflowVersion != "" ||
		t.PersonalTeammateID != "" || t.Teammate.TeammateID != from.TeammateID || t.Teammate.RoleID != from.RoleID ||
		t.Teammate.MembershipRevision != from.MembershipRevision || (!t.IsTeammateResponsibility() && t.OutcomeTeammateID() != from.TeammateID) {
		return zero, ErrMessageUnavailable
	}
	run, ok, err := b.Tasks.GetRun(ctx, m.TaskID, m.RunID)
	if err != nil {
		return zero, err
	}
	if !ok || run.ID != m.RunID || run.TaskID != t.ID || run.ProjectID != t.ProjectID || run.WorkItemID != t.WorkItemID || run.AssignmentID != t.AssignmentID ||
		run.WorkflowMode != "" || run.WorkflowVersion != "" || run.Status != "completed" {
		return zero, ErrMessageUnavailable
	}
	// Refuse ambiguous summaries; never fall back to a later run, tool output,
	// transcript, approval or private memory content.
	summaries, err := b.Tasks.ListArtifacts(ctx, taskstate.ArtifactFilter{TaskID: t.ID, RunID: run.ID, Kind: "summary", Limit: 2})
	if err != nil {
		return zero, err
	}
	if len(summaries) != 1 {
		return zero, ErrMessageUnavailable
	}
	a := summaries[0]
	if a.ID == "" || a.TaskID != t.ID || a.RunID != run.ID || a.Kind != "summary" || a.Name != "agent-final-answer.txt" ||
		a.MimeType != "text/plain" || a.StorageKind != "inline" || a.Status != "ready" {
		return zero, ErrMessageUnavailable
	}
	excerpt, short := messageExcerpt(a.ContentText)
	if excerpt == "" {
		return zero, ErrMessageUnavailable
	}
	m.Digest = shareDigest("teammate-message-v1", from.ProjectID, from.TeammateID, from.RoleID, from.MembershipRevision, to.TeammateID,
		to.RoleID, to.MembershipRevision, t.ID, run.ID, a.ID, a.ContentText, excerpt, short)
	return MessageReview{Reference: m, Excerpt: excerpt, Truncated: short}, nil
}

// Keep the preview inert, with all line separators visible for quoting.
func messageExcerpt(answer string) (string, bool) {
	const limit = 1600
	text := strings.TrimSpace(strings.NewReplacer("\r\n", "\n", "\r", "\n", "\u2028", "\n", "\u2029", "\n").Replace(answer))
	var out strings.Builder
	lines, n := 1, 0
	for _, r := range text {
		if n == limit || (r == '\n' && lines == 16) {
			return out.String(), true
		}
		if r == '\n' {
			lines++
		} else if r != '\t' && (unicode.IsControl(r) || unicode.Is(unicode.Cf, r)) {
			r = unicode.ReplacementChar
		}
		out.WriteRune(r)
		n++
	}
	return out.String(), false
}
