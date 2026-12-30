package connectedapps

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/pkg/types"
)

// A frozen task attribution is necessary but insufficient. Both sides of a
// file share become ineligible, including tasks created before the share.
func (s *Service) eligible(task types.Task) bool {
	return s != nil && s.store != nil && task.OriginKind == "chat" && task.ProjectID == "" &&
		task.PersonalTeammateID != "" && task.OutcomeTeammateID() == task.PersonalTeammateID
}

func (s *Service) personal(ctx context.Context, task types.Task) bool {
	session, ok, err := s.chats.Get(ctx, task.OriginID)
	return err == nil && ok && session.ProjectID == "" && session.Teammate != nil && !session.SharedWorkspace() &&
		session.AgentID == chat.DefaultAgentID && session.NativeSessionID == "" && session.WorkspaceMode == chat.WorkspaceModePersistent &&
		(session.DriverKind == "" || session.DriverKind == chat.DefaultAgentID) && session.Teammate.ID == task.PersonalTeammateID
}

func (st Status) allows(op operation) bool {
	if op.app == st.ID+"_user" {
		return st.ReadAsMe && !op.write
	}
	return op.app == st.ID && ((op.write && st.Write) || (!op.write && st.Read))
}

func (s *Service) Grants(ctx context.Context, task types.Task) map[string]string {
	if !s.eligible(task) {
		return nil
	}
	statuses, err := s.List(ctx, task.PersonalTeammateID)
	if err != nil {
		return nil
	}
	grants := make(map[string]string)
	for _, op := range operations {
		for _, status := range statuses {
			if status.allows(op) {
				grants[op.name] = status.Revision
			}
		}
	}
	// Loading a session also loads its transcript. Avoid that cost on every
	// conversation with no enabled apps.
	if len(grants) == 0 || !s.personal(ctx, task) {
		return nil
	}
	return grants
}

func (s *Service) Execute(ctx context.Context, task types.Task, name, revision string, args json.RawMessage) (json.RawMessage, error) {
	op := lookup(name)
	if op.app == "" || revision == "" || !s.eligible(task) || !s.personal(ctx, task) {
		return nil, ErrUnavailable
	}
	owner, err := s.identity(ctx, task.PersonalTeammateID)
	if err != nil {
		return nil, ErrUnavailable
	}
	app, asMe := strings.CutSuffix(op.app, "_user")
	own, personal := accountKey(owner, app), accountKey(operator, app)
	rows, err := s.store.snapshot(ctx, []string{own, personal, accessKey(owner, app)})
	if err != nil {
		return nil, ErrUnavailable
	}
	st := s.status(owner, app, rows)
	if st.Revision != revision {
		return nil, ErrChanged
	}
	if !st.allows(op) {
		return nil, ErrUnavailable
	}
	key := own
	if asMe {
		key = personal
	}
	var secret SecretInput
	if err := s.open(key, rows[key], &secret); err != nil {
		return nil, err
	}
	return s.client.Execute(ctx, Credentials(secret), name, args)
}
