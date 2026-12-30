package types

import (
	"encoding/json"
	"strings"
	"time"
)

// WorkflowMode identifies a Hecate-owned, bounded task execution contract.
// It is intentionally distinct from Cairnline coordination: a workflow mode
// changes how Hecate executes and records a task, not how work is planned or
// assigned across a project.
type WorkflowMode string

const (
	// WorkflowModeQA is Hecate's report-only QA runbook. The runtime owns its
	// read-only tool posture and report artifacts; callers cannot turn those
	// restrictions into a broader agent workflow with request fields.
	WorkflowModeQA WorkflowMode = "qa"
)

// PersonalTeammateID is a runtime-owned contact with no directory or roster row.
const PersonalTeammateID = "personal"

// Parallel Tasks share only an origin id and a reviewed immutable Git base.
const ParallelTaskOrigin = "teammate_parallel"

// TaskTeammate is attribution at launch. It carries no instructions or grants.
// The task owns its project scope and remains the same across run attempts.
type TaskTeammate struct {
	TeammateID         string
	Name               string
	RoleID             string
	MembershipRevision string
}

type Task struct {
	ID     string
	Title  string
	Prompt string
	// ProjectID links the task to an operator project when it was
	// created from a project-scoped surface (manual Tasks, Hecate Chat,
	// or project assignments). Empty means the task is unscoped.
	ProjectID string
	// WorkItemID and AssignmentID link a task to the project work records
	// that created it. Empty means the task was project-scoped without a
	// project assignment.
	WorkItemID         string
	AssignmentID       string
	Teammate           TaskTeammate `json:",omitzero"`
	ParallelBaseCommit string       `json:",omitempty"`
	// PersonalTeammateID is private outcome attribution for a native personal
	// Chat. It must not activate project membership checks or grants.
	PersonalTeammateID string          `json:",omitempty"`
	TeammateRecall     *TeammateRecall `json:",omitempty"`
	// AgentPresetID identifies the Hecate-owned preset resolved for a project
	// assignment or standalone task, or copied from a Hecate Chat's frozen
	// session snapshot when its backing task was created. The effective launch
	// posture is snapshotted onto execution and sandbox fields so later preset
	// edits cannot change retries or resumes.
	AgentPresetID string
	// AgentPresetToolsEnabled snapshots whether the resolved Agent Preset
	// permits tools for this task. nil marks legacy/manual tasks that predate
	// the snapshot and preserves their existing tool behavior; false is an
	// explicit all-tools denial for new preset-backed native tasks.
	AgentPresetToolsEnabled *bool `json:",omitempty"`
	// AgentPresetApprovalPolicy snapshots the resolved Agent Preset approval
	// posture for a native project-assignment or standalone task, or the explicit
	// posture copied to a tools-on Hecate Chat backing task. Empty means there is
	// no frozen native-preset approval layer, including for legacy Chat snapshots,
	// External Agent, QA, and legacy/manual tasks, and preserves their existing
	// runtime, MCP-server, and browser approval behavior. Browser authority is
	// independent and never inferred from this field. New preset-backed tasks
	// store one of the AgentPresetApproval* values below so later preset edits
	// cannot change retries or resumes.
	AgentPresetApprovalPolicy string `json:",omitempty"`
	// AgentPresetBrowserAllowed snapshots whether the resolved Hecate Agent
	// Preset permits the native, read-only browser evidence tool. nil marks
	// legacy/manual tasks and fails closed: browser evidence is never inferred
	// from SandboxNetwork or a later preset edit.
	AgentPresetBrowserAllowed *bool `json:",omitempty"`
	// AgentPresetBrowserInteractionsAllowed independently snapshots whether
	// the resolved preset permits approval-gated browser interaction. nil marks
	// legacy/manual tasks and fails closed; static browser evidence never grants
	// interaction implicitly.
	AgentPresetBrowserInteractionsAllowed *bool `json:",omitempty"`
	// AgentPresetBrowserTextEntryAllowed requires a separate explicit grant;
	// nil legacy snapshots retain click/wait-only browser interactions.
	AgentPresetBrowserTextEntryAllowed *bool `json:",omitempty"`
	// AgentPresetBrowserAllowedOrigins is the exact normalized origin allowlist
	// shared by the browser grants and snapshotted with them. It is
	// deliberately distinct
	// from generic network policy so browser navigation cannot broaden with a
	// task's HTTP settings or a later preset change.
	AgentPresetBrowserAllowedOrigins []string `json:",omitempty"`
	// SystemPrompt is the per-task agent system prompt. When set, it
	// becomes the narrowest layer in the composition: global default →
	// workspace CLAUDE.md/AGENTS.md → this. Concatenated, broadest
	// first. Empty = no per-task add (still honors the broader layers).
	SystemPrompt    string
	WorkspaceSkills []WorkspaceSkillSnapshot `json:",omitempty"`
	// WorkspaceSystemPromptPolicy controls the broad workspace prompt
	// compatibility layer. Empty / inherit keeps the default CLAUDE.md /
	// AGENTS.md behavior. Project assignments set exclude so profile
	// context-source policy is the only way to load workspace instruction
	// bodies into their prompt.
	WorkspaceSystemPromptPolicy string
	Repo                        string
	BaseBranch                  string
	WorkspaceMode               string
	// WorkspaceReuse preserves an already-provisioned, runtime-owned
	// workspace when a new task segment must be created. Unlike in_place, the
	// operator-selected source remains isolated; the new task simply continues
	// in the prior managed root instead of cloning it and dropping uncommitted
	// or untracked work. Public task creation does not expose this flag.
	WorkspaceReuse bool
	ExecutionKind  string
	// WorkflowMode and WorkflowVersion identify a bounded Hecate runtime
	// contract. They are blank for the ordinary task path. WorkflowVersion is
	// stored with the task so retries and resumes do not silently adopt future
	// runbook behavior.
	WorkflowMode     WorkflowMode
	WorkflowVersion  string
	ExecutionProfile string
	OriginKind       string
	OriginID         string
	// ReviewSourceTaskID and OriginID identify the exact Task and Run whose
	// reviewed excerpt was sent. They do not confer access to the source.
	ReviewSourceTaskID string `json:",omitempty"`
	ShellCommand       string
	GitCommand         string
	WorkingDirectory   string
	FileOperation      string
	FilePath           string
	FileContent        string
	SandboxAllowedRoot string
	SandboxReadOnly    bool
	SandboxNetwork     bool
	// RTKEnabled runs shell/git tool subprocesses through RTK for compact
	// command output. It is persisted on the task so Hecate Chat follow-up
	// runs keep the chat's command-output setting.
	RTKEnabled        bool
	TimeoutMS         int
	Status            string
	Priority          string
	RequestedModel    string
	RequestedProvider string
	BudgetMicrosUSD   int64
	LatestRunID       string
	LastError         string
	CreatedAt         time.Time
	UpdatedAt         time.Time
	StartedAt         time.Time
	FinishedAt        time.Time
	RootTraceID       string
	LatestTraceID     string
	LatestRequestID   string
	// MCPServers configures external MCP servers that an agent_loop run
	// should bring up and expose to the LLM as additional tools. Each
	// entry produces one stdio subprocess (`Command` + `Args`, env
	// merged from `Env`); its tools are registered alongside the
	// built-ins under names of the form `mcp__<server-name>__<tool>`.
	// Empty for non-agent_loop tasks and for agent_loop tasks that
	// don't need external tools.
	MCPServers []MCPServerConfig
}

const TaskOriginTeammateReview = "teammate_review"

// IsTeammateResponsibility distinguishes standalone roster-owned work from
// a conversation or assignment. A schedule is optional and separately managed.
func (t Task) IsTeammateResponsibility() bool {
	return t.ProjectID != "" && t.Teammate.TeammateID != "" &&
		t.OriginKind == "" && t.OriginID == "" && t.WorkItemID == "" && t.AssignmentID == ""
}

// OutcomeTeammateID uses only frozen attribution on native work. In
// particular, an ordinary project Task does not acquire a recipient from
// its role, policy or the project's current roster.
func (t Task) OutcomeTeammateID() string {
	if t.ExecutionKind != "agent_loop" || t.WorkflowMode != "" || strings.TrimSpace(t.OriginID) == "" {
		return ""
	}
	switch t.OriginKind {
	case "chat":
		if t.WorkItemID != "" || t.AssignmentID != "" {
			return ""
		}
		if t.ProjectID == "" && t.Teammate == (TaskTeammate{}) {
			return strings.TrimSpace(t.PersonalTeammateID)
		}
	case "project_work_item":
		if t.WorkItemID != t.OriginID || strings.TrimSpace(t.AssignmentID) == "" || strings.TrimSpace(t.Teammate.RoleID) == "" {
			return ""
		}
	default:
		return ""
	}
	id := strings.TrimSpace(t.Teammate.TeammateID)
	if strings.TrimSpace(t.ProjectID) == "" || t.PersonalTeammateID != "" || id == PersonalTeammateID ||
		strings.TrimSpace(t.Teammate.MembershipRevision) == "" || (t.Teammate.RoleID != "" && strings.TrimSpace(t.Teammate.RoleID) == "") {
		return ""
	}
	return id
}

// TaskStatusNotStarted is the canonical projection for a Task that has no Run.
// A Task does not become queued until its first Run is durably admitted.
const TaskStatusNotStarted = "not_started"

// Agent Preset approval policy values. These are an additive policy layer for
// native preset-backed agent loops: they never weaken the runtime-wide,
// per-MCP-server, browser, workflow, or sandbox policy floors.
const (
	AgentPresetApprovalInherit = "inherit"
	AgentPresetApprovalRequire = "require"
	AgentPresetApprovalBlock   = "block"
	AgentPresetApprovalAllow   = "allow"
)

// IsValidAgentPresetApprovalPolicy reports whether v is a recognized frozen
// Agent Preset approval posture. Empty represents the absence of the native
// preset layer and is accepted by storage/runtime consumers.
func IsValidAgentPresetApprovalPolicy(v string) bool {
	switch v {
	case "", AgentPresetApprovalInherit, AgentPresetApprovalRequire, AgentPresetApprovalBlock, AgentPresetApprovalAllow:
		return true
	default:
		return false
	}
}

const (
	WorkspaceSystemPromptInherit = "inherit"
	WorkspaceSystemPromptExclude = "exclude"
)

// MCPEnvEncPrefix is the storage prefix for env values that were
// encrypted at task-creation time with the control-plane AES-GCM
// cipher. The full stored form is "enc:<base64ciphertext>". The MCP
// host factory decrypts these at subprocess spawn time so the plaintext
// token is never written to the task blob.
const MCPEnvEncPrefix = "enc:"

// MCP approval policy values. These establish the server-local baseline for
// whether the agent loop dispatches an MCP tool call, pauses for operator
// approval, or refuses to call it. Additive runtime policy, including a frozen
// Work-policy approval posture on an eligible native Task, may require approval
// for an auto call or deny a call whose server baseline requires approval.
//
//   - MCPApprovalAuto: add no server-specific approval gate. Equivalent to
//     leaving the field empty.
//   - MCPApprovalRequireApproval: make every call to a tool from this server
//     require approval unless a stronger policy denies the call.
//   - MCPApprovalBlock: never dispatch; the agent loop returns a tool
//     error to the LLM ("blocked by policy") so the model can pick a
//     different tool without involving the operator.
//
// Per-server granularity is intentional: real configs almost always
// gate or trust an entire server (the github server stays gated, the
// filesystem server stays auto). Per-tool gating is a follow-up.
const (
	MCPApprovalAuto            = "auto"
	MCPApprovalRequireApproval = "require_approval"
	MCPApprovalBlock           = "block"
)

// IsValidMCPApprovalPolicy reports whether v is a recognized policy
// value. Empty string is accepted as the implicit auto default — the
// API layer does not require operators to spell it out.
func IsValidMCPApprovalPolicy(v string) bool {
	switch v {
	case "", MCPApprovalAuto, MCPApprovalRequireApproval, MCPApprovalBlock:
		return true
	default:
		return false
	}
}

// MCPServerConfig describes one external MCP server an agent_loop run
// should connect to. Persisted as part of the task payload (no schema
// migration — the task is stored as a JSON blob in both the sqlite and
// postgres backends).
//
// Env values are stored in one of three forms:
//   - "$VAR_NAME" — resolved from the Hecate process environment at
//     subprocess spawn time; the token itself is never written to the DB.
//   - "enc:<base64>" — encrypted by the API layer with the control-plane
//     AES-GCM key; decrypted at spawn time.
//   - bare literal — stored as-is (acceptable for non-secret values
//     or when no cipher key is configured).
type MCPServerConfig struct {
	// Name is the operator-chosen label used to namespace this server's
	// tools (e.g. "filesystem" → tools become `mcp__filesystem__*`).
	// Must be non-empty and unique within a task; the gateway rejects
	// duplicates at create time.
	Name string
	// Stdio transport (mutually exclusive with URL):
	// Command is the executable that speaks MCP over stdio (e.g. "npx",
	// "uvx", or a path to a binary).
	Command string
	// Args are passed verbatim to the command.
	Args []string
	// Env is merged onto the spawned process's environment. Values may
	// be $VAR_NAME references, enc: ciphertext, or bare literals.
	Env map[string]string
	// HTTP transport (mutually exclusive with Command):
	// URL is the MCP endpoint (e.g. "https://api.example.com/mcp").
	URL string
	// Headers are sent on every HTTP request. Values follow the same
	// $VAR_NAME / enc: / literal rules as Env values.
	Headers map[string]string
	// ApprovalPolicy gates how the agent loop dispatches tool calls
	// from this server. One of "auto" | "require_approval" | "block",
	// or empty (interpreted as auto). See the MCPApproval* constants
	// above for the contract. Per-server, not per-tool.
	ApprovalPolicy string
}

// ToolCallingVerificationFence is the private execution proof created from an
// operator-triggered tool-capability probe. It is intentionally narrower than
// a model capability: only this exact provider generation and model may use
// it, and callers must still check ExpiresAt immediately before dispatch.
//
// Task-run persistence retains this internal fence so queued and retried
// Hecate Chat work cannot lose the admission boundary. Public task-run
// renderers intentionally omit it.
type ToolCallingVerificationFence struct {
	Provider         string
	Model            string
	ProviderInstance ProviderInstanceIdentity
	ExpiresAt        time.Time
}

func (fence ToolCallingVerificationFence) Valid() bool {
	return strings.TrimSpace(fence.Provider) != "" &&
		strings.TrimSpace(fence.Model) != "" &&
		fence.ProviderInstance.Valid() &&
		!fence.ExpiresAt.IsZero()
}

// ToolCallingRequirements projects the private durable fence into the
// request-scoped constraints enforced by routing and final gateway dispatch.
// It deliberately does not decide whether the proof is still live; that must
// happen immediately before every provider attempt.
func (fence ToolCallingVerificationFence) ToolCallingRequirements() ChatRequestRequirements {
	if !fence.Valid() {
		return ChatRequestRequirements{}
	}
	return ChatRequestRequirements{
		ToolCalling:              true,
		ToolCallingVerified:      true,
		ToolCallingVerifiedModel: strings.TrimSpace(fence.Model),
		ToolCallingVerifiedUntil: fence.ExpiresAt.UTC(),
		NoProviderFailover:       true,
		ExactProvider:            true,
		ProviderInstance:         fence.ProviderInstance,
	}
}

// A new prompt is a follow-up, not evidence that the earlier work needed
// another attempt. Empty means the run has no attributable attempt metadata.
const (
	TeammateAttemptFirst     = "first"
	TeammateAttemptReattempt = "reattempt"
	TeammateAttemptFollowup  = "followup"
)

// TeammateDelegationRequest is a proposal from a completed lead run, never
// authority to start work. Only its live Chat owner can act on the request.
type TeammateDelegationRequest struct {
	TeammateID string `json:"teammate_id"`
	Brief      string `json:"brief"`
}

// TeammateGoalProgress is a model's report, not evidence that the goal
// was achieved or permission to launch another Task.
type TeammateGoalProgress struct {
	Status string `json:"status"`
	Report string `json:"report"`
}

const (
	GoalProgressContinue  = "continue"
	GoalProgressBlocked   = "blocked"
	GoalProgressCompleted = "completed"
)

// GoalRole is private launch authority, never inferred from a transcript.
// The zero value leaves ordinary owner checkpoints and non-goal runs alone.
type GoalRole string

const (
	GoalRoleLead   GoalRole = "lead"
	GoalRoleHelper GoalRole = "helper"
)

// ModelDispatchFence belongs to a single worker claim. A replacement must
// never clear a request whose outcome it cannot confirm.
type ModelDispatchFence struct {
	Index   int
	TraceID string
}

type TaskRun struct {
	ID     string
	TaskID string
	// ProjectID, WorkItemID, and AssignmentID snapshot the project
	// boundary from the parent task at run creation time. They let
	// run streams, traces, and retained run records remain project-aware
	// even when the parent task is not loaded by the caller.
	ProjectID    string
	WorkItemID   string
	AssignmentID string
	Number       int
	Status       string
	Orchestrator string
	// WorkflowMode and WorkflowVersion snapshot the parent task's runtime
	// contract at run creation. They keep retained runs self-describing when
	// task defaults evolve later.
	WorkflowMode       WorkflowMode
	WorkflowVersion    string
	Model              string
	Provider           string
	ProviderKind       string
	WorkspaceID        string
	WorkspacePath      string
	StepCount          int
	ModelCallCount     int
	ApprovalCount      int
	ArtifactCount      int
	TotalCostMicrosUSD int64
	// Private Run-local dispatch fence. An interrupted outbound request may
	// have incurred usage even without a checkpointed assistant response.
	ModelCallInFlight ModelDispatchFence `json:",omitzero"`
	// Private outcome metadata. Zero tokens means complete usage was not
	// available for the first attempt, not that it was free.
	TeammateAttempt  string           `json:",omitempty"`
	TeammateDelivery TeammateDelivery `json:",omitzero"`
	TeammateTokens   int64            `json:",omitempty"`
	// Private to this run. Do not copy delegation into a new attempt,
	// continuation or public run projection.
	DelegationTargets [2]string                 `json:",omitzero"`
	DelegationRequest TeammateDelegationRequest `json:",omitzero"`
	// Pins each leg of the same Chat turn, including work delegated to a
	// teammate without permission to request further delegation.
	DelegationProviderInstance ProviderInstanceIdentity `json:",omitzero"`
	// A goal checkpoint is private to the first attempt of its own Task.
	// Neither the connection pin nor the report carries over on retry.
	GoalProviderInstance ProviderInstanceIdentity `json:",omitzero"`
	GoalRole             GoalRole                 `json:",omitempty"`
	GoalProgress         TeammateGoalProgress     `json:",omitzero"`
	// PriorCostMicrosUSD is the cumulative LLM spend of every prior
	// run in this run's resume chain (excluding this run itself).
	// Fresh runs are zero; resumed/retry-from-model-call runs inherit the
	// source's PriorCost + Total. The per-task cost ceiling check
	// uses (PriorCost + this run's running spend) so a chain of
	// resumes can't escape the ceiling — without this a $5 ceiling
	// could be exceeded by the operator simply re-resuming N times.
	PriorCostMicrosUSD int64
	LastError          string
	StartedAt          time.Time
	FinishedAt         time.Time
	RequestID          string
	TraceID            string
	RootSpanID         string
	OtelStatusCode     string
	OtelStatusMessage  string
	ContextPacket      json.RawMessage
	// InputRef is an opaque, application-owned reference to rich input that
	// must be hydrated immediately before execution. The task runtime persists
	// the reference, never the referenced binary body. Same-input resume and
	// retry runs inherit it; chat continuations replace or clear it. Public
	// task-run renderers intentionally omit it.
	InputRef string
	// InputProviderInstance is the opaque provider instance admitted for
	// InputRef. Admission can resolve it before the final gateway route, so it
	// protects the provider generation while policy and routing resolve the
	// concrete model. It contains no credential or endpoint data and public
	// task-run renderers intentionally omit it.
	InputProviderInstance ProviderInstanceIdentity
	// InputProviderDispatchRecorded marks the final gateway route as durable
	// immediately before provider I/O. Unlike InputProviderInstance, it is not
	// set during admission. Once true, the provider, kind, model, and instance
	// are immutable for this rich input across recovery and same-input retries.
	// Public task-run renderers intentionally omit it.
	InputProviderDispatchRecorded bool
	// InputProviderDisclosedInstance records the provider instance that actually
	// received InputRef. It remains empty when admission failed before a
	// provider dispatch, so transcript history cannot mistake an admission
	// fence for a disclosure boundary. Public task-run renderers intentionally
	// omit it.
	InputProviderDisclosedInstance ProviderInstanceIdentity
	// ToolCallingVerification carries the private manual-proof fence for a
	// tools-on Hecate Chat run without rich input. It is zero for ordinary task
	// runs, which retain their existing optimistic unknown-capability behavior.
	// Public task-run renderers intentionally omit it.
	ToolCallingVerification ToolCallingVerificationFence
	// ScheduleID and ScheduleOccurrenceID identify the durable schedule
	// occurrence that created this run. They are both empty for manually
	// started runs. ScheduledFor is the occurrence's nominal wall-clock time,
	// which can precede StartedAt when the runtime coalesces a missed trigger.
	ScheduleID           string
	ScheduleOccurrenceID string
	ScheduledFor         time.Time
	// Private to this occurrence. The frozen kind keeps an in-flight review
	// from becoming a report source if its Task is rescheduled. Only a
	// reviewer receives a bounded excerpt; neither field is a Task default.
	ScheduleKind    string `json:",omitempty"`
	ReviewExcerpt   string `json:",omitempty"`
	ReviewTruncated bool   `json:",omitempty"`
}

type TaskStep struct {
	ID            string
	TaskID        string
	RunID         string
	ParentStepID  string
	Index         int
	Kind          string
	Title         string
	Status        string
	Phase         string
	Result        string
	ToolName      string
	Input         map[string]any
	OutputSummary map[string]any
	ExitCode      int
	Error         string
	ErrorKind     string
	ApprovalID    string
	StartedAt     time.Time
	FinishedAt    time.Time
	RequestID     string
	TraceID       string
	SpanID        string
	ParentSpanID  string
	// Private per-call usage, kept off the public OutputSummary. A typed
	// integer survives a SQL JSON round trip without float64 conversion.
	TeammateTokens int64 `json:",omitempty"`
	// AppActionRoute binds each pending app action to its requesting model.
	// Persist it privately across worker changes and approval pauses. Omit
	// this field from API step projections, public events and telemetry.
	// Preserve the checkpoint key used when only reads carried this binding.
	AppActionRoute AppActionRoute `json:"AppReadRoute,omitzero"`
}

type AppActionRoute struct {
	Provider string
	Model    string
	Instance ProviderInstanceIdentity
	// Older local checkpoints could carry a durable identity even when
	// an environment key supplied access to the model.
	EnvironmentKeyIsolated bool `json:",omitempty"`
}

func (r AppActionRoute) Valid() bool {
	return strings.TrimSpace(r.Provider) != "" && strings.TrimSpace(r.Model) != "" && r.Instance.Valid()
}

type TaskApproval struct {
	ID                      string
	TaskID                  string
	RunID                   string
	StepID                  string
	Kind                    string
	Status                  string
	Reason                  string
	ActionSummary           []string
	ActionSummaryIncomplete bool
	RequestedBy             string
	ResolvedBy              string
	ResolutionNote          string
	CreatedAt               time.Time
	ResolvedAt              time.Time
	RequestID               string
	TraceID                 string
	SpanID                  string
}

// InboxAppAction is a closed set of navigation labels. Never forward a
// free-form tool name, arguments, or the approval reason to the inbox.
func (a TaskApproval) InboxAppAction() string {
	if a.ActionSummaryIncomplete || len(a.ActionSummary) != 2 {
		return ""
	}
	switch a.ActionSummary[0] {
	case "gmail_user_search", "calendar_user_list", "slack_user_history":
		if a.Kind == "connected_app_read" {
			return a.ActionSummary[0]
		}
	case "gmail_send", "calendar_create", "slack_post":
		if a.Kind == "connected_app_write" {
			return a.ActionSummary[0]
		}
	}
	return ""
}

type TaskArtifact struct {
	ID          string
	TaskID      string
	RunID       string
	StepID      string
	Kind        string
	Name        string
	Description string
	MimeType    string
	StorageKind string
	Path        string
	ContentText string
	ObjectRef   string
	SizeBytes   int64
	SHA256      string
	Status      string
	CreatedAt   time.Time
	RequestID   string
	TraceID     string
	SpanID      string
}

type TaskRunEvent struct {
	ID        string
	TaskID    string
	RunID     string
	Sequence  int64
	EventType string
	Data      map[string]any
	CreatedAt time.Time
	RequestID string
	TraceID   string
}

func IsTerminalTaskRunStatus(status string) bool {
	switch status {
	case "completed", "failed", "cancelled":
		return true
	default:
		return false
	}
}
