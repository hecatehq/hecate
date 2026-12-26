package taskstate

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

// ResponsibilityAttentionReader projects unresolved failures from the newest
// occurrence of each enabled recurring responsibility, not its entire history.
type ResponsibilityAttentionReader interface {
	ListResponsibilityAttention(ctx context.Context, limit int) ([]ResponsibilityAttention, error)
}

// ResponsibilityAttention contains frozen attribution and navigation metadata.
// A trigger failure has no run. Never include scheduler errors or run output.
type ResponsibilityAttention struct {
	ProjectID, TeammateID, TeammateName        string
	TaskID, Title, OccurrenceID, RunID, Status string
	UpdatedAt                                  time.Time
}

func (s *MemoryStore) ListResponsibilityAttention(ctx context.Context, limit int) ([]ResponsibilityAttention, error) {
	if limit <= 0 {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	latest := make(map[string]TaskScheduleOccurrence)
	for _, o := range s.occurrences {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		schedule := s.schedules[o.ScheduleID]
		if schedule.Enabled && schedule.Kind == TaskScheduleKindCron && o.ScheduledFor.After(latest[o.ScheduleID].ScheduledFor) {
			latest[o.ScheduleID] = o
		}
	}
	var items []ResponsibilityAttention
	for _, o := range latest {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		task := s.tasks[o.TaskID]
		if s.schedules[o.ScheduleID].TaskID != o.TaskID || task.ID != o.TaskID || !isNativeResponsibility(&task) {
			continue
		}
		item := ResponsibilityAttention{TaskID: task.ID, Title: task.Title, ProjectID: task.ProjectID, OccurrenceID: o.ID, RunID: o.RunID}
		switch {
		case o.Status == TaskScheduleOccurrenceFailed && o.RunID == "":
			item.UpdatedAt = o.CompletedAt
		case o.Status == TaskScheduleOccurrenceStarted && o.RunID != "" && o.RunID == task.LatestRunID:
			run := s.runs[o.RunID]
			if run.ID != o.RunID || run.ProjectID != task.ProjectID || run.Status != "failed" ||
				validateRunMatchesScheduleOccurrence(run, o) != nil ||
				run.AssignmentID != "" || run.WorkItemID != "" || run.WorkflowMode != "" || run.WorkflowVersion != "" {
				continue
			}
			item.UpdatedAt = run.FinishedAt
		default:
			continue
		}
		items = addResponsibilityAttention(items, limit, item, task.Teammate, o.ScheduledFor)
	}
	return items, ctx.Err()
}

func (s *SQLiteStore) ListResponsibilityAttention(ctx context.Context, limit int) ([]ResponsibilityAttention, error) {
	if limit <= 0 {
		return nil, nil
	}
	cast := ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast = "::json"
	}
	// Probe the unique (schedule_id, scheduled_for) index before applying
	// status filters. A newer claim or skip also supersedes an old failure.
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT t.id, COALESCE(t.payload%[1]s ->> 'Title', ''), t.payload%[1]s ->> 'ProjectID',
		       t.payload%[1]s -> 'Teammate' ->> 'TeammateID', COALESCE(t.payload%[1]s -> 'Teammate' ->> 'Name', ''),
		       t.payload%[1]s -> 'Teammate' ->> 'RoleID', t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision',
		       o.id, o.run_id, o.scheduled_for, o.completed_at,
		       COALESCE(r.payload%[1]s ->> 'ScheduledFor', ''), COALESCE(r.payload%[1]s ->> 'FinishedAt', '')
		FROM %[2]s s
		JOIN (SELECT id, payload FROM %[3]s WHERE %[6]s) t ON t.id = s.task_id
		JOIN %[4]s o ON o.id = (
			SELECT id FROM %[4]s WHERE schedule_id = s.id ORDER BY scheduled_for DESC LIMIT 1
		) AND o.task_id = s.task_id
		LEFT JOIN %[5]s r ON r.id = o.run_id AND r.task_id = t.id
		WHERE s.enabled AND s.kind = 'cron'
		  AND t.payload%[1]s ->> 'ProjectID' IS NOT NULL
		  AND t.payload%[1]s -> 'Teammate' ->> 'TeammateID' IS NOT NULL
		  AND t.payload%[1]s -> 'Teammate' ->> 'RoleID' IS NOT NULL
		  AND t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision' IS NOT NULL
		  AND ((o.status = 'failed' AND o.run_id = '') OR (
		    o.status = 'started' AND o.run_id <> '' AND o.run_id = t.payload%[1]s ->> 'LatestRunID'
		    AND r.status = 'failed' AND r.payload%[1]s ->> 'Status' = r.status
		    AND r.payload%[1]s ->> 'ID' = r.id AND r.payload%[1]s ->> 'TaskID' = t.id
		    AND r.payload%[1]s ->> 'ProjectID' = t.payload%[1]s ->> 'ProjectID'
		    AND r.payload%[1]s ->> 'ScheduleID' = s.id AND r.payload%[1]s ->> 'ScheduleOccurrenceID' = o.id
		    AND r.payload%[1]s ->> 'AssignmentID' = '' AND r.payload%[1]s ->> 'WorkItemID' = ''
		    AND r.payload%[1]s ->> 'WorkflowMode' = '' AND r.payload%[1]s ->> 'WorkflowVersion' = ''
		  ))
	`, cast, s.schedulesTable, s.tasksTable, s.occurrencesTable, s.runsTable, nativeResponsibilityWhere(cast)))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []ResponsibilityAttention
	for rows.Next() {
		var item ResponsibilityAttention
		var member types.TaskTeammate
		var scheduled, completed any
		var runScheduled, finished string
		if err := rows.Scan(&item.TaskID, &item.Title, &item.ProjectID, &member.TeammateID, &member.Name, &member.RoleID, &member.MembershipRevision,
			&item.OccurrenceID, &item.RunID, &scheduled, &completed, &runScheduled, &finished); err != nil {
			return nil, err
		}
		when, err := parseTaskScheduleTime(scheduled)
		if err != nil {
			return nil, err
		}
		if item.RunID == "" {
			item.UpdatedAt, err = parseTaskScheduleTime(completed)
			if err != nil {
				return nil, err
			}
		} else {
			if !parseSQLiteTime(runScheduled).Equal(when) {
				continue
			}
			item.UpdatedAt = parseSQLiteTime(finished)
		}
		items = addResponsibilityAttention(items, limit, item, member, when)
	}
	return items, rows.Err()
}

// Rank after validating provenance, keeping at most limit items. Run times
// use JSON RFC3339Nano, which does not sort lexically alongside schedule times.
func addResponsibilityAttention(items []ResponsibilityAttention, limit int, item ResponsibilityAttention, member types.TaskTeammate, scheduledFor time.Time) []ResponsibilityAttention {
	if member.TeammateID == types.PersonalTeammateID || !hasTeammateScope(item.ProjectID, member) {
		return items
	}
	item.TeammateID, item.TeammateName = member.TeammateID, member.Name
	item.Status = "trigger_failed"
	if item.RunID != "" {
		item.Status = "run_failed"
	}
	if item.UpdatedAt.IsZero() {
		item.UpdatedAt = scheduledFor
	}
	i := sort.Search(len(items), func(i int) bool {
		other := items[i]
		return other.UpdatedAt.Before(item.UpdatedAt) || (other.UpdatedAt.Equal(item.UpdatedAt) && other.TaskID > item.TaskID)
	})
	if i >= limit {
		return items
	}
	if len(items) == limit {
		items = items[:limit-1]
	}
	return slices.Insert(items, i, item)
}
