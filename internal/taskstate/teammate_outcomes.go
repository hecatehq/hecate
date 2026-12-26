package taskstate

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/storage"
	"github.com/hecatehq/hecate/pkg/types"
)

const maxTeammateOutcomes = 100

// TeammateOutcomeScope is either a personal contact or one exact membership.
// Empty role IDs match only roleless project conversations.
type TeammateOutcomeScope struct {
	TeammateID, ProjectID, RoleID, MembershipRevision string
}

// TeammateOutcome describes the first attempt, not the latest Task projection.
// Later attempts change only Reattempts, never the first result or its usage.
type TeammateOutcome struct {
	TaskID, RunID, OriginKind, Status string
	Provider, Model, ExecutionProfile string
	StartedAt, FinishedAt             time.Time
	TotalCostMicrosUSD, TotalTokens   int64
	Reattempts, ModelCallCount        int
	HasRecall                         bool
	Delivery                          types.TeammateDelivery
	ToolGroup                         int // response-local; zero means not comparable
}

// Compare only frozen tool settings. Keep the keys private to this read: a
// stable identifier would let clients correlate policy changes across scopes.
type outcomeToolSetup struct {
	Preset, Approval                        string
	ReadOnly, Network                       bool
	Tools, Browser, Interactions, TextEntry *bool
	Origins                                 []string
}

type outcomeToolGroups map[string]int

func (groups outcomeToolGroups) group(setup outcomeToolSetup) int {
	// Origins form a set. Nil grants, unlike absent origins, are distinct
	// from an explicit false snapshot. Never reorder the stored Task.
	setup.Origins = append([]string(nil), setup.Origins...)
	slices.Sort(setup.Origins)
	setup.Origins = slices.Compact(setup.Origins)
	encoded, err := json.Marshal(setup)
	if err != nil {
		return 0
	}
	key := string(encoded)
	if groups[key] == 0 {
		groups[key] = len(groups) + 1
	}
	return groups[key]
}

func (scope TeammateOutcomeScope) valid() bool {
	if scope.TeammateID == "" || strings.TrimSpace(scope.TeammateID) != scope.TeammateID {
		return false
	}
	if scope.ProjectID == "" {
		return scope.RoleID == "" && scope.MembershipRevision == ""
	}
	return scope.TeammateID != types.PersonalTeammateID && hasTeammateScope(scope.ProjectID, types.TaskTeammate{
		TeammateID: scope.TeammateID, RoleID: scope.RoleID, MembershipRevision: scope.MembershipRevision,
	})
}

func (scope TeammateOutcomeScope) matches(task types.Task) bool {
	if task.ProjectID != scope.ProjectID || task.OutcomeTeammateID() != scope.TeammateID {
		return false
	}
	if scope.ProjectID == "" {
		return task.PersonalTeammateID == scope.TeammateID
	}
	return task.Teammate.TeammateID == scope.TeammateID &&
		task.Teammate.RoleID == scope.RoleID && task.Teammate.MembershipRevision == scope.MembershipRevision
}

func (scope TeammateOutcomeScope) eligible(run types.TaskRun) bool {
	return run.ProjectID == scope.ProjectID && run.WorkflowMode == "" && !run.StartedAt.IsZero() &&
		run.ScheduleID == "" && run.ScheduleOccurrenceID == "" && run.ScheduledFor.IsZero()
}

func (s *MemoryStore) ListTeammateOutcomes(ctx context.Context, scope TeammateOutcomeScope, limit int) ([]TeammateOutcome, error) {
	if limit <= 0 || !scope.valid() {
		return nil, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	limit = min(limit, maxTeammateOutcomes)
	items := make([]TeammateOutcome, 0, limit)
	for _, run := range s.runs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if run.Number != 1 || run.TeammateAttempt != types.TeammateAttemptFirst || !types.IsTerminalTaskRunStatus(run.Status) || !scope.eligible(run) {
			continue
		}
		task := s.tasks[run.TaskID]
		if !scope.matches(task) {
			continue
		}
		i := sort.Search(len(items), func(i int) bool {
			if items[i].StartedAt.Equal(run.StartedAt) {
				return items[i].RunID < run.ID
			}
			return items[i].StartedAt.Before(run.StartedAt)
		})
		if i == limit {
			continue
		}
		if len(items) == limit {
			items = items[:limit-1]
		}
		items = slices.Insert(items, i, TeammateOutcome{
			TaskID: task.ID, RunID: run.ID, OriginKind: task.OriginKind, Status: run.Status,
			Provider: run.Provider, Model: run.Model, ExecutionProfile: task.ExecutionProfile,
			StartedAt: run.StartedAt, FinishedAt: run.FinishedAt,
			TotalCostMicrosUSD: run.TotalCostMicrosUSD, TotalTokens: run.TeammateTokens, ModelCallCount: run.ModelCallCount,
		})
	}
	if len(items) == 0 {
		return nil, ctx.Err()
	}
	// Count only explicit retries for the bounded sample. A new chat message
	// can increment the run number on the very same Task.
	byTask := make(map[string]*TeammateOutcome, len(items))
	groups := make(outcomeToolGroups)
	for i := range items {
		item := &items[i]
		byTask[item.TaskID] = item
		task, first := s.tasks[item.TaskID], s.runs[item.RunID]
		item.HasRecall = task.TeammateRecall != nil
		item.Delivery = first.TeammateDelivery
		// Never read or compare MCP credentials, skill bodies or private
		// attachments. These can change the available tools or instructions.
		// Goal checkpoints and handoffs have different success criteria.
		// Their pins cover every step, even helpers with no targets.
		if len(task.MCPServers) == 0 && len(task.WorkspaceSkills) == 0 && first.InputRef == "" &&
			first.GoalProviderInstance == (types.ProviderInstanceIdentity{}) &&
			first.DelegationProviderInstance == (types.ProviderInstanceIdentity{}) {
			item.ToolGroup = groups.group(outcomeToolSetup{
				Preset: task.AgentPresetID, Approval: task.AgentPresetApprovalPolicy,
				ReadOnly: task.SandboxReadOnly, Network: task.SandboxNetwork,
				Tools: task.AgentPresetToolsEnabled, Browser: task.AgentPresetBrowserAllowed,
				Interactions: task.AgentPresetBrowserInteractionsAllowed, TextEntry: task.AgentPresetBrowserTextEntryAllowed,
				Origins: task.AgentPresetBrowserAllowedOrigins,
			})
		}
	}
	for _, run := range s.runs {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if run.Number > 1 && run.TeammateAttempt == types.TeammateAttemptReattempt && scope.eligible(run) {
			if item := byTask[run.TaskID]; item != nil {
				item.Reattempts++
			}
		}
	}
	return items, ctx.Err()
}

func (s *SQLiteStore) ListTeammateOutcomes(ctx context.Context, scope TeammateOutcomeScope, limit int) ([]TeammateOutcome, error) {
	if limit <= 0 || !scope.valid() {
		return nil, nil
	}
	cast, collation, trim := "", "", "trim"
	if s.client.Dialect() == storage.DialectPostgres {
		cast, collation, trim = "::json", ` COLLATE "C"`, "btrim"
	}
	// Match strings.TrimSpace for origin and assignment IDs in OutcomeTeammateID.
	const whitespace = " \t\r\n\f\v\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
	chat := fmt.Sprintf(`(t.payload%[1]s ->> 'OriginKind' = 'chat'
		AND t.payload%[1]s ->> 'WorkItemID' = '' AND t.payload%[1]s ->> 'AssignmentID' = '')`, cast)
	membership := chat + fmt.Sprintf(`
		AND t.payload%[1]s ->> 'PersonalTeammateID' = ?
		AND t.payload%[1]s -> 'Teammate' IS NULL`, cast)
	args := []any{whitespace, scope.ProjectID}
	if scope.ProjectID != "" {
		membership = fmt.Sprintf(`
			(%[2]s OR (t.payload%[1]s ->> 'OriginKind' = 'project_work_item'
			  AND t.payload%[1]s ->> 'WorkItemID' = t.payload%[1]s ->> 'OriginID'
			  AND %[3]s(t.payload%[1]s ->> 'AssignmentID', ?) <> ''
			  AND t.payload%[1]s -> 'Teammate' ->> 'RoleID' <> ''))
			AND COALESCE(t.payload%[1]s ->> 'PersonalTeammateID', '') = ''
			AND t.payload%[1]s -> 'Teammate' ->> 'TeammateID' = ?
			AND t.payload%[1]s -> 'Teammate' ->> 'RoleID' = ?
			AND t.payload%[1]s -> 'Teammate' ->> 'MembershipRevision' = ?`, cast, chat, trim)
		args = append(args, whitespace, scope.TeammateID, scope.RoleID, scope.MembershipRevision)
	} else {
		args = append(args, scope.TeammateID)
	}
	args = append(args, min(limit, maxTeammateOutcomes))
	// Run upserts can update the JSON separately from the indexed task ID
	// and number. Neither mismatch may attribute one Task's usage to another.
	eligible := func(alias string) string {
		return fmt.Sprintf(`
			%[1]s.payload%[2]s ->> 'TaskID' = t.id
			AND CAST(%[1]s.payload%[2]s ->> 'Number' AS TEXT) = CAST(%[1]s.number AS TEXT)
			AND %[1]s.payload%[2]s ->> 'ProjectID' = t.payload%[2]s ->> 'ProjectID'
			AND %[1]s.payload%[2]s ->> 'WorkflowMode' = ''
			AND %[1]s.payload%[2]s ->> 'StartedAt' <> '0001-01-01T00:00:00Z'
			AND %[1]s.payload%[2]s ->> 'ScheduleID' = '' AND %[1]s.payload%[2]s ->> 'ScheduleOccurrenceID' = ''
			AND %[1]s.payload%[2]s ->> 'ScheduledFor' = '0001-01-01T00:00:00Z'`, alias, cast)
	}
	// Scope before LIMIT so unrelated recent history cannot crowd out a
	// teammate's sample. Keep prompts, context and workspace data in SQL.
	rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT t.id, r.id, t.payload%[1]s ->> 'OriginKind', r.status,
		       r.payload%[1]s ->> 'Provider', r.payload%[1]s ->> 'Model', t.payload%[1]s ->> 'ExecutionProfile',
		       r.payload%[1]s ->> 'StartedAt', r.payload%[1]s ->> 'FinishedAt',
		       r.payload%[1]s ->> 'TotalCostMicrosUSD', COALESCE(r.payload%[1]s ->> 'TeammateTokens', '0'),
		       r.payload%[1]s ->> 'ModelCallCount',
		       t.payload%[1]s ->> 'TeammateRecall' IS NOT NULL,
		       COALESCE(r.payload%[1]s -> 'TeammateDelivery' ->> 'Attempts', '0'),
		       COALESCE(r.payload%[1]s -> 'TeammateDelivery' ->> 'Sent', '0'),
		       COALESCE(r.payload%[1]s -> 'TeammateDelivery' ->> 'Withheld', '0'),
		       t.payload%[1]s -> 'MCPServers' -> 0 IS NULL AND t.payload%[1]s -> 'WorkspaceSkills' -> 0 IS NULL
		           AND r.payload%[1]s ->> 'InputRef' = ''
		           AND r.payload%[1]s -> 'GoalProviderInstance' IS NULL
		           AND r.payload%[1]s -> 'DelegationProviderInstance' IS NULL,
		       t.payload%[1]s ->> 'AgentPresetID', COALESCE(t.payload%[1]s ->> 'AgentPresetApprovalPolicy', ''),
		       t.payload%[1]s ->> 'SandboxReadOnly', t.payload%[1]s ->> 'SandboxNetwork',
		       t.payload%[1]s ->> 'AgentPresetToolsEnabled', t.payload%[1]s ->> 'AgentPresetBrowserAllowed',
		       t.payload%[1]s ->> 'AgentPresetBrowserInteractionsAllowed', t.payload%[1]s ->> 'AgentPresetBrowserTextEntryAllowed',
		       COALESCE(t.payload%[1]s ->> 'AgentPresetBrowserAllowedOrigins', '[]'),
		       (SELECT COUNT(*) FROM %[2]s a
		        WHERE a.task_id = r.task_id AND a.number > 1
		          AND a.payload%[1]s ->> 'TeammateAttempt' = 'reattempt'
		          AND %[7]s)
		FROM %[2]s r JOIN %[3]s t ON t.id = r.task_id
		WHERE r.number = 1 AND r.status IN ('completed', 'failed', 'cancelled')
		  AND r.payload%[1]s ->> 'TeammateAttempt' = 'first'
		  AND %[8]s
		  AND t.payload%[1]s ->> 'ExecutionKind' = 'agent_loop'
		  AND t.payload%[1]s ->> 'WorkflowMode' = ''
		  AND %[4]s(t.payload%[1]s ->> 'OriginID', ?) <> ''
		  AND t.payload%[1]s ->> 'ProjectID' = ?
		  AND %[5]s
		ORDER BY r.started_at DESC, r.id%[6]s DESC LIMIT ?
	`, cast, s.runsTable, s.tasksTable, trim, membership, collation, eligible("a"), eligible("r")), args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []TeammateOutcome
	groups := make(outcomeToolGroups)
	for rows.Next() {
		var item TeammateOutcome
		var started, finished, origins string
		var comparableTools bool
		var setup outcomeToolSetup
		if err := rows.Scan(&item.TaskID, &item.RunID, &item.OriginKind, &item.Status,
			&item.Provider, &item.Model, &item.ExecutionProfile, &started, &finished,
			&item.TotalCostMicrosUSD, &item.TotalTokens, &item.ModelCallCount,
			&item.HasRecall, &item.Delivery.Attempts, &item.Delivery.Sent, &item.Delivery.Withheld,
			&comparableTools, &setup.Preset, &setup.Approval, &setup.ReadOnly, &setup.Network,
			&setup.Tools, &setup.Browser, &setup.Interactions, &setup.TextEntry, &origins, &item.Reattempts); err != nil {
			return nil, err
		}
		if comparableTools && json.Unmarshal([]byte(origins), &setup.Origins) == nil {
			item.ToolGroup = groups.group(setup)
		}
		item.StartedAt, item.FinishedAt = parseSQLiteTime(started), parseSQLiteTime(finished)
		items = append(items, item)
	}
	return items, rows.Err()
}
