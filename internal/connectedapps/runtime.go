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

// Action carries a live model check scoped to the call that the operator
// reviewed. The runtime supplies it directly, never through an API field.
type Action struct {
	Name         string
	Revision     string
	Arguments    json.RawMessage
	ModelCurrent func() bool `json:"-"`
}

func (s *Service) Execute(ctx context.Context, task types.Task, action Action) (json.RawMessage, error) {
	op := lookup(action.Name)
	key, row, err := s.authorizedAccount(ctx, task, op, action.Revision)
	if err != nil {
		return nil, err
	}
	var secret SecretInput
	if err := s.open(key, row, &secret); err != nil {
		return nil, err
	}
	client := s.client
	client.authorize = func(ctx context.Context) error {
		if _, _, err := s.authorizedAccount(ctx, task, op, action.Revision); err != nil {
			return err
		}
		if action.ModelCurrent == nil || !action.ModelCurrent() {
			return ErrChanged
		}
		return nil
	}
	return client.Execute(ctx, Credentials(secret), action.Name, action.Arguments)
}

func (s *Service) authorizedAccount(ctx context.Context, task types.Task, op operation, revision string) (string, record, error) {
	if op.app == "" || revision == "" || !s.eligible(task) || !s.personal(ctx, task) {
		return "", record{}, ErrUnavailable
	}
	owner, err := s.identity(ctx, task.PersonalTeammateID)
	if err != nil {
		return "", record{}, ErrUnavailable
	}
	app, asMe := strings.CutSuffix(op.app, "_user")
	own, personal := accountKey(owner, app), accountKey(operator, app)
	rows, err := s.store.snapshot(ctx, []string{own, personal, accessKey(owner, app)})
	if err != nil {
		return "", record{}, ErrUnavailable
	}
	st := s.status(owner, app, rows)
	if st.Revision != revision {
		return "", record{}, ErrChanged
	}
	if !st.allows(op) {
		return "", record{}, ErrUnavailable
	}
	if asMe {
		return personal, rows[personal], nil
	}
	return own, rows[own], nil
}
