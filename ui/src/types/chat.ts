import type { ModelCapabilitiesRecord } from "./model";
import type {
  ContextPacketItemRecord,
  ContextPacketRecord,
  ContextPacketRefsRecord,
  ContextPacketSourceRecord,
} from "./context";

export type ChatWorkspaceMode = "persistent" | "ephemeral" | "in_place";

export type ChatTeammateRecord = {
  id: string;
  name: string;
  workspace_origin_id?: string;
  workspace_source_run_id?: string;
  project_id?: string;
  role_id?: string;
  membership_revision?: string;
  agent_preset_id?: string;
  agent_preset_name?: string;
  execution_revision?: string;
};

export type ProjectChatRecipient = {
  sessionID: string;
  teammateID: string;
  expectedMembershipRevision: string;
  expectedExecutionRevision?: string;
};

export type TeammateWorkspaceSource = {
  sessionID: string;
  runID: string;
  originID: string;
  workspace: string;
};

export type NewTeammateChat = {
  teammateID: string;
  workspaceFrom?: TeammateWorkspaceSource;
  expectedMembershipRevision?: string;
  expectedExecutionRevision?: string;
  teammatePreset?: Pick<ChatAgentPresetSnapshotRecord, "id" | "provider_hint" | "model_hint">;
};

// AgentPresetSnapshotRecord is frozen with a Hecate Chat session at creation.
// It is not a live reference to an editable Project or External Agent profile.
export type ChatAgentPresetSnapshotRecord = {
  id: string;
  name: string;
  provider_hint?: string;
  model_hint?: string;
  instructions?: string;
  execution_profile?: string;
  tools_enabled: boolean;
  writes_allowed: boolean;
  network_allowed: boolean;
  // Optional only for sessions created before Chat browser posture was
  // snapshotted. Missing legacy values are not grants.
  browser_allowed?: boolean;
  browser_interactions_allowed?: boolean;
  browser_text_entry_allowed?: boolean;
  browser_allowed_origins?: string[];
  // Optional only for sessions created before Chat approval posture was
  // snapshotted. New sessions always return an explicit value.
  approval_policy?: "inherit" | "require" | "block" | "allow" | (string & {});
};

// PersistedContentBlock mirrors the Hecate-extension wire shape used to
// persist Anthropic-aware content (thinking, tool_use, image with
// cache_control). Replay paths emit it; SDK clients hitting the OpenAI
// proxy don't.
export type PersistedContentBlock = {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  cache_control?: unknown;
  thinking?: string;
  signature?: string;
  data?: string;
  image_url?: { url: string; detail?: string };
};

export type ChatSessionSummaryRecord = {
  teammate?: ChatTeammateRecord;
  workspace_skills?: import("./workspace-skill").WorkspaceSkillInfo[];
  id: string;
  title: string;
  project_id?: string;
  agent_id?: string;
  driver_kind?: string;
  native_session_id?: string;
  agent_info?: ChatAgentInfoRecord;
  task_id?: string;
  latest_run_id?: string;
  provider?: string;
  model?: string;
  capabilities?: ModelCapabilitiesRecord;
  agent_preset?: ChatAgentPresetSnapshotRecord;
  rtk_enabled?: boolean;
  workspace: string;
  workspace_mode?: ChatWorkspaceMode;
  workspace_branch?: string;
  status: string;
  mcp_servers?: ChatMCPServerRecord[];
  message_count: number;
  created_at?: string;
  updated_at?: string;
};

export type ChatMCPServerRecord = {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  approval_policy?: "auto" | "require_approval" | "block" | string;
};

export type ChatAttachmentRecord = {
  id: string;
  session_id: string;
  filename: string;
  media_type: "image/png" | "image/jpeg" | "image/webp" | string;
  size_bytes: number;
  sha256: string;
  created_at: string;
  content_url: string;
};

export type ChatMessageRecord = {
  id: string;
  teammate?: ChatTeammateRecord;
  // turn_id identifies the Chat turn shared by its user and assistant
  // messages. run_id is reserved for the backing Task Run on hecate_task
  // turns and is not a fallback Chat-turn identity.
  turn_id?: string;
  turn_kind?: "direct_model" | "hecate_task" | "external_agent" | string;
  execution_mode?: "external_agent" | "hecate_task" | string;
  // tools_enabled is the per-turn tools-on/off signal the gateway
  // recorded when this message was appended.
  tools_enabled?: boolean;
  segment_id?: string;
  task_id?: string;
  run_id?: string;
  request_id?: string;
  trace_id?: string;
  span_id?: string;
  role: "user" | "assistant";
  content: string;
  attachments?: ChatAttachmentRecord[];
  raw_output?: string;
  agent_id?: string;
  agent_name?: string;
  driver_kind?: string;
  native_session_id?: string;
  agent_info?: ChatAgentInfoRecord;
  status?: string;
  exit_code?: number;
  cost_mode?: string;
  provider?: string;
  model?: string;
  capabilities?: ModelCapabilitiesRecord;
  workspace?: string;
  diff_stat?: string;
  diff?: string;
  created_at?: string;
  started_at?: string;
  completed_at?: string;
  duration_ms?: number;
  error?: string;
  agent_failure_kind?:
    | "app_unapproved"
    | "app_changed"
    | "app_unavailable"
    | "auth_required"
    | "remote_credential_required"
    | "native_session_missing";
  activities?: ChatActivityRecord[];
  usage?: ChatUsageRecord;
  timing?: ChatTimingRecord;
  context_packet?: ChatContextPacketRecord;
};

export type ChatContextPacketRecord = ContextPacketRecord;
export type ChatContextRefsRecord = ContextPacketRefsRecord;
export type ChatContextSourceRecord = ContextPacketSourceRecord;
export type ChatContextItemRecord = ContextPacketItemRecord;

export type ChatSegmentRecord = {
  id: string;
  turn_kind?: "direct_model" | "hecate_task" | "external_agent" | string;
  execution_mode: "external_agent" | "hecate_task" | string;
  tools_enabled?: boolean;
  provider?: string;
  model?: string;
  task_id?: string;
  latest_run_id?: string;
  workspace?: string;
  status?: string;
  message_count: number;
  started_at?: string;
  updated_at?: string;
};

export type ChatUsageRecord = {
  context_size?: number;
  context_used?: number;
  reported_cost_amount?: string;
  reported_cost_currency?: string;
};

export type ChatContextSummaryRecord = {
  content?: string;
  message_count?: number;
  through_message_id?: string;
  strategy?: string;
  compacted_at?: string;
};

export type ChatTimingRecord = {
  total_ms?: number;
  queue_ms?: number;
  model_ms?: number;
  tool_ms?: number;
  approval_wait_ms?: number;
  overhead_ms?: number;
  model_call_count?: number;
  tool_count?: number;
  bottleneck?: string;
  bottleneck_ms?: number;
};

export type ChatActivityRecord = {
  live?: boolean;
  cancel_token?: string;
  id?: string;
  type: string;
  status?: string;
  kind?: string;
  title: string;
  detail?: string;
  created_at?: string;
  step_id?: string;
  artifact_id?: string;
  artifact_size_bytes?: number;
  artifact_preview?: string;
  approval_id?: string;
  action_summary?: string[];
  action_summary_incomplete?: boolean;
  needs_action?: boolean;
  mcp_app?: ChatMCPAppRecord;
  terminal?: boolean;
  children?: ChatActivityRecord[];
};

export type ChatMCPAppRecord = {
  resource_uri?: string;
  mime_type?: string;
  html?: string;
  html_truncated?: boolean;
  tool_name?: string;
  tool_input?: unknown;
  tool_result?: unknown;
  resource_meta?: unknown;
  tool_meta?: unknown;
  tool_input_schema?: unknown;
  error?: string;
};

export type ChatAgentInfoRecord = {
  name?: string;
  title?: string;
  version?: string;
  protocol_version?: number;
};

export type ChatConfigSelectOptionRecord = {
  value: string;
  name: string;
  description?: string;
  group?: string;
  group_name?: string;
};

export type ChatConfigOptionRecord = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  source?: "launch" | (string & {});
  type: "select" | "boolean" | (string & {});
  current_value?: string;
  current_bool?: boolean;
  options?: ChatConfigSelectOptionRecord[];
};

export type ChatAvailableCommandRecord = {
  name: string;
  description?: string;
  input_hint?: string;
};

export type ChatGoalRecord = {
  id: string;
  turn_id: string;
  objective: string;
  teammate: ChatTeammateRecord;
  status:
    | "running"
    | "awaiting_approval"
    | "blocked"
    | "review"
    | "accepted"
    | "paused"
    | "failed"
    | "cancelled"
    | "interrupted";
  steps: number;
  report?: string;
};

export type ChatGoalReviewRecord = {
  goal_id: string;
  turn_id: string;
  action: "accepted" | "changes_requested";
  created_at: string;
  message_id: string;
};

export type ChatSessionRecord = {
  goal?: ChatGoalRecord;
  goal_reviews?: ChatGoalReviewRecord[];
  teammate?: ChatTeammateRecord;
  workspace_skills?: import("./workspace-skill").WorkspaceSkillInfo[];
  id: string;
  title: string;
  project_id?: string;
  agent_id?: string;
  driver_kind?: string;
  native_session_id?: string;
  agent_info?: ChatAgentInfoRecord;
  task_id?: string;
  latest_run_id?: string;
  provider?: string;
  model?: string;
  capabilities?: ModelCapabilitiesRecord;
  agent_preset?: ChatAgentPresetSnapshotRecord;
  rtk_enabled?: boolean;
  workspace: string;
  workspace_mode?: ChatWorkspaceMode;
  workspace_branch?: string;
  status: string;
  turns_used?: number;
  max_turns_per_session?: number;
  session_started_at?: string;
  max_session_duration_ms?: number;
  idle_timeout_ms?: number;
  created_at?: string;
  updated_at?: string;
  config_options?: ChatConfigOptionRecord[];
  available_commands?: ChatAvailableCommandRecord[];
  mcp_servers?: ChatMCPServerRecord[];
  context_summary?: ChatContextSummaryRecord;
  segments?: ChatSegmentRecord[];
  messages?: ChatMessageRecord[];
};

export type ChatSessionsResponse = {
  object: string;
  data: ChatSessionSummaryRecord[];
  // An unlisted owner still exists. Keep its browser queue untouched.
  unlisted_session_ids?: string[];
};

export type ChatSessionResponse = {
  object: string;
  data: ChatSessionRecord;
  // Present only for POST-message requests carrying client_request_id.
  // The committed id is authoritative; replay tells the UI whether another
  // caller already owned dispatch for this exact request payload.
  message_request?: {
    replay: boolean;
    committed_message_id: string;
  };
};

export type ChatAttachmentResponse = {
  object: string;
  data: ChatAttachmentRecord;
};

export type ChatChangedFileRecord = {
  path: string;
  additions: number;
  deletions: number;
  status: string;
};

export type ChatChangedFilesResponse = {
  object: string;
  data: ChatChangedFileRecord[];
};

export type ChatWorkspaceReviewLayerKind = "staged" | "working_tree" | "untracked";

export type ChatWorkspaceReviewPreviewKind =
  | "text_diff"
  | "text"
  | "binary"
  | "too_large"
  | "symlink"
  | "special"
  | "nested_repository"
  | "conflict"
  | "unavailable"
  | (string & {});

export type ChatWorkspaceReviewPreviewRecord = {
  kind: ChatWorkspaceReviewPreviewKind;
  content?: string;
  reason?: string;
};

export type ChatWorkspaceReviewFileRecord = {
  id: string;
  layer: ChatWorkspaceReviewLayerKind | (string & {});
  path: string;
  additions: number;
  deletions: number;
  status: string;
  size_bytes?: number;
  preview: ChatWorkspaceReviewPreviewRecord;
};

export type ChatWorkspaceReviewLayerRecord = {
  kind: ChatWorkspaceReviewLayerKind | (string & {});
  complete: boolean;
  omitted_count?: number;
  files: ChatWorkspaceReviewFileRecord[];
};

export type ChatWorkspaceReviewIssueRecord = {
  kind: string;
  path: string;
};

export type ChatWorkspaceDiscardRecord = {
  available: boolean;
  revision?: string;
  reason?: string;
};

type ChatWorkspaceDiffBaseRecord = {
  workspace?: string;
  revision?: string;
  diff_stat?: string;
  diff?: string;
  has_changes: boolean;
  files: ChatChangedFileRecord[];
};

// Current gateways return a fixed, layered review. The legacy branch remains
// representable while older desktop/web frontends roll through an update.
export type ChatWorkspaceLayeredDiffRecord = ChatWorkspaceDiffBaseRecord & {
  review_complete: boolean;
  review_issues?: ChatWorkspaceReviewIssueRecord[];
  review_issues_omitted_count?: number;
  layers: ChatWorkspaceReviewLayerRecord[];
  discard: ChatWorkspaceDiscardRecord;
};

export type ChatWorkspaceLegacyDiffRecord = ChatWorkspaceDiffBaseRecord & {
  review_complete?: never;
  review_issues?: never;
  layers?: never;
  discard?: never;
};

export type ChatWorkspaceDiffRecord =
  | ChatWorkspaceLayeredDiffRecord
  | ChatWorkspaceLegacyDiffRecord;

export type ChatWorkspaceDiffResponse = {
  object: string;
  data: ChatWorkspaceDiffRecord;
  discard_result?: {
    outcome: "applied" | "outcome_unknown" | (string & {});
    refresh_required?: boolean;
    cleanup_failed?: boolean;
  };
};

export type ChatWorkspaceFileRecord = {
  path: string;
  name: string;
  kind: "file" | "directory" | "unavailable";
  status?: string;
  size_bytes?: number;
};

export type ChatWorkspaceFilesRecord = {
  workspace?: string;
  files: ChatWorkspaceFileRecord[];
  truncated?: boolean;
};

export type ChatWorkspaceFilesResponse = {
  object: string;
  data: ChatWorkspaceFilesRecord;
};

export type ChatChangedFileDiffRecord = ChatChangedFileRecord & {
  diff: string;
};

export type ChatChangedFileDiffResponse = {
  object: string;
  data: ChatChangedFileDiffRecord;
};

// ChatApprovalOption mirrors agentApprovalOptionItem on the wire.
// One per ACP option offered by the adapter.
export type ChatApprovalOption = {
  option_id: string;
  kind: string;
  name: string;
};

// ChatApprovalRecord is the full row returned by GET
// /hecate/v1/chat/sessions/{id}/approvals[/{approval_id}]. The
// renderAgentApproval function on the backend is the source of truth
// for field names and optionality.
export type ChatApprovalRecord = {
  id: string;
  session_id: string;
  adapter_id: string;
  workspace?: string;
  tool_kind: string;
  tool_name?: string;
  operation?: {
    description?: string;
    command?: string;
    cwd?: string;
    tool_title?: string;
    tool_call_id?: string;
    terminal_id?: string;
    child_session_id?: string;
  };
  status: string;
  acp_options: ChatApprovalOption[];
  scope_choices?: string[];
  selected_option?: string;
  scope?: string;
  decision?: string;
  path?: string;
  decision_note?: string;
  created_at: string;
  resolved_at?: string;
  expires_at: string;
};

// ChatApprovalsResponse is the list-endpoint wire shape.
export type ChatApprovalsResponse = {
  object: string;
  data: ChatApprovalRecord[];
};

// ChatApprovalResponse is the single-row wire shape.
export type ChatApprovalResponse = {
  object: string;
  data: ChatApprovalRecord;
};

// ChatGrantRecord is the wire shape for an "always allow / always
// deny" grant. Returned by GET /hecate/v1/chat/grants.
export type ChatGrantRecord = {
  id: string;
  scope: string;
  adapter_id: string;
  tool_kind: string;
  workspace?: string;
  session_id?: string;
  decision: string;
  granted_by?: string;
  granted_at: string;
  expires_at?: string;
};

export type ChatGrantsResponse = {
  object: string;
  data: ChatGrantRecord[];
};

// ChatApprovalRequestedEvent is the SSE payload published when a
// new approval is recorded. Minimal — the full row is reachable via
// GET /hecate/v1/chat/sessions/{id}/approvals/{approval_id}.
//
// Mirror of api.ChatApprovalRequestedEvent (Go).
export type ChatApprovalRequestedEvent = {
  approval_id: string;
  session_id: string;
  adapter_id: string;
  tool_kind: string;
  tool_name?: string;
  scope_choices?: string[];
  created_at: string;
  expires_at: string;
};

// ChatApprovalResolvedEvent is the SSE payload published on every
// terminal transition. The Path field discriminates how the approval
// resolved: operator | grant | default_mode | timeout | request_cancelled.
//
// Mirror of api.ChatApprovalResolvedEvent (Go).
export type ChatApprovalResolvedEvent = {
  approval_id: string;
  session_id: string;
  status: string;
  decision?: string;
  scope?: string;
  path: string;
  selected_option?: string;
  resolved_at?: string;
};

// ChatStreamEvent is the discriminated union surfaced by
// streamChatSession. Consumers switch on `type` and tolerate
// unknown values (forward-compat for new event kinds).
export type ChatStreamEvent =
  | { type: "session_update"; payload: ChatSessionResponse }
  | { type: "approval.requested"; payload: ChatApprovalRequestedEvent }
  | { type: "approval.resolved"; payload: ChatApprovalResolvedEvent };

// PendingAgentApproval is the banner-essentials projection of an
// approval row. Stored in `pendingApprovalsBySessionID` and consumed
// by the Chats banner / modal trigger. Field shape is identical to
// the SSE `approval.requested` event payload — both the catch-up
// refetch and the streamed event project down to this — but the alias
// keeps UI components decoupled from the SSE wire vocabulary.
export type PendingAgentApproval = ChatApprovalRequestedEvent;

export type WorkspaceDialogResponse = {
  object: string;
  data: {
    path: string;
    branch?: string;
  };
};

export type ToolCallFunction = {
  name: string;
  arguments: string;
};

export type ToolCall = {
  id: string;
  type: string;
  function: ToolCallFunction;
};

export type ChatResponse = {
  id: string;
  model: string;
  choices: Array<{
    index: number;
    finish_reason: string;
    message: {
      role: string;
      content: string | null;
      tool_calls?: ToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
};
