package chat

import "errors"

var ErrWorkspaceSourceChanged = errors.New("the teammate workspace is no longer available for this selection; refresh the profile and check the source conversation")

func (session Session) SharedWorkspace() bool {
	return session.Teammate != nil && session.Teammate.WorkspaceOriginID != ""
}

func (session Session) WorkspaceOrigin() string {
	if session.SharedWorkspace() {
		return session.Teammate.WorkspaceOriginID
	}
	return session.ID
}

// The only mutable part of a session's teammate binding is the transition
// from private to shared. Publish it atomically with the new conversation:
// both directions must stop treating edited files as system instructions.
func (source *Session) shareWorkspaceWith(next Session) error {
	if source.ID == "" || source.ID == next.ID || source.Teammate == nil || next.Teammate == nil ||
		source.Teammate.ID != next.Teammate.ID || source.ProjectID != next.ProjectID ||
		source.Teammate.MembershipRevision != next.Teammate.MembershipRevision ||
		source.WorkspaceMode != WorkspaceModePersistent || source.Workspace == "" || source.Workspace != next.Workspace ||
		source.TaskID == "" || source.LatestRunID == "" || source.LatestRunID != next.Teammate.WorkspaceSourceRunID ||
		source.WorkspaceOrigin() != next.Teammate.WorkspaceOriginID || source.Status != "completed" ||
		next.TaskID != "" || next.LatestRunID != "" || len(next.Messages) != 0 {
		return ErrWorkspaceSourceChanged
	}
	source.Teammate = cloneTeammateSnapshot(source.Teammate)
	source.Teammate.WorkspaceOriginID = source.WorkspaceOrigin()
	return nil
}
