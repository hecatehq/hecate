package taskstate

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

var ErrReportSourceChanged = errors.New("teammate report source or reviewer changed")

// TeammateReportExcerpt keeps the mailbox and automatic reviews on the
// same disclosure boundary, with all line separators visible for quoting.
func TeammateReportExcerpt(answer string) (string, bool) {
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

func ReportTriggerCandidate(t types.Task) bool {
	return t.ID != "" && isNativeResponsibility(&t) && t.Teammate.TeammateID != types.PersonalTeammateID &&
		hasTeammateScope(t.ProjectID, t.Teammate) && t.WorkspaceMode == "ephemeral" && !t.WorkspaceReuse &&
		t.WorkspaceSystemPromptPolicy == types.WorkspaceSystemPromptExclude && t.Repo == "" && t.SandboxAllowedRoot == "" &&
		len(t.WorkspaceSkills) == 0 && len(t.MCPServers) == 0
}

// Evaluate the actual frozen permissions, never a preset's current name.
func EligibleReportReviewer(t types.Task) bool {
	return ReportTriggerCandidate(t) && t.BudgetMicrosUSD > 0 && t.AgentPresetID != "" &&
		t.AgentPresetToolsEnabled != nil && *t.AgentPresetToolsEnabled && t.SandboxReadOnly && !t.SandboxNetwork &&
		t.AgentPresetBrowserAllowed != nil && !*t.AgentPresetBrowserAllowed &&
		t.AgentPresetBrowserInteractionsAllowed != nil && !*t.AgentPresetBrowserInteractionsAllowed &&
		t.AgentPresetBrowserTextEntryAllowed != nil && !*t.AgentPresetBrowserTextEntryAllowed
}

func EligibleReportSource(source, target types.Task, schedule TaskSchedule) bool {
	return ReportTriggerCandidate(source) && source.ProjectID == target.ProjectID && source.ID != target.ID &&
		source.Teammate.TeammateID != target.Teammate.TeammateID && schedule.TaskID == source.ID && schedule.CanSendReport()
}

// Neither a manual retry nor an in-flight review that the operator later
// puts on a clock can publish a signal. Match the exact durable receipt.
func completedReport(source types.Task, run types.TaskRun, schedule TaskSchedule, o TaskScheduleOccurrence) bool {
	return ReportTriggerCandidate(source) && source.LatestRunID == run.ID && run.TaskID == source.ID &&
		run.ProjectID == source.ProjectID && run.WorkItemID == "" && run.AssignmentID == "" &&
		run.WorkflowMode == "" && run.WorkflowVersion == "" && run.Status == "completed" &&
		run.ReviewExcerpt == "" && run.ScheduleKind == schedule.Kind && schedule.CanSendReport() &&
		schedule.ID == o.ScheduleID && schedule.TaskID == source.ID && schedule.SourceTaskID == o.SourceTaskID &&
		o.Status == TaskScheduleOccurrenceStarted && o.RunID == run.ID && validateRunMatchesScheduleOccurrence(run, o) == nil
}

func (s *MemoryStore) signalReportLocked(source types.Task, run types.TaskRun, at time.Time) {
	schedule := s.schedules[run.ScheduleID]
	o := s.occurrences[taskScheduleOccurrenceKey(run.ScheduleID, run.ScheduledFor)]
	if !completedReport(source, run, schedule, o) {
		return
	}
	for id, review := range s.schedules {
		if review.Enabled && review.Kind == TaskScheduleKindTeammateReport && review.SourceTaskID == source.ID {
			review.PendingRunID = run.ID
			review.NextRunAt, review.UpdatedAt = at.UTC(), at.UTC()
			review.Revision++
			s.schedules[id] = review
		}
	}
}

func (s *SQLiteStore) signalReportTx(ctx context.Context, tx storage.Tx, source types.Task, run types.TaskRun, at time.Time) error {
	schedule, found, err := s.getTaskSchedule(ctx, tx, "id = ?", run.ScheduleID, true)
	if err != nil || !found || !schedule.CanSendReport() {
		return err
	}
	o, found, err := s.getTaskScheduleOccurrenceForAdmissionTx(ctx, tx, run.ScheduleID, run.ScheduledFor)
	if err != nil || !found || !completedReport(source, run, schedule, o) {
		return err
	}
	_, err = tx.ExecContext(ctx, fmt.Sprintf(`
		UPDATE %s SET next_run_at = ?, pending_run_id = ?, updated_at = ?, revision = revision + 1
		WHERE enabled AND kind = 'teammate_report' AND source_task_id <> '' AND source_task_id = ?
	`, s.schedulesTable), s.taskScheduleTimeValue(at), run.ID, s.taskScheduleTimeValue(at), source.ID)
	return err
}
