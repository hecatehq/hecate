package taskstate

import (
	"context"
	"fmt"
	"slices"
	"sort"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

func (f TaskFilter) validResponsibilityScope() bool {
	return f.ProjectID != nil && f.Responsibility != nil && f.Responsibility.TeammateID != types.PersonalTeammateID &&
		hasTeammateScope(*f.ProjectID, *f.Responsibility)
}

func isNativeResponsibility(task *types.Task) bool {
	return task.IsTeammateResponsibility() && task.PersonalTeammateID == "" && task.TeammateRecall == nil &&
		task.ExecutionKind == "agent_loop" && task.WorkflowMode == "" && task.WorkflowVersion == ""
}

func (s *MemoryStore) listResponsibilitiesLocked(ctx context.Context, filter TaskFilter) ([]types.Task, error) {
	if !filter.validResponsibilityScope() {
		return nil, nil
	}
	member := *filter.Responsibility
	// Keep only the newest matching IDs, not copies of every task body.
	var ids []string
	for id, task := range s.tasks {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if task.ID != id || (filter.Status != "" && task.Status != filter.Status) ||
			task.ProjectID != *filter.ProjectID || task.Teammate.TeammateID != member.TeammateID ||
			task.Teammate.RoleID != member.RoleID || task.Teammate.MembershipRevision != member.MembershipRevision ||
			!isNativeResponsibility(&task) {
			continue
		}
		i := sort.Search(len(ids), func(i int) bool {
			updated := s.tasks[ids[i]].UpdatedAt
			return updated.Before(task.UpdatedAt) || (updated.Equal(task.UpdatedAt) && ids[i] < id)
		})
		if filter.Limit > 0 && len(ids) == filter.Limit {
			if i == filter.Limit {
				continue
			}
			ids = ids[:filter.Limit-1]
		}
		ids = slices.Insert(ids, i, id)
	}
	items := make([]types.Task, len(ids))
	for i, id := range ids {
		items[i] = cloneTask(s.tasks[id])
	}
	return items, ctx.Err()
}

func (s *SQLiteStore) responsibilityQuery() (where, order string) {
	cast, collation := "", ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast, collation = "::json", ` COLLATE "C"`
	}
	where = fmt.Sprintf(`
		%[2]s
		AND payload%[1]s ->> 'ProjectID' = ?
		AND payload%[1]s -> 'Teammate' ->> 'TeammateID' = ?
		AND payload%[1]s -> 'Teammate' ->> 'RoleID' = ?
		AND payload%[1]s -> 'Teammate' ->> 'MembershipRevision' = ?`, cast, nativeResponsibilityWhere(cast))
	return where, "updated_at DESC, id" + collation + " DESC"
}

func nativeResponsibilityWhere(cast string) string {
	// The origin and role fields are always serialized, including empty
	// strings. Missing values are not proof of standalone or roleless work.
	return fmt.Sprintf(`
		payload%[1]s ->> 'ID' = id
		AND payload%[1]s ->> 'ExecutionKind' = 'agent_loop'
		AND payload%[1]s ->> 'WorkflowMode' = '' AND payload%[1]s ->> 'WorkflowVersion' = ''
		AND COALESCE(payload%[1]s ->> 'PersonalTeammateID', '') = ''
		AND payload%[1]s -> 'TeammateRecall' IS NULL
		AND payload%[1]s ->> 'OriginKind' = '' AND payload%[1]s ->> 'OriginID' = ''
		AND payload%[1]s ->> 'AssignmentID' = '' AND payload%[1]s ->> 'WorkItemID' = ''`, cast)
}
