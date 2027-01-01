package chat

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/hecatehq/hecate/internal/agentcontrols"
	"github.com/hecatehq/hecate/pkg/types"
)

type Session struct {
	// LiveGoalTurnID is overlaid on read, never persisted. Without a live
	// coordinator a partial goal is interrupted, not authority to execute.
	LiveGoalTurnID  string `json:"-"`
	ID              string
	Title           string
	ProjectID       string
	Teammate        *TeammateSnapshot
	AgentID         string
	DriverKind      string
	NativeSessionID string
	Workspace       string
	// WorkspaceMode records whether Hecate-owned task turns run in an
	// isolated copy of Workspace or directly in it. Legacy rows leave this
	// empty and retain the historical in-place behavior through
	// EffectiveWorkspaceMode.
	WorkspaceMode string
	// WorkspaceBranch is captured when the session is created so API
	// snapshots don't spawn git on every streamed update.
	WorkspaceBranch string
	Status          string
	TaskID          string
	LatestRunID     string
	Provider        string
	Model           string
	Capabilities    types.ModelCapabilities
	// AgentPreset is the immutable Hecate-owned runtime posture selected when
	// this Hecate Chat session was created. It is a snapshot rather than a live
	// profile reference, so a later preset edit or deletion cannot rewrite a
	// historical transcript or a backing Task retry.
	//
	// External-agent sessions never carry this field. Project-role context,
	// skills and external-agent options are deliberately
	// outside this small Chat contract.
	AgentPreset       *AgentPresetSnapshot
	WorkspaceSkills   []types.WorkspaceSkillSnapshot
	ConfigOptions     []agentcontrols.ConfigOption
	AvailableCommands []agentcontrols.Command
	// AvailableCommandsAuthoritative records that an ACP peer has published a
	// live replacement catalog. It is deliberately internal state: API clients
	// receive the catalog itself, not the ordering fence that protects it from
	// an older prepare/run/config snapshot.
	AvailableCommandsAuthoritative bool
	AgentInfo                      *agentcontrols.ImplementationInfo
	MCPServers                     []types.MCPServerConfig
	RTKEnabled                     bool
	// TurnsUsed counts how many user→assistant round-trips have completed
	// (successfully or with failure) in this session. Used to enforce the
	// HECATE_CHAT_MAX_TURNS_PER_SESSION ceiling.
	TurnsUsed      int
	ContextSummary ContextSummary
	CreatedAt      time.Time
	UpdatedAt      time.Time
	Messages       []Message
}

// TeammateSnapshot preserves the initial contact on a session and the selected
// project member on each turn. Historical attribution grants no permissions.
type TeammateSnapshot struct {
	// Only session bindings carry these. The first chat labels the shared
	// workspace even if its transcript is deleted before its successors.
	WorkspaceOriginID    string `json:"workspace_origin_id,omitempty"`
	WorkspaceSourceRunID string `json:"workspace_source_run_id,omitempty"`
	AgentPresetID        string `json:"agent_preset_id,omitempty"`
	AgentPresetName      string `json:"agent_preset_name,omitempty"`
	ExecutionRevision    string `json:"execution_revision,omitempty"`
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	ProjectID            string `json:"project_id,omitempty"`
	RoleID               string `json:"role_id,omitempty"`
	MembershipRevision   string `json:"membership_revision,omitempty"`
}

func (session Session) validateTeammate() error {
	for i := range session.Messages {
		if err := session.validateMessageTeammate(session.Messages[i].Teammate); err != nil {
			return err
		}
	}
	if session.Teammate == nil {
		return nil
	}
	if session.WorkspaceMode != WorkspaceModePersistent ||
		session.AgentID != DefaultAgentID || session.NativeSessionID != "" ||
		(session.DriverKind != "" && session.DriverKind != DefaultAgentID) {
		return fmt.Errorf("teammate chats require a persistent Hecate session")
	}
	if err := session.Teammate.validate(session.ProjectID); err != nil {
		return err
	}
	if t := session.Teammate; t.WorkspaceOriginID != "" || t.WorkspaceSourceRunID != "" {
		if strings.TrimSpace(t.WorkspaceOriginID) == "" || strings.TrimSpace(session.Workspace) == "" ||
			(t.WorkspaceOriginID == session.ID) != (t.WorkspaceSourceRunID == "") {
			return fmt.Errorf("invalid shared teammate workspace")
		}
	}
	// A personal conversation runs with its frozen preset, never a fallback
	// policy. Project profiles instead belong to individual Task segments.
	if t := session.Teammate; session.ProjectID == "" && t.AgentPresetID != "" {
		p := session.AgentPreset
		if p.Empty() || !p.ToolsEnabled || p.ID != t.AgentPresetID || p.Name != t.AgentPresetName || p.ExecutionRevision() != t.ExecutionRevision {
			return fmt.Errorf("personal teammate execution profile does not match the saved policy")
		}
	}
	return nil
}

func (session Session) validateMessageTeammate(teammate *TeammateSnapshot) error {
	if teammate == nil {
		return nil
	}
	if session.Teammate == nil || session.ProjectID == "" || teammate.WorkspaceOriginID != "" || teammate.WorkspaceSourceRunID != "" {
		return fmt.Errorf("message teammate requires a project teammate chat")
	}
	return teammate.validate(session.ProjectID)
}

func (snapshot TeammateSnapshot) validate(projectID string) error {
	if snapshot.AgentPresetID != "" || snapshot.AgentPresetName != "" || snapshot.ExecutionRevision != "" {
		if strings.TrimSpace(snapshot.AgentPresetID) == "" || strings.TrimSpace(snapshot.AgentPresetName) == "" ||
			strings.TrimSpace(snapshot.ExecutionRevision) == "" {
			return fmt.Errorf("incomplete teammate execution profile")
		}
	}
	if strings.TrimSpace(snapshot.ID) == "" || strings.TrimSpace(snapshot.Name) == "" || snapshot.ProjectID != projectID {
		return fmt.Errorf("invalid chat teammate snapshot")
	}
	if projectID == "" {
		if snapshot.MembershipRevision != "" || snapshot.RoleID != "" {
			return fmt.Errorf("personal teammate chats cannot carry project membership")
		}
	} else if strings.TrimSpace(projectID) == "" || strings.TrimSpace(snapshot.MembershipRevision) == "" ||
		(snapshot.RoleID != "" && strings.TrimSpace(snapshot.RoleID) == "") {
		return fmt.Errorf("invalid chat teammate membership")
	}
	return nil
}

func (snapshot *TeammateSnapshot) equal(other *TeammateSnapshot) bool {
	return snapshot == other || snapshot != nil && other != nil && *snapshot == *other
}

func cloneTeammateSnapshot(snapshot *TeammateSnapshot) *TeammateSnapshot {
	if snapshot == nil {
		return nil
	}
	clone := *snapshot
	return &clone
}

// Keep both full-session mutation paths tied to the original row and binding.
// Callbacks may mutate the snapshot in place or retain its pointer after return.
func (session *Session) applyUpdate(update func(*Session)) error {
	next := cloneSession(*session)
	update(&next)
	if next.ID != session.ID {
		return fmt.Errorf("chat session id cannot change")
	}
	if !session.Teammate.equal(next.Teammate) {
		return fmt.Errorf("chat teammate cannot change")
	}
	if session.SharedWorkspace() && next.Workspace != session.Workspace {
		return fmt.Errorf("shared teammate workspace cannot change")
	}
	if session.Teammate != nil && session.ProjectID != "" {
		if len(next.Messages) != len(session.Messages) {
			return fmt.Errorf("cannot replace project teammate transcript")
		}
		for i := range session.Messages {
			if err := session.Messages[i].validateUpdate(&next.Messages[i]); err != nil {
				return err
			}
		}
	}
	if err := next.validateTeammate(); err != nil {
		return err
	}
	*session = next
	session.UpdatedAt = time.Now().UTC()
	return nil
}

func (message *Message) validateUpdate(next *Message) error {
	if message.ID != next.ID || !message.Teammate.equal(next.Teammate) {
		return fmt.Errorf("chat message id and teammate cannot change")
	}
	return nil
}

func (message *Message) applyUpdate(update func(*Message)) error {
	next := cloneMessage(*message)
	update(&next)
	if err := message.validateUpdate(&next); err != nil {
		return err
	}
	teammate := message.Teammate
	*message = next
	message.Teammate = teammate
	return nil
}

// AgentPresetSnapshot is the Hecate Chat-safe subset of an Agent Preset.
// Keep it independent from agentprofiles.Profile: Chat owns its durable
// execution record and must not inherit project-assignment or external-agent
// behavior by accident.
type AgentPresetSnapshot struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	ProviderHint     string `json:"provider_hint,omitempty"`
	ModelHint        string `json:"model_hint,omitempty"`
	Instructions     string `json:"instructions,omitempty"`
	ExecutionProfile string `json:"execution_profile,omitempty"`
	ToolsEnabled     bool   `json:"tools_enabled"`
	WritesAllowed    bool   `json:"writes_allowed"`
	NetworkAllowed   bool   `json:"network_allowed"`
	// Nil browser grants identify legacy snapshots and must never inherit
	// capabilities from a subsequently edited live preset.
	BrowserAllowed             *bool    `json:"browser_allowed,omitempty"`
	BrowserInteractionsAllowed *bool    `json:"browser_interactions_allowed,omitempty"`
	BrowserTextEntryAllowed    *bool    `json:"browser_text_entry_allowed,omitempty"`
	BrowserAllowedOrigins      []string `json:"browser_allowed_origins,omitempty"`
	// ApprovalPolicy is always explicit for newly created sessions, including
	// "inherit". An empty value therefore identifies a legacy snapshot and must
	// not activate a Chat-specific approval layer.
	ApprovalPolicy string `json:"approval_policy,omitempty"`
}

func (snapshot *AgentPresetSnapshot) Empty() bool {
	return snapshot == nil || strings.TrimSpace(snapshot.ID) == ""
}

// ExecutionRevision identifies the effective Chat policy, including
// instructions and built-in defaults. Preserve this encoding for frozen
// teammate sessions when extending AgentPresetSnapshot.
func (snapshot *AgentPresetSnapshot) ExecutionRevision() string {
	encoded, err := json.Marshal(snapshot)
	if err != nil || snapshot.Empty() {
		return ""
	}
	sum := sha256.Sum256(encoded)
	return hex.EncodeToString(sum[:])
}

const (
	WorkspaceModePersistent = "persistent"
	WorkspaceModeEphemeral  = "ephemeral"
	WorkspaceModeInPlace    = "in_place"
)

// EffectiveWorkspaceMode preserves the historical Hecate Chat behavior for
// sessions created before workspace posture was persisted. New clients send
// an explicit value, with the operator UI defaulting to an isolated workspace.
func EffectiveWorkspaceMode(mode string) string {
	mode = strings.TrimSpace(mode)
	if mode == "" {
		return WorkspaceModeInPlace
	}
	return mode
}

type Message struct {
	// HistoryBoundary prevents later project handoffs from replaying
	// private turns or reaching back across an explicit fresh start.
	HistoryBoundary bool `json:",omitempty"`
	ID              string
	ExecutionMode   string
	// ToolsEnabled records whether the user submitted this turn with
	// tools on. Independent of ExecutionMode: a Hecate-task turn with
	// ToolsEnabled=false dispatches directly to the model without
	// creating an agent_loop task.
	ToolsEnabled bool
	SegmentID    string
	// TurnID identifies the Chat turn shared by its user and assistant
	// messages. RunID is separate and is populated only when that turn is
	// backed by a real Task Run.
	TurnID          string
	TaskID          string
	RunID           string
	RequestID       string
	TraceID         string
	SpanID          string
	Role            string
	Teammate        *TeammateSnapshot
	Content         string
	Attachments     []MessageAttachment
	RawOutput       string
	AgentID         string
	AgentName       string
	DriverKind      string
	NativeSessionID string
	AgentInfo       *agentcontrols.ImplementationInfo
	Status          string
	ExitCode        int
	CostMode        string
	Provider        string
	// ProviderInstance is an internal, opaque fence for provider-bound binary
	// history. It is persisted but never rendered into chat API responses.
	ProviderInstance types.ProviderInstanceIdentity
	Model            string
	Capabilities     types.ModelCapabilities
	Workspace        string
	DiffStat         string
	Diff             string
	CreatedAt        time.Time
	StartedAt        time.Time
	CompletedAt      time.Time
	Error            string
	AgentFailureKind agentcontrols.FailureKind
	Activities       []Activity
	Usage            Usage
	Timing           Timing
	// Context is attached to assistant messages. It records metadata about the
	// context sources visible to the operator, without prompt bodies or file
	// contents.
	Context ContextPacket
}

// MessageAttachment is the immutable metadata snapshot stored with a chat
// message. Binary bodies live in chatattachments and are hydrated only for an
// outbound model/agent request or a Hecate-native content response; middleware
// applies the optional runtime-token or remote-runtime identity guard.
type MessageAttachment struct {
	ID        string    `json:"id"`
	Filename  string    `json:"filename"`
	MediaType string    `json:"media_type"`
	SizeBytes int64     `json:"size_bytes"`
	SHA256    string    `json:"sha256"`
	CreatedAt time.Time `json:"created_at"`
}

type Activity struct {
	Remove bool `json:"-"`
	// ReplaceToolFields is transient merge intent, never persisted.
	ReplaceToolFields bool      `json:"-"`
	ID                string    `json:"id,omitempty"`
	Type              string    `json:"type"`
	Status            string    `json:"status,omitempty"`
	Kind              string    `json:"kind,omitempty"`
	Title             string    `json:"title"`
	Detail            string    `json:"detail,omitempty"`
	CreatedAt         time.Time `json:"created_at,omitempty"`
	ArtifactID        string    `json:"artifact_id,omitempty"`
	// StepID preserves native Task provenance so retained artifacts can be
	// correlated with execution status; legacy and ACP activities leave it empty.
	StepID string `json:"step_id,omitempty"`
	// ArtifactSizeBytes is populated for task artifact activities.
	// It lets chat diagnostics hide empty stdout/stderr captures while
	// still linking useful non-empty run output.
	ArtifactSizeBytes int64 `json:"artifact_size_bytes,omitempty"`
	// ArtifactPreview carries a capped text preview for stdout/stderr-like
	// artifacts so chat diagnostics can explain a failed tool without forcing
	// the operator to leave the transcript.
	ArtifactPreview string `json:"artifact_preview,omitempty"`
	ApprovalID      string `json:"approval_id,omitempty"`
	// ActionSummary is the bounded, sanitized ordered bundle covered by an
	// approval decision. It is safe to persist with the compact Chat activity.
	ActionSummary           []string `json:"action_summary,omitempty"`
	ActionSummaryIncomplete bool     `json:"action_summary_incomplete,omitempty"`
	NeedsAction             bool     `json:"needs_action,omitempty"`
	MCPApp                  *MCPApp  `json:"mcp_app,omitempty"`
}

type MCPApp struct {
	ResourceURI     string          `json:"resource_uri,omitempty"`
	MIMEType        string          `json:"mime_type,omitempty"`
	HTML            string          `json:"html,omitempty"`
	HTMLTruncated   bool            `json:"html_truncated,omitempty"`
	ToolName        string          `json:"tool_name,omitempty"`
	ToolInput       json.RawMessage `json:"tool_input,omitempty"`
	ToolResult      json.RawMessage `json:"tool_result,omitempty"`
	ResourceMeta    json.RawMessage `json:"resource_meta,omitempty"`
	ToolMeta        json.RawMessage `json:"tool_meta,omitempty"`
	ToolInputSchema json.RawMessage `json:"tool_input_schema,omitempty"`
	Error           string          `json:"error,omitempty"`
}

// GoalOutcomeDelegated records a settled handoff request, not permission to
// run the colleague after a restart.
const GoalOutcomeDelegated = "delegated"

type ContextPacket struct {
	// Internal transcript links, not instructions or execution grants. The
	// goal ID points at the original user turn. Only a settled assistant
	// response carries a checkpoint outcome.
	GoalID         string `json:"goal_id,omitempty"`
	GoalOutcome    string `json:"goal_outcome,omitempty"`
	GoalDelegateID string `json:"goal_delegate_id,omitempty"`
	// Review decisions belong to the transcript, not the execution prompt.
	// Acceptance marks the reviewed assistant report; a change request
	// references that report's turn from the next operator launch.
	GoalAcceptedAt   string `json:"goal_accepted_at,omitempty"`
	GoalReviewTurnID string `json:"goal_review_turn_id,omitempty"`
	// DelegationRequested identifies an intermediate lead response even if
	// the next assistant row could not be appended. Not part of the public packet.
	DelegationRequested  bool            `json:"delegation_requested,omitempty"`
	ID                   string          `json:"id,omitempty"`
	Version              string          `json:"version,omitempty"`
	ExecutionMode        string          `json:"execution_mode,omitempty"`
	Provider             string          `json:"provider,omitempty"`
	Model                string          `json:"model,omitempty"`
	ExecutionProfile     string          `json:"execution_profile,omitempty"`
	Workspace            string          `json:"workspace,omitempty"`
	SystemPromptIncluded bool            `json:"system_prompt_included,omitempty"`
	MessageCount         int             `json:"message_count,omitempty"`
	Refs                 *ContextRefs    `json:"refs,omitempty"`
	Sources              []ContextSource `json:"sources,omitempty"`
	Items                []ContextItem   `json:"items,omitempty"`
}

type ContextRefs struct {
	SessionID    string `json:"session_id,omitempty"`
	TurnID       string `json:"turn_id,omitempty"`
	MessageID    string `json:"message_id,omitempty"`
	TaskID       string `json:"task_id,omitempty"`
	RunID        string `json:"run_id,omitempty"`
	ProjectID    string `json:"project_id,omitempty"`
	WorkItemID   string `json:"work_item_id,omitempty"`
	AssignmentID string `json:"assignment_id,omitempty"`
	RoleID       string `json:"role_id,omitempty"`
}

type ContextSource struct {
	Kind   string `json:"kind"`
	Label  string `json:"label"`
	Detail string `json:"detail,omitempty"`
	Trust  string `json:"trust,omitempty"`
}

type ContextItem struct {
	Section         string            `json:"section,omitempty"`
	Kind            string            `json:"kind"`
	TrustLevel      string            `json:"trust_level"`
	Origin          string            `json:"origin"`
	Title           string            `json:"title"`
	Body            string            `json:"body,omitempty"`
	BodyRef         string            `json:"body_ref,omitempty"`
	Included        bool              `json:"included"`
	InclusionReason string            `json:"inclusion_reason,omitempty"`
	Metadata        map[string]string `json:"metadata,omitempty"`
}

func (packet ContextPacket) Empty() bool {
	return packet.GoalID == "" && packet.GoalOutcome == "" && packet.GoalDelegateID == "" &&
		packet.GoalAcceptedAt == "" && packet.GoalReviewTurnID == "" && !packet.DelegationRequested &&
		packet.Version == "" &&
		packet.ExecutionMode == "" &&
		packet.Provider == "" &&
		packet.Model == "" &&
		packet.Workspace == "" &&
		!packet.SystemPromptIncluded &&
		packet.MessageCount == 0 &&
		len(packet.Sources) == 0 &&
		len(packet.Items) == 0
}

type ContextSummary struct {
	Content          string    `json:"content,omitempty"`
	MessageCount     int       `json:"message_count,omitempty"`
	ThroughMessageID string    `json:"through_message_id,omitempty"`
	Strategy         string    `json:"strategy,omitempty"`
	CompactedAt      time.Time `json:"compacted_at,omitempty"`
}

func (summary ContextSummary) Empty() bool {
	return strings.TrimSpace(summary.Content) == "" &&
		summary.MessageCount == 0 &&
		strings.TrimSpace(summary.ThroughMessageID) == "" &&
		strings.TrimSpace(summary.Strategy) == "" &&
		summary.CompactedAt.IsZero()
}

type Usage struct {
	ContextSize          int    `json:"context_size,omitempty"`
	ContextUsed          int    `json:"context_used,omitempty"`
	ReportedCostAmount   string `json:"reported_cost_amount,omitempty"`
	ReportedCostCurrency string `json:"reported_cost_currency,omitempty"`
}

func (u Usage) Empty() bool {
	return u.ContextSize == 0 && u.ContextUsed == 0 && u.ReportedCostAmount == "" && u.ReportedCostCurrency == ""
}

type Timing struct {
	TotalMS        int64  `json:"total_ms,omitempty"`
	QueueMS        int64  `json:"queue_ms,omitempty"`
	ModelMS        int64  `json:"model_ms,omitempty"`
	ToolMS         int64  `json:"tool_ms,omitempty"`
	ApprovalWaitMS int64  `json:"approval_wait_ms,omitempty"`
	OverheadMS     int64  `json:"overhead_ms,omitempty"`
	ModelCallCount int    `json:"model_call_count,omitempty"`
	ToolCount      int    `json:"tool_count,omitempty"`
	Bottleneck     string `json:"bottleneck,omitempty"`
	BottleneckMS   int64  `json:"bottleneck_ms,omitempty"`
}

func (t Timing) Empty() bool {
	return t.TotalMS == 0 &&
		t.QueueMS == 0 &&
		t.ModelMS == 0 &&
		t.ToolMS == 0 &&
		t.ApprovalWaitMS == 0 &&
		t.OverheadMS == 0 &&
		t.ModelCallCount == 0 &&
		t.ToolCount == 0 &&
		t.Bottleneck == "" &&
		t.BottleneckMS == 0
}

type Store interface {
	CreateWithWorkspace(ctx context.Context, session Session, sourceID string) (Session, error)
	Backend() string
	Create(ctx context.Context, session Session) (Session, error)
	Get(ctx context.Context, id string) (Session, bool, error)
	List(ctx context.Context) ([]Session, error)
	// ListWorkspaceOwnerSummaries returns a bounded, ID-ordered page containing
	// only sessions or messages that may still own active work. It must not
	// hydrate transcript bodies. Unknown non-empty statuses are candidates so a
	// rolling-version downgrade cannot hide future active states.
	ListWorkspaceOwnerSummaries(ctx context.Context, afterID string, limit int) ([]WorkspaceOwnerSummary, error)
	Delete(ctx context.Context, id string) error
	DeleteByProjectID(ctx context.Context, projectID string) error
	UpdateSession(ctx context.Context, id string, update func(*Session)) (Session, error)
	AppendMessage(ctx context.Context, sessionID string, message Message) (Session, error)
	MessageRequestLeaseTTL() time.Duration
	ClaimMessageRequest(ctx context.Context, sessionID, clientRequestID string, fingerprint MessageRequestFingerprint) (MessageRequestClaim, error)
	RenewMessageRequest(ctx context.Context, req RenewMessageRequestRequest) error
	CommitMessageRequest(ctx context.Context, lease MessageRequestLease, message Message) (Session, error)
	ReleaseMessageRequest(ctx context.Context, lease MessageRequestLease) error
	UpdateMessage(ctx context.Context, sessionID string, messageID string, update func(*Message)) (Session, error)
	// LinkTaskRun atomically binds a newly created Hecate task/run to its
	// session and the user/assistant message pair that launched it. Managed
	// workspace rebinding must never leave those three durable projections
	// disagreeing about which workspace Review should inspect.
	LinkTaskRun(ctx context.Context, sessionID, userMessageID, assistantMessageID string, update func(*Session, *Message, *Message)) (Session, error)
}

// WorkspaceOwnerSummary is the minimum durable chat state needed to decide
// whether a workspace has an active owner. HasPotentialActiveMessage remains
// true for known active and unknown non-terminal persisted message statuses.
type WorkspaceOwnerSummary struct {
	ID                        string
	Workspace                 string
	Status                    string
	HasPotentialActiveMessage bool
}

func IsActiveWorkStatus(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "pending", "queued", "running", "in_progress", "awaiting_approval":
		return true
	default:
		return false
	}
}

// IsPotentialWorkspaceOwnerStatus is the fail-closed durable-admission view of
// a chat status. Unlike interactive busy rendering, it treats an unknown
// non-empty value as active so older binaries cannot discard work owned by a
// newer status introduced during a rolling upgrade.
func IsPotentialWorkspaceOwnerStatus(status string) bool {
	switch strings.ToLower(strings.TrimSpace(status)) {
	case "", "idle", "completed", "failed", "cancelled":
		return false
	default:
		return true
	}
}

func ReconcileInterruptedTurns(ctx context.Context, store Store, now time.Time) (int, error) {
	return ReconcileInterruptedTurnsWithTasks(ctx, store, now, nil)
}

// ReconcileInterruptedTurnsWithTasks keeps a turn whose durable owner can
// still finish it after the in-process watcher disappeared.
func ReconcileInterruptedTurnsWithTasks(ctx context.Context, store Store, now time.Time, keep func(Session) bool) (int, error) {
	if store == nil {
		return 0, nil
	}
	if now.IsZero() {
		now = time.Now().UTC()
	}
	sessions, err := store.List(ctx)
	if err != nil {
		return 0, err
	}
	reconciled := 0
	for _, summary := range sessions {
		session, ok, err := store.Get(ctx, summary.ID)
		if err != nil {
			return reconciled, err
		}
		if !ok {
			continue
		}
		if keep != nil && keep(session) {
			continue
		}
		sessionReconciled := false
		goalTurn := ""
		for _, message := range session.Messages {
			if message.Role == "user" && message.Context.GoalID != "" {
				goalTurn = message.TurnID
			}
			// A persisted Task can still have a queue entry or an approval.
			// Only its in-process goal watcher was lost. Settle that watcher
			// without changing the backing Task or granting another step.
			goal := goalTurn != "" && goalTurn == message.TurnID
			if message.Role != "assistant" || (message.Status != "running" && !(goal && IsActiveWorkStatus(message.Status))) {
				continue
			}
			if _, err := store.UpdateMessage(ctx, session.ID, message.ID, func(item *Message) {
				item.Status = "cancelled"
				item.ExitCode = 1
				item.CompletedAt = now
				item.Error = "interrupted by Hecate restart"
				if goal {
					item.Context.GoalOutcome = "interrupted"
					item.Error = "Goal interrupted by restart. Check the linked Task and any pending approval before continuing."
				}
				if item.Content == "" {
					item.Content = "Agent turn interrupted by Hecate restart."
				}
				if !activityTypeExists(item.Activities, "interrupted") {
					item.Activities = append(item.Activities, Activity{
						Type:      "interrupted",
						Status:    "cancelled",
						Title:     "Interrupted by restart",
						Detail:    "Hecate restarted before this agent turn finished.",
						CreatedAt: now,
					})
				}
			}); err != nil {
				return reconciled, err
			}
			reconciled++
			sessionReconciled = true
		}
		if !sessionReconciled && session.Status == "running" {
			if _, err := store.UpdateSession(ctx, session.ID, func(item *Session) {
				item.Status = "cancelled"
			}); err != nil {
				return reconciled, err
			}
			reconciled++
		}
	}
	return reconciled, nil
}

func activityTypeExists(items []Activity, typ string) bool {
	for _, item := range items {
		if item.Type == typ {
			return true
		}
	}
	return false
}

type MemoryStore struct {
	mu       sync.Mutex
	sessions map[string]Session
	// workspaceOwners is the active/potential-owner projection used by
	// destructive workspace admission. workspaceOwnerIDs keeps it ordered so
	// cursor reads never rescan full sessions or message histories.
	workspaceOwners   map[string]WorkspaceOwnerSummary
	workspaceOwnerIDs []string
	// workspaceOwnerMessageIndex caches the latest potentially-active message
	// position for incremental append/update projection maintenance.
	workspaceOwnerMessageIndex map[string]int
	messageRequests            map[messageRequestKey]*memoryMessageRequest
	messageRequestNow          func() time.Time
}

func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		sessions:                   make(map[string]Session),
		workspaceOwners:            make(map[string]WorkspaceOwnerSummary),
		workspaceOwnerMessageIndex: make(map[string]int),
		messageRequests:            make(map[messageRequestKey]*memoryMessageRequest),
		messageRequestNow:          time.Now,
	}
}

func (s *MemoryStore) MessageRequestLeaseTTL() time.Duration {
	return MessageRequestLeaseStaleAfter
}

func (s *MemoryStore) messageRequestNowUTC() time.Time {
	if s.messageRequestNow == nil {
		return time.Now().UTC()
	}
	return s.messageRequestNow().UTC()
}

func (s *MemoryStore) setMessageRequestNow(now func() time.Time) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.messageRequestNow = now
}

func (s *MemoryStore) Backend() string {
	return "memory"
}

func (s *MemoryStore) Create(_ context.Context, session Session) (Session, error) {
	return s.create(session, "")
}

func (s *MemoryStore) CreateWithWorkspace(_ context.Context, session Session, sourceID string) (Session, error) {
	return s.create(session, sourceID)
}

func (s *MemoryStore) create(session Session, sourceID string) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if session.ID == "" {
		return Session{}, fmt.Errorf("session id is required")
	}
	now := time.Now().UTC()
	if session.CreatedAt.IsZero() {
		session.CreatedAt = now
	}
	session.UpdatedAt = session.CreatedAt
	if session.Status == "" {
		session.Status = "idle"
	}
	session.Messages = append([]Message(nil), session.Messages...)
	if session.AgentID == "" {
		session.AgentID = DefaultAgentID
	}
	if err := session.validateTeammate(); err != nil {
		return Session{}, err
	}
	if prev, ok := s.sessions[session.ID]; ok && (prev.Teammate != nil || session.Teammate != nil) {
		return Session{}, fmt.Errorf("cannot overwrite a chat with a teammate binding")
	}
	if sourceID != "" || session.SharedWorkspace() {
		source := s.sessions[sourceID]
		if err := source.shareWorkspaceWith(session); err != nil {
			return Session{}, err
		}
		s.sessions[source.ID] = source
	}
	// Keep the in-memory backend's ownership boundary equivalent to the SQL
	// backends. In particular, the frozen preset snapshot must not remain
	// reachable through the caller's input after Create returns.
	session = cloneSession(session)
	s.storeSessionLocked(session.ID, session)
	return cloneSession(session), nil
}

func (s *MemoryStore) Get(_ context.Context, id string) (Session, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[id]
	if !ok {
		return Session{}, false, nil
	}
	return cloneSession(session), true, nil
}

func (s *MemoryStore) List(_ context.Context) ([]Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	items := make([]Session, 0, len(s.sessions))
	for _, session := range s.sessions {
		items = append(items, cloneSession(session))
	}
	sort.SliceStable(items, func(i, j int) bool {
		return items[i].UpdatedAt.After(items[j].UpdatedAt)
	})
	return items, nil
}

func (s *MemoryStore) ListWorkspaceOwnerSummaries(ctx context.Context, afterID string, limit int) ([]WorkspaceOwnerSummary, error) {
	if limit <= 0 {
		return nil, fmt.Errorf("workspace owner summary limit must be positive")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	first := sort.Search(len(s.workspaceOwnerIDs), func(index int) bool {
		return s.workspaceOwnerIDs[index] > afterID
	})
	last := min(first+limit, len(s.workspaceOwnerIDs))
	items := make([]WorkspaceOwnerSummary, 0, last-first)
	for _, id := range s.workspaceOwnerIDs[first:last] {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		items = append(items, s.workspaceOwners[id])
	}
	return items, nil
}

func (s *MemoryStore) Delete(_ context.Context, id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deleteSessionLocked(id)
	for key, record := range s.messageRequests {
		if key.SessionID != id {
			continue
		}
		if !record.committed {
			close(record.done)
		}
		delete(s.messageRequests, key)
	}
	return nil
}

func (s *MemoryStore) DeleteByProjectID(_ context.Context, projectID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, session := range s.sessions {
		if session.ProjectID == projectID {
			s.deleteSessionLocked(id)
			for key, record := range s.messageRequests {
				if key.SessionID != id {
					continue
				}
				if !record.committed {
					close(record.done)
				}
				delete(s.messageRequests, key)
			}
		}
	}
	return nil
}

func (s *MemoryStore) UpdateSession(_ context.Context, id string, update func(*Session)) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[id]
	if !ok {
		return Session{}, fmt.Errorf("agent chat session %q not found", id)
	}
	if err := session.applyUpdate(update); err != nil {
		return Session{}, err
	}
	s.storeSessionLocked(id, cloneSession(session))
	return cloneSession(session), nil
}

func (s *MemoryStore) AppendMessage(_ context.Context, sessionID string, message Message) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return Session{}, fmt.Errorf("agent chat session %q not found", sessionID)
	}
	if err := appendMemoryMessage(&session, message); err != nil {
		return Session{}, err
	}
	s.storeAppendedSessionLocked(sessionID, session)
	return cloneSession(session), nil
}

func appendMemoryMessage(session *Session, message Message) error {
	if message.ID == "" {
		return fmt.Errorf("message id is required")
	}
	if message.CreatedAt.IsZero() {
		message.CreatedAt = time.Now().UTC()
	}
	if err := session.validateMessageTeammate(message.Teammate); err != nil {
		return err
	}
	hydrateMessageRuntimeFromSession(&message, *session)
	session.Messages = append(session.Messages, cloneMessage(message))
	session.UpdatedAt = message.CreatedAt
	if message.Status != "" && message.Role == "assistant" {
		session.Status = message.Status
	}
	return nil
}

func (s *MemoryStore) UpdateMessage(_ context.Context, sessionID string, messageID string, update func(*Message)) (Session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return Session{}, fmt.Errorf("agent chat session %q not found", sessionID)
	}
	for i := range session.Messages {
		if session.Messages[i].ID != messageID {
			continue
		}
		previousStatus := session.Messages[i].Status
		if err := session.Messages[i].applyUpdate(update); err != nil {
			return Session{}, err
		}
		session.UpdatedAt = time.Now().UTC()
		if session.Messages[i].Status != "" && session.Messages[i].Role == "assistant" && session.Messages[i].Status != previousStatus {
			session.Status = session.Messages[i].Status
		}
		s.storeUpdatedMessageSessionLocked(sessionID, session, i)
		return cloneSession(session), nil
	}
	return Session{}, fmt.Errorf("agent chat message %q not found", messageID)
}

func (s *MemoryStore) LinkTaskRun(_ context.Context, sessionID, userMessageID, assistantMessageID string, update func(*Session, *Message, *Message)) (Session, error) {
	if strings.TrimSpace(userMessageID) == "" || strings.TrimSpace(assistantMessageID) == "" || userMessageID == assistantMessageID {
		return Session{}, fmt.Errorf("distinct task-run message ids are required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	session, ok := s.sessions[sessionID]
	if !ok {
		return Session{}, fmt.Errorf("agent chat session %q not found", sessionID)
	}
	userIndex, assistantIndex := -1, -1
	for i := range session.Messages {
		switch session.Messages[i].ID {
		case userMessageID:
			userIndex = i
		case assistantMessageID:
			assistantIndex = i
		}
	}
	if userIndex < 0 {
		return Session{}, fmt.Errorf("agent chat message %q not found", userMessageID)
	}
	if assistantIndex < 0 {
		return Session{}, fmt.Errorf("agent chat message %q not found", assistantMessageID)
	}
	if err := session.applyUpdate(func(item *Session) {
		update(item, &item.Messages[userIndex], &item.Messages[assistantIndex])
	}); err != nil {
		return Session{}, err
	}
	s.storeSessionLocked(sessionID, cloneSession(session))
	return cloneSession(session), nil
}

func (s *MemoryStore) storeSessionLocked(id string, session Session) {
	s.sessions[id] = session
	activeMessageIndex := -1
	for index := len(session.Messages) - 1; index >= 0; index-- {
		if IsPotentialWorkspaceOwnerStatus(session.Messages[index].Status) {
			activeMessageIndex = index
			break
		}
	}
	s.syncWorkspaceOwnerSummaryLocked(id, session, activeMessageIndex)
}

func (s *MemoryStore) storeAppendedSessionLocked(id string, session Session) {
	s.sessions[id] = session
	activeMessageIndex, ok := s.workspaceOwnerMessageIndex[id]
	if !ok {
		activeMessageIndex = -1
	}
	if index := len(session.Messages) - 1; index >= 0 && IsPotentialWorkspaceOwnerStatus(session.Messages[index].Status) {
		activeMessageIndex = index
	}
	s.syncWorkspaceOwnerSummaryLocked(id, session, activeMessageIndex)
}

func (s *MemoryStore) storeUpdatedMessageSessionLocked(id string, session Session, updatedIndex int) {
	s.sessions[id] = session
	activeMessageIndex, ok := s.workspaceOwnerMessageIndex[id]
	if !ok {
		activeMessageIndex = -1
	}
	if IsPotentialWorkspaceOwnerStatus(session.Messages[updatedIndex].Status) {
		if updatedIndex >= activeMessageIndex {
			activeMessageIndex = updatedIndex
		}
	} else if updatedIndex == activeMessageIndex {
		activeMessageIndex = -1
		for index := updatedIndex - 1; index >= 0; index-- {
			if IsPotentialWorkspaceOwnerStatus(session.Messages[index].Status) {
				activeMessageIndex = index
				break
			}
		}
	}
	s.syncWorkspaceOwnerSummaryLocked(id, session, activeMessageIndex)
}

func (s *MemoryStore) syncWorkspaceOwnerSummaryLocked(id string, session Session, activeMessageIndex int) {
	summary := WorkspaceOwnerSummary{ID: id, Workspace: session.Workspace, Status: session.Status}
	if activeMessageIndex >= 0 && activeMessageIndex < len(session.Messages) {
		summary.HasPotentialActiveMessage = true
		s.workspaceOwnerMessageIndex[id] = activeMessageIndex
	} else {
		delete(s.workspaceOwnerMessageIndex, id)
	}
	_, indexed := s.workspaceOwners[id]
	if !IsPotentialWorkspaceOwnerStatus(summary.Status) && !summary.HasPotentialActiveMessage {
		if indexed {
			delete(s.workspaceOwners, id)
			s.removeWorkspaceOwnerIDLocked(id)
		}
		return
	}
	s.workspaceOwners[id] = summary
	if indexed {
		return
	}
	index := sort.SearchStrings(s.workspaceOwnerIDs, id)
	s.workspaceOwnerIDs = append(s.workspaceOwnerIDs, "")
	copy(s.workspaceOwnerIDs[index+1:], s.workspaceOwnerIDs[index:])
	s.workspaceOwnerIDs[index] = id
}

func (s *MemoryStore) deleteSessionLocked(id string) {
	delete(s.sessions, id)
	delete(s.workspaceOwnerMessageIndex, id)
	if _, indexed := s.workspaceOwners[id]; !indexed {
		return
	}
	delete(s.workspaceOwners, id)
	s.removeWorkspaceOwnerIDLocked(id)
}

func (s *MemoryStore) removeWorkspaceOwnerIDLocked(id string) {
	index := sort.SearchStrings(s.workspaceOwnerIDs, id)
	if index >= len(s.workspaceOwnerIDs) || s.workspaceOwnerIDs[index] != id {
		return
	}
	copy(s.workspaceOwnerIDs[index:], s.workspaceOwnerIDs[index+1:])
	s.workspaceOwnerIDs = s.workspaceOwnerIDs[:len(s.workspaceOwnerIDs)-1]
}

func cloneSession(session Session) Session {
	session.Teammate = cloneTeammateSnapshot(session.Teammate)
	session.WorkspaceSkills = append([]types.WorkspaceSkillSnapshot(nil), session.WorkspaceSkills...)
	session.AgentPreset = cloneAgentPresetSnapshot(session.AgentPreset)
	session.ConfigOptions = cloneConfigOptions(session.ConfigOptions)
	session.AvailableCommands = cloneCommands(session.AvailableCommands)
	session.AgentInfo = cloneImplementationInfo(session.AgentInfo)
	session.MCPServers = cloneMCPServerConfigs(session.MCPServers)
	session.ContextSummary = cloneContextSummary(session.ContextSummary)
	session.Messages = append([]Message(nil), session.Messages...)
	for i := range session.Messages {
		session.Messages[i] = cloneMessage(session.Messages[i])
	}
	return session
}

func cloneMessage(message Message) Message {
	message.Teammate = cloneTeammateSnapshot(message.Teammate)
	message.AgentInfo = cloneImplementationInfo(message.AgentInfo)
	message.Attachments = append([]MessageAttachment(nil), message.Attachments...)
	message.Activities = append([]Activity(nil), message.Activities...)
	for i := range message.Activities {
		message.Activities[i].ActionSummary = append([]string(nil), message.Activities[i].ActionSummary...)
		message.Activities[i].MCPApp = cloneMCPApp(message.Activities[i].MCPApp)
	}
	message.Context.Sources = append([]ContextSource(nil), message.Context.Sources...)
	message.Context.Items = append([]ContextItem(nil), message.Context.Items...)
	for i := range message.Context.Items {
		message.Context.Items[i].Metadata = cloneStringMap(message.Context.Items[i].Metadata)
	}
	return message
}

func cloneAgentPresetSnapshot(snapshot *AgentPresetSnapshot) *AgentPresetSnapshot {
	if snapshot == nil {
		return nil
	}
	clone := *snapshot
	if snapshot.BrowserAllowed != nil {
		allowed := *snapshot.BrowserAllowed
		clone.BrowserAllowed = &allowed
	}
	if snapshot.BrowserInteractionsAllowed != nil {
		allowed := *snapshot.BrowserInteractionsAllowed
		clone.BrowserInteractionsAllowed = &allowed
	}
	if snapshot.BrowserTextEntryAllowed != nil {
		allowed := *snapshot.BrowserTextEntryAllowed
		clone.BrowserTextEntryAllowed = &allowed
	}
	clone.BrowserAllowedOrigins = append([]string(nil), snapshot.BrowserAllowedOrigins...)
	return &clone
}

func cloneImplementationInfo(info *agentcontrols.ImplementationInfo) *agentcontrols.ImplementationInfo {
	if info == nil {
		return nil
	}
	out := *info
	return &out
}

func cloneContextSummary(summary ContextSummary) ContextSummary {
	summary.Content = strings.TrimSpace(summary.Content)
	summary.ThroughMessageID = strings.TrimSpace(summary.ThroughMessageID)
	return summary
}

func cloneStringMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

func cloneMCPServerConfigs(values []types.MCPServerConfig) []types.MCPServerConfig {
	if values == nil {
		return nil
	}
	out := make([]types.MCPServerConfig, len(values))
	for i, value := range values {
		out[i] = value
		out[i].Args = append([]string(nil), value.Args...)
		out[i].Env = cloneStringMap(value.Env)
		out[i].Headers = cloneStringMap(value.Headers)
	}
	return out
}

func cloneMCPApp(app *MCPApp) *MCPApp {
	if app == nil {
		return nil
	}
	clone := *app
	clone.ToolInput = append(json.RawMessage(nil), app.ToolInput...)
	clone.ToolResult = append(json.RawMessage(nil), app.ToolResult...)
	clone.ResourceMeta = append(json.RawMessage(nil), app.ResourceMeta...)
	clone.ToolMeta = append(json.RawMessage(nil), app.ToolMeta...)
	clone.ToolInputSchema = append(json.RawMessage(nil), app.ToolInputSchema...)
	return &clone
}

func cloneConfigOptions(options []agentcontrols.ConfigOption) []agentcontrols.ConfigOption {
	if options == nil {
		return nil
	}
	out := make([]agentcontrols.ConfigOption, len(options))
	copy(out, options)
	for i := range out {
		if options[i].Options == nil {
			continue
		}
		out[i].Options = make([]agentcontrols.ConfigSelectOption, len(options[i].Options))
		copy(out[i].Options, options[i].Options)
	}
	return out
}

func cloneCommands(commands []agentcontrols.Command) []agentcontrols.Command {
	if commands == nil {
		return nil
	}
	out := make([]agentcontrols.Command, len(commands))
	copy(out, commands)
	return out
}

// ApplyAvailableCommandsBootstrap accepts a synchronous session snapshot only
// until an ACP peer has supplied an authoritative live replacement. This keeps
// an older prepare/run/config result from erasing a newer notification that
// arrived concurrently.
func ApplyAvailableCommandsBootstrap(session *Session, commands []agentcontrols.Command, known bool) {
	if session == nil || !known || session.AvailableCommandsAuthoritative {
		return
	}
	session.AvailableCommands = cloneCommands(commands)
}

// ApplyAvailableCommandsLive records the complete command snapshot last
// advertised by an ACP peer. An explicit empty list is authoritative too: it
// tells Hecate to clear commands the peer no longer offers.
func ApplyAvailableCommandsLive(session *Session, commands []agentcontrols.Command) {
	if session == nil {
		return
	}
	session.AvailableCommands = cloneCommands(commands)
	session.AvailableCommandsAuthoritative = true
}

// ResetAvailableCommandsAuthority discards a catalog bound to a prior native
// session. The next bootstrap snapshot or live peer notification may populate
// it for the replacement session.
func ResetAvailableCommandsAuthority(session *Session) {
	if session == nil {
		return
	}
	session.AvailableCommands = nil
	session.AvailableCommandsAuthoritative = false
}

const (
	DefaultAgentID             = "hecate"
	ExecutionModeHecateTask    = "hecate_task"
	ExecutionModeExternalAgent = "external_agent"
)

func hydrateMessageRuntimeFromSession(message *Message, session Session) {
	if message.ExecutionMode == "" {
		message.ExecutionMode = defaultMessageExecutionMode(session)
	}
	if message.TaskID == "" && message.ExecutionMode == ExecutionModeHecateTask && shouldHydrateMessageTaskID(message) {
		message.TaskID = session.TaskID
	}
	if message.AgentID == "" {
		message.AgentID = session.AgentID
	}
	if message.Provider == "" {
		message.Provider = session.Provider
	}
	if message.Model == "" {
		message.Model = session.Model
	}
	if message.Capabilities.ToolCalling == "" && message.Capabilities.ImageInput == "" && !message.Capabilities.Streaming && message.Capabilities.MaxContextTokens == 0 && message.Capabilities.Source == "" {
		message.Capabilities = session.Capabilities
	}
	// Keep the legacy implementation fallback for display. Only the result of
	// this turn can confirm its protocol, since a reconnect may change it.
	if info := session.AgentInfo; message.AgentInfo == nil && info != nil && (info.Name != "" || info.Title != "" || info.Version != "") {
		message.AgentInfo = &agentcontrols.ImplementationInfo{Name: info.Name, Title: info.Title, Version: info.Version}
	}
	if message.SegmentID == "" {
		switch {
		case message.TaskID != "":
			message.SegmentID = "task:" + message.TaskID
		case session.NativeSessionID != "":
			message.SegmentID = "external:" + session.NativeSessionID
		default:
			message.SegmentID = "session:" + session.ID
		}
	}
}

func shouldHydrateMessageTaskID(message *Message) bool {
	if strings.TrimSpace(message.SegmentID) == "" {
		return true
	}
	return strings.HasPrefix(strings.TrimSpace(message.SegmentID), "task:")
}

func defaultMessageExecutionMode(session Session) string {
	if session.AgentID != "" && session.AgentID != DefaultAgentID {
		return ExecutionModeExternalAgent
	}
	return ExecutionModeHecateTask
}
