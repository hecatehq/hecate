package taskstate

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strconv"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

// ResponsibilityUpdatesReader projects only the newest occurrence of each
// enabled recurring responsibility. Reports never displace failures.
type ResponsibilityUpdatesReader interface {
	ListResponsibilityUpdates(ctx context.Context, attentionLimit, reportLimit int) (ResponsibilityUpdates, error)
}

type ResponsibilityUpdates struct {
	Attention, Reports []ResponsibilityUpdate
}

// ResponsibilityUpdate contains frozen attribution and navigation metadata.
// Only completed runs contribute counts. Never include errors or run output.
type ResponsibilityUpdate struct {
	ProjectID, TeammateID, TeammateName        string
	TaskID, Title, OccurrenceID, RunID, Status string
	UpdatedAt                                  time.Time
	StepCount, ArtifactCount                   int
}

func (s *MemoryStore) ListResponsibilityUpdates(ctx context.Context, attentionLimit, reportLimit int) (ResponsibilityUpdates, error) {
	var updates ResponsibilityUpdates
	if attentionLimit <= 0 && reportLimit <= 0 {
		return updates, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	latest := make(map[string]TaskScheduleOccurrence)
	for _, o := range s.occurrences {
		if err := ctx.Err(); err != nil {
			return ResponsibilityUpdates{}, err
		}
		schedule := s.schedules[o.ScheduleID]
		if schedule.Enabled && (schedule.Kind == TaskScheduleKindCron || schedule.Kind == TaskScheduleKindTaskFailed) && o.ScheduledFor.After(latest[o.ScheduleID].ScheduledFor) {
			latest[o.ScheduleID] = o
		}
	}
	for _, o := range latest {
		if err := ctx.Err(); err != nil {
			return ResponsibilityUpdates{}, err
		}
		task := s.tasks[o.TaskID]
		schedule := s.schedules[o.ScheduleID]
		if schedule.TaskID != o.TaskID || schedule.SourceTaskID != o.SourceTaskID || task.ID != o.TaskID || !isNativeResponsibility(&task) {
			continue
		}
		item := ResponsibilityUpdate{TaskID: task.ID, Title: task.Title, ProjectID: task.ProjectID, OccurrenceID: o.ID, RunID: o.RunID}
		switch {
		case o.Status == TaskScheduleOccurrenceFailed && o.RunID == "":
			item.UpdatedAt = o.CompletedAt
		case o.Status == TaskScheduleOccurrenceStarted && o.RunID != "" && o.RunID == task.LatestRunID:
			run := s.runs[o.RunID]
			if run.ID != o.RunID || run.ProjectID != task.ProjectID ||
				validateRunMatchesScheduleOccurrence(run, o) != nil ||
				run.AssignmentID != "" || run.WorkItemID != "" || run.WorkflowMode != "" || run.WorkflowVersion != "" {
				continue
			}
			item.Status, item.UpdatedAt = run.Status, run.FinishedAt
			if run.Status == "completed" {
				item.StepCount, item.ArtifactCount = run.StepCount, run.ArtifactCount
			}
		default:
			continue
		}
		updates.add(item, task.Teammate, o.ScheduledFor, attentionLimit, reportLimit)
	}
	return updates, ctx.Err()
}

func (s *SQLiteStore) ListResponsibilityUpdates(ctx context.Context, attentionLimit, reportLimit int) (ResponsibilityUpdates, error) {
	var updates ResponsibilityUpdates
	if attentionLimit <= 0 && reportLimit <= 0 {
		return updates, nil
	}
	cast := ""
	if s.client.Dialect() == storage.DialectPostgres {
		cast = "::json"
	}
	// Probe the unique (schedule_id, scheduled_for) index before applying
	// status filters. A newer claim or skip supersedes both kinds of updates.
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT t.id, COALESCE(t.payload%[1]s ->> 'Title', ''), t.payload%[1]s ->> 'ProjectID',
		       t.payload%[1]s -> 'Teammate' ->> 'TeammateID', COALESCE(t.payload%[1]s -> 'Teammate' ->> 'Name', ''),
		       t.payload%[1]s -> 'Teammate' ->> 'RoleID', t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision',
		       o.id, o.run_id, o.scheduled_for, o.completed_at,
		       COALESCE(r.payload%[1]s ->> 'ScheduledFor', ''), COALESCE(r.payload%[1]s ->> 'FinishedAt', ''),
		       COALESCE(r.status, ''), COALESCE(r.payload%[1]s ->> 'StepCount', ''), COALESCE(r.payload%[1]s ->> 'ArtifactCount', '')
		FROM %[2]s s
		JOIN (SELECT id, payload FROM %[3]s WHERE %[6]s) t ON t.id = s.task_id
		JOIN %[4]s o ON o.id = (
			SELECT id FROM %[4]s WHERE schedule_id = s.id ORDER BY scheduled_for DESC LIMIT 1
		) AND o.task_id = s.task_id AND o.source_task_id = s.source_task_id
		LEFT JOIN %[5]s r ON r.id = o.run_id AND r.task_id = t.id
		WHERE s.enabled AND s.kind IN ('cron', 'task_failed')
		  AND t.payload%[1]s ->> 'ProjectID' IS NOT NULL
		  AND t.payload%[1]s -> 'Teammate' ->> 'TeammateID' IS NOT NULL
		  AND t.payload%[1]s -> 'Teammate' ->> 'RoleID' IS NOT NULL
		  AND t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision' IS NOT NULL
		  AND ((o.status = 'failed' AND o.run_id = '') OR (
		    o.status = 'started' AND o.run_id <> '' AND o.run_id = t.payload%[1]s ->> 'LatestRunID'
		    AND r.status IN ('failed', 'completed') AND r.payload%[1]s ->> 'Status' = r.status
		    AND r.payload%[1]s ->> 'ID' = r.id AND r.payload%[1]s ->> 'TaskID' = t.id
		    AND r.payload%[1]s ->> 'ProjectID' = t.payload%[1]s ->> 'ProjectID'
		    AND r.payload%[1]s ->> 'ScheduleID' = s.id AND r.payload%[1]s ->> 'ScheduleOccurrenceID' = o.id
		    AND r.payload%[1]s ->> 'AssignmentID' = '' AND r.payload%[1]s ->> 'WorkItemID' = ''
		    AND r.payload%[1]s ->> 'WorkflowMode' = '' AND r.payload%[1]s ->> 'WorkflowVersion' = ''
		  ))
	`, cast, s.schedulesTable, s.tasksTable, s.occurrencesTable, s.runsTable, nativeResponsibilityWhere(cast)))
	if err != nil {
		return ResponsibilityUpdates{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var item ResponsibilityUpdate
		var member types.TaskTeammate
		var scheduled, completed any
		var runScheduled, finished, steps, artifacts string
		if err := rows.Scan(&item.TaskID, &item.Title, &item.ProjectID, &member.TeammateID, &member.Name, &member.RoleID, &member.MembershipRevision,
			&item.OccurrenceID, &item.RunID, &scheduled, &completed, &runScheduled, &finished, &item.Status, &steps, &artifacts); err != nil {
			return ResponsibilityUpdates{}, err
		}
		when, err := parseTaskScheduleTime(scheduled)
		if err != nil {
			return ResponsibilityUpdates{}, err
		}
		if item.RunID == "" {
			item.UpdatedAt, err = parseTaskScheduleTime(completed)
			if err != nil {
				return ResponsibilityUpdates{}, err
			}
		} else {
			if !parseSQLiteTime(runScheduled).Equal(when) {
				continue
			}
			item.UpdatedAt = parseSQLiteTime(finished)
			if item.Status == "completed" {
				// Malformed report counts must not take down unrelated alerts.
				stepCount, stepErr := strconv.Atoi(steps)
				artifactCount, artifactErr := strconv.Atoi(artifacts)
				if stepErr != nil || artifactErr != nil {
					continue
				}
				item.StepCount, item.ArtifactCount = stepCount, artifactCount
			}
		}
		updates.add(item, member, when, attentionLimit, reportLimit)
	}
	return updates, rows.Err()
}

func (updates *ResponsibilityUpdates) add(item ResponsibilityUpdate, member types.TaskTeammate, scheduledFor time.Time, attentionLimit, reportLimit int) {
	if member.TeammateID == types.PersonalTeammateID || !hasTeammateScope(item.ProjectID, member) {
		return
	}
	item.TeammateID, item.TeammateName = member.TeammateID, member.Name
	switch {
	case item.RunID == "":
		item.Status = "trigger_failed"
	case item.Status == "completed":
		if !item.UpdatedAt.IsZero() && item.StepCount >= 0 && item.ArtifactCount >= 0 {
			updates.Reports = insertResponsibilityUpdate(updates.Reports, reportLimit, item)
		}
		return
	case item.Status == "failed":
		item.Status = "run_failed"
	default:
		return
	}
	if item.UpdatedAt.IsZero() {
		item.UpdatedAt = scheduledFor
	}
	updates.Attention = insertResponsibilityUpdate(updates.Attention, attentionLimit, item)
}

// Rank after validating provenance, keeping at most limit items. Run times
// use JSON RFC3339Nano, which does not sort lexically alongside schedule times.
func insertResponsibilityUpdate(items []ResponsibilityUpdate, limit int, item ResponsibilityUpdate) []ResponsibilityUpdate {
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
