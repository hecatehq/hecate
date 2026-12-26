package taskstate

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

// TeammateActivityRun is the frozen attribution of one active native run.
// The caller still has to match the current roster, including role and revision.
type TeammateActivityRun struct {
	ProjectID, TeammateID, MembershipRevision, RoleID string
	SessionID, TaskID, RunID, Status, TurnID          string
	Goal                                              bool
}

// A goal run may outlive its watcher. Only the exact launch turn can
// establish which checkpoint that run belongs to.
func activityTurnID(packet json.RawMessage) string {
	var context struct {
		Refs struct {
			TurnID string `json:"turn_id"`
		} `json:"refs"`
	}
	if json.Unmarshal(packet, &context) != nil {
		return ""
	}
	return context.Refs.TurnID
}

// Use the same origin rules on both backends. Neither an unassigned task nor
// an old conversation starter can stand in for the actual recipient.
func activityRun(task *types.Task, runID, status string, goal bool) (TeammateActivityRun, bool) {
	owner := task.Teammate
	if task.ProjectID == "" {
		owner.TeammateID = task.PersonalTeammateID
	}
	scope := TeammateOutcomeScope{ProjectID: task.ProjectID, TeammateID: owner.TeammateID, MembershipRevision: owner.MembershipRevision, RoleID: owner.RoleID}
	parallel := task.OriginKind == types.ParallelTaskOrigin && strings.TrimSpace(task.OriginID) != "" &&
		task.ProjectID != "" && task.PersonalTeammateID == "" && task.WorkItemID == "" && task.AssignmentID == "" &&
		task.ExecutionKind == "agent_loop" && task.WorkflowMode == "" && task.TeammateRecall == nil
	if !scope.valid() || (!scope.matches(*task) && !isNativeResponsibility(task) && !parallel && task.OriginKind != types.TaskOriginTeammateReview) {
		return TeammateActivityRun{}, false
	}
	item := TeammateActivityRun{
		ProjectID: task.ProjectID, TeammateID: owner.TeammateID, RoleID: owner.RoleID,
		MembershipRevision: owner.MembershipRevision, TaskID: task.ID, RunID: runID, Status: status,
	}
	if task.OriginKind == "chat" {
		item.SessionID = task.OriginID
		item.Goal = goal && task.ProjectID != ""
	}
	return item, true
}

func (s *MemoryStore) ListTeammateActivity(ctx context.Context, projectID string, limit int) ([]TeammateActivityRun, error) {
	if limit <= 0 || projectID != strings.TrimSpace(projectID) {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var items []TeammateActivityRun
	// This index holds only nonterminal run IDs, already in byte order.
	for _, status := range []string{"awaiting_approval", "running", "queued"} {
		for _, id := range s.workspaceOwnerIDs {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			run := s.runs[id]
			if run.Status != status || run.ProjectID != projectID || run.TeammateAttempt == invalidAttempt ||
				run.WorkflowMode != "" || run.WorkflowVersion != "" {
				continue
			}
			task := s.tasks[run.TaskID]
			if task.ID != run.TaskID || task.ProjectID != projectID || task.WorkflowVersion != "" ||
				task.AssignmentID != run.AssignmentID || task.WorkItemID != run.WorkItemID {
				continue
			}
			if item, ok := activityRun(&task, id, status, run.GoalProviderInstance.Valid()); ok {
				if item.Goal {
					item.TurnID = activityTurnID(run.ContextPacket)
				}
				items = append(items, item)
				if len(items) == limit {
					return items, ctx.Err()
				}
			}
		}
	}
	return items, ctx.Err()
}

func (s *SQLiteStore) ListTeammateActivity(ctx context.Context, projectID string, limit int) ([]TeammateActivityRun, error) {
	if limit <= 0 || projectID != strings.TrimSpace(projectID) {
		return nil, nil
	}
	cast, collation := "", ""
	// ->> alone would turn a JSON number into a plausible string ID.
	stringTurn := `json_type(r.payload, '$.ContextPacket.refs.turn_id') = 'text'`
	if s.client.Dialect() == storage.DialectPostgres {
		cast, collation = "::json", ` COLLATE "C"`
		stringTurn = `json_typeof(r.payload::json -> 'ContextPacket' -> 'refs' -> 'turn_id') = 'string'`
	}
	member := fmt.Sprintf(`t.payload%[1]s -> 'Teammate' ->> 'TeammateID' <> ''
		AND t.payload%[1]s -> 'Teammate' ->> 'RoleID' IS NOT NULL
		AND t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision' <> ''
		AND COALESCE(t.payload%[1]s ->> 'PersonalTeammateID','') = ''`, cast)
	if projectID == "" {
		member = fmt.Sprintf(`t.payload%[1]s -> 'Teammate' IS NULL
			AND t.payload%[1]s ->> 'PersonalTeammateID' <> ''`, cast)
	}
	// Select only active metadata, not prompts, connection pins or run output.
	// An upsert can replace a payload without changing indexed task_id/number.
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT t.id, r.id, r.status, t.payload%[1]s ->> 'OriginKind', t.payload%[1]s ->> 'OriginID',
		       t.payload%[1]s ->> 'WorkItemID', t.payload%[1]s ->> 'AssignmentID',
		       COALESCE(t.payload%[1]s ->> 'PersonalTeammateID',''),
		       COALESCE(t.payload%[1]s -> 'Teammate' ->> 'TeammateID',''),
		       COALESCE(t.payload%[1]s -> 'Teammate' ->> 'RoleID',''),
		       COALESCE(t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision',''),
		       COALESCE(r.payload%[1]s -> 'GoalProviderInstance' ->> 'id' <> ''
		          AND r.payload%[1]s -> 'GoalProviderInstance' ->> 'kind' IN ('configuration','runtime'),false),
		       CASE WHEN %[6]s THEN r.payload%[1]s -> 'ContextPacket' -> 'refs' ->> 'turn_id' ELSE '' END
		FROM %[2]s r JOIN %[3]s t ON t.id = r.task_id
		WHERE r.status IN ('awaiting_approval','running','queued')
		  AND t.payload%[1]s ->> 'ProjectID' = ?
		  AND %[4]s
		  AND t.payload%[1]s ->> 'ID' = t.id
		  AND r.payload%[1]s ->> 'ID' = r.id AND r.payload%[1]s ->> 'TaskID' = t.id
		  AND CAST(r.payload%[1]s ->> 'Number' AS TEXT) = CAST(r.number AS TEXT)
		  AND r.payload%[1]s ->> 'ProjectID' = t.payload%[1]s ->> 'ProjectID'
		  AND r.payload%[1]s ->> 'WorkItemID' = t.payload%[1]s ->> 'WorkItemID'
		  AND r.payload%[1]s ->> 'AssignmentID' = t.payload%[1]s ->> 'AssignmentID'
		  AND t.payload%[1]s ->> 'ExecutionKind' = 'agent_loop'
		  AND t.payload%[1]s ->> 'WorkflowMode' = '' AND t.payload%[1]s ->> 'WorkflowVersion' = ''
		  AND r.payload%[1]s ->> 'WorkflowMode' = '' AND r.payload%[1]s ->> 'WorkflowVersion' = ''
		  AND (t.payload%[1]s ->> 'OriginKind' NOT IN ('','teammate_parallel') OR t.payload%[1]s -> 'TeammateRecall' IS NULL)
		ORDER BY CASE r.status WHEN 'awaiting_approval' THEN 0 WHEN 'running' THEN 1 ELSE 2 END, r.id%[5]s
	`, cast, s.runsTable, s.tasksTable, member, collation, stringTurn), projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []TeammateActivityRun
	// Apply the limit after validating attribution so rejected rows never
	// displace work within scope.
	for len(items) < limit && rows.Next() {
		task := types.Task{ProjectID: projectID, ExecutionKind: "agent_loop"}
		var runID, status, turnID string
		var goal bool
		if err := rows.Scan(&task.ID, &runID, &status, &task.OriginKind, &task.OriginID, &task.WorkItemID, &task.AssignmentID,
			&task.PersonalTeammateID, &task.Teammate.TeammateID, &task.Teammate.RoleID, &task.Teammate.MembershipRevision, &goal, &turnID); err != nil {
			return nil, err
		}
		if item, ok := activityRun(&task, runID, status, goal); ok {
			if item.Goal {
				item.TurnID = turnID
			}
			items = append(items, item)
		}
	}
	return items, rows.Err()
}
