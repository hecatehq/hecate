import { notifyApprovalResolved } from "./approval-changes";
import type {
  HealthResponse,
  MCPCacheStatsResponse,
  RuntimeHeaders,
  RuntimeStatsResponse,
  SessionResponse,
} from "../types/runtime";
import type { ModelResponse, ModelToolCapabilityProbeResponse } from "../types/model";
import type { ContextPacketResponse } from "../types/context";
import type { PendingApprovalsResponse, TeammateInboxResponse } from "../types/approval-inbox";
import type { BrowserSettingsResponse } from "../types/browser";
import type { GitHubConnectionResponse, GitHubPullRequestResponse } from "../types/github";
import type {
  ConfiguredStateResponse,
  LocalProviderDiscoveryResponse,
  ProviderPresetResponse,
  ProviderStatusResponse,
} from "../types/provider";
import type {
  AgentAdapterAuthenticateResponse,
  AgentAdapterExecutableTrustResponse,
  AgentAdapterLogoutResponse,
  AgentAdapterProbeResponse,
  AgentAdapterResponse,
} from "../types/agent-adapter";
import type {
  AgentPresetResponse,
  AgentPresetsResponse,
  CreateAgentPresetPayload,
  UpdateAgentPresetPayload,
} from "../types/agent-preset";
import type {
  ChatApprovalRequestedEvent,
  ChatApprovalResolvedEvent,
  ChatApprovalResponse,
  ChatApprovalsResponse,
  ChatAttachmentResponse,
  ChatAttachmentRecord,
  ChatConfigOptionRecord,
  ChatChangedFileDiffResponse,
  ChatChangedFilesResponse,
  ChatGrantsResponse,
  ChatResponse,
  ChatSessionResponse,
  ChatSessionsResponse,
  ChatStreamEvent,
  ChatWorkspaceDiffResponse,
  ChatWorkspaceFilesResponse,
  WorkspaceDialogResponse,
} from "../types/chat";
import type {
  TaskApprovalsResponse,
  RunSteeringRecord,
  TaskArtifactResponse,
  TaskArtifactsResponse,
  TaskPatchResponse,
  TaskResponse,
  TaskRunEventsResponse,
  TaskRunResponse,
  TaskRunStreamEventResponse,
  TaskRunsResponse,
  TaskScheduleOccurrencesResponse,
  TaskScheduleResponse,
  TaskSchedulesResponse,
  TaskStepsResponse,
  TasksResponse,
} from "../types/task";
import type { TraceListResponse, TraceResponse } from "../types/trace";
import type { UsageEventsResponse, UsageSummaryResponse } from "../types/usage";
import type { RetentionRunResponse, RetentionRunsResponse } from "../types/retention";
import type {
  DictationOptionsResponse,
  DictationTranscriptionRecord,
  DictationTranscriptionResponse,
} from "../types/dictation";
import type {
  InstallLocalPluginPayload,
  PluginHealthResponse,
  PluginResponse,
  PluginsResponse,
  UpdatePluginPayload,
} from "../types/plugin";
import type {
  AcceptProjectHandoffWithFollowUpPayload,
  CreateProjectPayload,
  CreateProjectCollaborationArtifactPayload,
  CreateProjectWorktreeRootPayload,
  CreateProjectMemoryCandidatePayload,
  CreateProjectMemoryPayload,
  CreateProjectAssignmentPayload,
  CreateProjectHandoffPayload,
  CreateProjectWorkRolePayload,
  CreateProjectWorkItemPayload,
  ProjectAssistantApplyPayload,
  ProjectAssistantApplyResponse,
  ProjectAssistantChatDraftPayload,
  ProjectAssistantContextPayload,
  ProjectAssistantContextResponse,
  ProjectAssistantDraftPayload,
  ProjectAssistantProposalRecordResponse,
  ProjectAssistantProposalResponse,
  ProjectAssistantProposePayload,
  ProjectAssignmentLaunchReadinessResponse,
  ProjectAssignmentResponse,
  ProjectAssignmentsResponse,
  ProjectActivityResponse,
  ProjectCollaborationArtifactResponse,
  ProjectCollaborationArtifactsResponse,
  ProjectContextSourcePayload,
  ProjectDeleteResponse,
  ProjectHandoffResponse,
  ProjectHandoffFollowUpResponse,
  ProjectHandoffsResponse,
  ProjectHealthResponse,
  ProjectMemoryCandidateListResponse,
  ProjectMemoryCandidateResponse,
  ProjectMemoryListResponse,
  ProjectMemoryResponse,
  ProjectOperationsBriefResponse,
  ProjectResponse,
  ProjectRootPayload,
  ProjectSetupReadinessResponse,
  ProjectSkillResponse,
  ProjectSkillsResponse,
  ProjectWorkItemsResponse,
  ProjectWorkItemResponse,
  ProjectWorkItemReadinessResponse,
  ProjectWorkRoleResponse,
  ProjectWorkRolesResponse,
  ProjectsResponse,
  PromoteProjectMemoryCandidatePayload,
  RejectProjectMemoryCandidatePayload,
  UpdateProjectAssignmentPayload,
  UpdateProjectHandoffPayload,
  UpdateProjectMemoryPayload,
  UpdateProjectSkillPayload,
  UpdateProjectPayload,
  UpdateProjectWorkRolePayload,
  UpdateProjectWorkItemPayload,
} from "../types/project";
import type {
  AssignmentTeammateSelection,
  AppAccount,
  AppAccountChange,
  AppAccountsResponse,
  ChatTeammateSelection,
  CreateTeammateResponsibilityPayload,
  ProjectRosterMemberResponse,
  ParallelWorkPayload,
  ParallelWorkPreview,
  ParallelWorkResult,
  ProjectRosterResponse,
  RosterRemovalPayload,
  TeammateActivityResponse,
  TeammateApp,
  TeammateAppChange,
  TeammateAppsResponse,
  TeammateBenchmarkInput,
  TeammateBenchmarkPreview,
  TeammateBenchmarkResponse,
  TeammateMemoryChange,
  TeammateMemoryResponse,
  TeammateOutcomeTarget,
  TeammateOutcomesResponse,
  CreateTeammatePayload,
  TeammatePayload,
  TeammateRecallResponse,
  TeammateResponse,
  TeammateResponsibilitiesResponse,
  TeammatesResponse,
} from "../types/teammate";

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  cache?: RequestCache;
  redirect?: RequestRedirect;
};

type ErrorPayload = {
  error?: {
    type?: string;
    message?: string;
    user_message?: string;
    operator_action?: string;
    request_id?: string;
    trace_id?: string;
    status?: string;
    stage?: string;
    hint?: string;
    [key: string]: unknown;
  };
};

const HECATE_API = "/hecate/v1";
const HECATE_RUNTIME_TOKEN_HEADER = "X-Hecate-Runtime-Token";
const HECATE_RUNTIME_TOKEN_STORAGE_KEY = "hecate.runtimeToken";
const HECATE_INFERENCE_TOKEN_STORAGE_KEY = "hecate.inferenceToken";

// PersistedContentBlock mirrors internal/api.OpenAIPersistedContentBlock.
// Used on history-replay paths so Anthropic thinking / redacted_thinking /
// tool_use / cache_control survive the round-trip.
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

// Common shape for the persisted-block + tool_error extensions that
// every role can carry. Empty for plain string-content messages.
type ChatMessageExtensions = {
  content_blocks?: PersistedContentBlock[];
  tool_error?: boolean;
};

export type ChatMessage =
  | ({ role: "user" | "system"; content: string } & ChatMessageExtensions)
  | ({
      role: "assistant";
      content: string | null;
      tool_calls?: Array<{
        id: string;
        type: string;
        function: { name: string; arguments: string };
      }>;
    } & ChatMessageExtensions)
  | ({ role: "tool"; content: string; tool_call_id: string } & ChatMessageExtensions);

export type ChatCompletionPayload = {
  model: string;
  provider: string;
  session_id?: string;
  session_title?: string;
  user: string;
  messages: ChatMessage[];
};

// PolicyRuleUpsertPayload mirrors the gateway's
// SettingsPolicyRuleRecord wire shape exactly. Empty arrays /
// zero-valued thresholds match anything; the action field gates
// whether `rewrite_model_to` and `reason` are meaningful (rewrite vs
// deny). The handler accepts arrays / numbers / strings as-is — no
// normalization at the boundary, the operator is responsible for
// well-formed inputs.
export type PolicyRuleUpsertPayload = {
  id: string;
  action: "deny" | "rewrite_model";
  reason?: string;
  providers?: string[];
  provider_kinds?: string[];
  models?: string[];
  route_reasons?: string[];
  min_prompt_tokens?: number;
  min_estimated_cost_micros_usd?: number;
  rewrite_model_to?: string;
};

export type RetentionRunPayload = {
  subsystems: string[];
};

export type CreateChatSessionPayload = {
  teammate_id?: string;
  workspace_from?: { session_id: string; run_id: string };
  expected_membership_revision?: string;
  expected_execution_revision?: string;
  workspace_skills?: import("../types/workspace-skill").WorkspaceSkillSelection[];
  title?: string;
  project_id?: string;
  agent_id?: string;
  agent_preset_id?: string;
  provider?: string;
  model?: string;
  workspace?: string;
  workspace_mode?: "persistent" | "ephemeral" | "in_place";
  rtk_enabled?: boolean;
  config_options?: ChatConfigOptionRecord[];
  mcp_servers?: ChatMCPServerPayload[];
};

export type ChatMCPServerPayload = {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  approval_policy?: "auto" | "require_approval" | "block";
};

export function getWorkspaceSkills(workspace: string, signal?: AbortSignal) {
  return fetchJSON<{
    object: "workspace_skills";
    data: import("../types/workspace-skill").WorkspaceSkillInfo[];
  }>(`${HECATE_API}/workspace-skills`, {
    method: "POST",
    body: { workspace },
    signal,
  });
}

export type CreateChatMessagePayload = ChatTeammateSelection & {
  content: string;
  teammate_id?: string;
  expected_membership_revision?: string;
  expected_execution_revision?: string;
  // Browser-queued turns reuse their durable queue id so concurrent tabs and
  // ambiguous retries reach the server through one idempotency boundary.
  client_request_id?: string;
  attachment_ids?: string[];
  // External-agent turns send the literal mode. Hecate-owned turns use
  // hecate_task and carry direct-model vs tool-runtime intent through
  // tools_enabled.
  execution_mode?: "external_agent" | "hecate_task";
  // tools_enabled is the per-turn tools-on/off signal for Hecate-owned
  // turns. External-agent turns don't use it — agent_id pins the
  // dispatch and the agent owns its own tools.
  tools_enabled?: boolean;
  provider?: string;
  model?: string;
  system_prompt?: string;
  workspace?: string;
  mcp_servers?: ChatMCPServerPayload[];
};

export type CreateTaskPayload = {
  title?: string;
  prompt: string;
  project_id?: string;
  workflow_mode?: "qa";
  execution_kind?: string;
  shell_command?: string;
  git_command?: string;
  working_directory?: string;
  file_operation?: string;
  file_path?: string;
  file_content?: string;
  requested_model?: string;
  requested_provider?: string;
  // Hecate resolves and snapshots this policy when a standard native
  // agent-loop Task is created. Snapshot fields are response-only.
  agent_preset_id?: string;
  // workspace_mode controls how the run's sandbox root is provisioned:
  //   * "persistent" / "ephemeral" / unset — provision an isolated
  //     clone or copy of the source directory (default). Writes don't
  //     touch the source.
  //   * "in_place" — run directly inside the source path. Sandbox
  //     AllowedRoot becomes that path, so writes from shell_exec /
  //     file / agent_loop tools land in the operator's actual repo.
  //     Requires an absolute, existing working_directory or repo.
  workspace_mode?: string;
};

export type UpsertTaskSchedulePayload = {
  kind: "once" | "cron" | "task_failed" | "teammate_report";
  source_task_id?: string;
  timezone: string;
  enabled: boolean;
  run_at?: string;
  cron_expression?: string;
};

export type ResolveTaskApprovalPayload = {
  decision: "approve" | "reject";
  reviewed_action?: string[];
  note?: string;
};

export type AppendTaskRunEventPayload = {
  type: string;
  step_id?: string;
  status?: string;
  note?: string;
  data?: Record<string, unknown>;
};

export async function getHealth(): Promise<HealthResponse> {
  return fetchJSON<HealthResponse>("/healthz");
}

export async function getSession(): Promise<SessionResponse> {
  return fetchJSON<SessionResponse>(`${HECATE_API}/whoami`);
}

export async function getModels(options?: { refresh?: boolean }): Promise<ModelResponse> {
  return fetchJSON<ModelResponse>(options?.refresh ? "/v1/models?refresh=1" : "/v1/models");
}

// verifyModelToolSupport sends one explicit diagnostic request for a single
// configured provider/model route. The gateway supplies a fixed, harmless
// tool schema and never executes a returned tool call.
export async function verifyModelToolSupport(
  provider: string,
  model: string,
): Promise<ModelToolCapabilityProbeResponse> {
  return fetchJSON<ModelToolCapabilityProbeResponse>(
    `${HECATE_API}/model-capabilities/tool-probes`,
    { method: "POST", body: { provider, model } },
  );
}

export async function getProviders(): Promise<ProviderStatusResponse> {
  return fetchJSON<ProviderStatusResponse>(`${HECATE_API}/providers/status`);
}

export async function getRuntimeStats(): Promise<RuntimeStatsResponse> {
  return fetchJSON<RuntimeStatsResponse>(`${HECATE_API}/system/stats`);
}

export async function getMCPCacheStats(): Promise<MCPCacheStatsResponse> {
  return fetchJSON<MCPCacheStatsResponse>(`${HECATE_API}/system/mcp/cache`);
}

export async function getPlugins(): Promise<PluginsResponse> {
  return fetchJSON<PluginsResponse>(`${HECATE_API}/plugins`);
}

export async function getPlugin(pluginID: string): Promise<PluginResponse> {
  return fetchJSON<PluginResponse>(`${HECATE_API}/plugins/${encodeURIComponent(pluginID)}`);
}

export async function installLocalPlugin(
  payload: InstallLocalPluginPayload,
): Promise<PluginResponse> {
  return fetchJSON<PluginResponse>(`${HECATE_API}/plugins/install-local`, {
    method: "POST",
    body: payload,
  });
}

export async function updatePlugin(
  pluginID: string,
  payload: UpdatePluginPayload,
): Promise<PluginResponse> {
  return fetchJSON<PluginResponse>(`${HECATE_API}/plugins/${encodeURIComponent(pluginID)}`, {
    method: "PATCH",
    body: payload,
  });
}

export async function getPluginHealth(pluginID: string): Promise<PluginHealthResponse> {
  return fetchJSON<PluginHealthResponse>(
    `${HECATE_API}/plugins/${encodeURIComponent(pluginID)}/health`,
  );
}

export async function getProviderPresets(): Promise<ProviderPresetResponse> {
  return fetchJSON<ProviderPresetResponse>(`${HECATE_API}/providers/presets`);
}

export async function getDictationOptions(signal?: AbortSignal): Promise<DictationOptionsResponse> {
  return fetchJSON<DictationOptionsResponse>(`${HECATE_API}/dictation/options`, { signal });
}

export async function createDictationTranscription(
  provider: string,
  file: File,
  signal?: AbortSignal,
): Promise<DictationTranscriptionRecord> {
  const form = new FormData();
  form.append("provider", provider);
  form.append("file", file, file.name);
  const payload = await fetchJSON<DictationTranscriptionResponse>(
    `${HECATE_API}/dictation/transcriptions`,
    { method: "POST", body: form, signal },
  );
  return payload.data;
}

export async function discoverLocalProviders(): Promise<LocalProviderDiscoveryResponse> {
  return fetchJSON<LocalProviderDiscoveryResponse>(
    `${HECATE_API}/settings/providers/local-discovery`,
  );
}

export async function getAgentAdapters(): Promise<AgentAdapterResponse> {
  return fetchJSON<AgentAdapterResponse>(`${HECATE_API}/agent-adapters`);
}

// probeAgentAdapter re-runs discovery for one adapter and performs the
// end-to-end ACP health probe. The response includes both the fresh list row
// and the deeper handshake result so Settings can update in place.
export async function probeAgentAdapter(adapterID: string): Promise<AgentAdapterProbeResponse> {
  return fetchJSON<AgentAdapterProbeResponse>(
    `${HECATE_API}/agent-adapters/${encodeURIComponent(adapterID)}/probe`,
    { method: "POST" },
  );
}

export async function authenticateAgentAdapter(
  adapterID: string,
): Promise<AgentAdapterAuthenticateResponse> {
  return fetchJSON<AgentAdapterAuthenticateResponse>(
    `${HECATE_API}/agent-adapters/${encodeURIComponent(adapterID)}/authenticate`,
    { method: "POST" },
  );
}

export async function logoutAgentAdapter(adapterID: string): Promise<AgentAdapterLogoutResponse> {
  return fetchJSON<AgentAdapterLogoutResponse>(
    `${HECATE_API}/agent-adapters/${encodeURIComponent(adapterID)}/logout`,
    { method: "POST" },
  );
}

export async function approveAgentAdapterExecutable(
  adapterID: string,
  expectedIdentity: string,
): Promise<AgentAdapterExecutableTrustResponse> {
  return fetchJSON<AgentAdapterExecutableTrustResponse>(
    `${HECATE_API}/agent-adapters/${encodeURIComponent(adapterID)}/executable-trust`,
    { method: "PUT", body: { expected_identity: expectedIdentity } },
  );
}

export async function revokeAgentAdapterExecutable(adapterID: string): Promise<void> {
  await fetchJSON<void>(
    `${HECATE_API}/agent-adapters/${encodeURIComponent(adapterID)}/executable-trust`,
    { method: "DELETE" },
  );
}

export async function getTrace(requestID: string): Promise<TraceResponse> {
  return fetchJSON<TraceResponse>(
    `${HECATE_API}/traces?request_id=${encodeURIComponent(requestID)}`,
  );
}

export async function getRecentTraces(limit = 50): Promise<TraceListResponse> {
  return fetchJSON<TraceListResponse>(
    `${HECATE_API}/traces?limit=${encodeURIComponent(String(limit))}`,
  );
}

export async function getUsageSummary(query = ""): Promise<UsageSummaryResponse> {
  return fetchJSON<UsageSummaryResponse>(`${HECATE_API}/usage/summary${query}`);
}

export async function getProjects(): Promise<ProjectsResponse> {
  return fetchJSON<ProjectsResponse>(`${HECATE_API}/projects`);
}

export async function createProject(payload: CreateProjectPayload): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(`${HECATE_API}/projects`, {
    method: "POST",
    body: payload,
  });
}

export async function updateProject(
  id: string,
  patch: UpdateProjectPayload,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(`${HECATE_API}/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
  });
}

export async function createProjectRoot(
  projectID: string,
  payload: ProjectRootPayload,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roots`,
    { method: "POST", body: payload },
  );
}

export async function updateProjectRoot(
  projectID: string,
  rootID: string,
  payload: ProjectRootPayload,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roots/${encodeURIComponent(rootID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function deleteProjectRoot(
  projectID: string,
  rootID: string,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roots/${encodeURIComponent(rootID)}`,
    { method: "DELETE" },
  );
}

export async function createProjectContextSource(
  projectID: string,
  payload: ProjectContextSourcePayload,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/context-sources`,
    { method: "POST", body: payload },
  );
}

export async function updateProjectContextSource(
  projectID: string,
  sourceID: string,
  payload: ProjectContextSourcePayload,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/context-sources/${encodeURIComponent(sourceID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function deleteProjectContextSource(
  projectID: string,
  sourceID: string,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/context-sources/${encodeURIComponent(sourceID)}`,
    { method: "DELETE" },
  );
}

export async function discoverProjectRoots(id: string): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(id)}/roots/discover`,
    {
      method: "POST",
      body: {},
    },
  );
}

export async function createProjectWorktreeRoot(
  id: string,
  payload: CreateProjectWorktreeRootPayload,
): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(id)}/roots/worktrees`,
    {
      method: "POST",
      body: payload,
    },
  );
}

export async function deleteProject(id: string): Promise<ProjectDeleteResponse> {
  return fetchJSON<ProjectDeleteResponse>(`${HECATE_API}/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function proposeProjectAssistant(
  payload: ProjectAssistantProposePayload,
): Promise<ProjectAssistantProposalResponse> {
  return fetchJSON<ProjectAssistantProposalResponse>(`${HECATE_API}/project-assistant/propose`, {
    method: "POST",
    body: payload,
  });
}

export async function getProjectAssistantContext(
  payload: ProjectAssistantContextPayload,
): Promise<ProjectAssistantContextResponse> {
  return fetchJSON<ProjectAssistantContextResponse>(`${HECATE_API}/project-assistant/context`, {
    method: "POST",
    body: payload,
  });
}

export async function draftProjectAssistant(
  payload: ProjectAssistantDraftPayload,
): Promise<ProjectAssistantProposalResponse> {
  return fetchJSON<ProjectAssistantProposalResponse>(`${HECATE_API}/project-assistant/draft`, {
    method: "POST",
    body: payload,
  });
}

export async function draftChatProjectAssistant(
  sessionID: string,
  payload: ProjectAssistantChatDraftPayload,
): Promise<ProjectAssistantProposalResponse> {
  return fetchJSON<ProjectAssistantProposalResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/project-assistant/draft`,
    {
      method: "POST",
      body: payload,
    },
  );
}

export async function applyProjectAssistant(
  payload: ProjectAssistantApplyPayload,
): Promise<ProjectAssistantApplyResponse> {
  return fetchJSON<ProjectAssistantApplyResponse>(`${HECATE_API}/project-assistant/apply`, {
    method: "POST",
    body: payload,
  });
}

export async function getProjectAssistantProposal(
  proposalID: string,
): Promise<ProjectAssistantProposalRecordResponse> {
  return fetchJSON<ProjectAssistantProposalRecordResponse>(
    `${HECATE_API}/project-assistant/proposals/${encodeURIComponent(proposalID)}`,
  );
}

export async function getProjectMemory(
  projectID: string,
  includeDisabled = false,
): Promise<ProjectMemoryListResponse> {
  const query = includeDisabled ? "?include_disabled=true" : "";
  return fetchJSON<ProjectMemoryListResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory${query}`,
  );
}

export async function createProjectMemory(
  projectID: string,
  payload: CreateProjectMemoryPayload,
): Promise<ProjectMemoryResponse> {
  return fetchJSON<ProjectMemoryResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory`,
    { method: "POST", body: payload },
  );
}

export async function updateProjectMemory(
  projectID: string,
  memoryID: string,
  payload: UpdateProjectMemoryPayload,
): Promise<ProjectMemoryResponse> {
  return fetchJSON<ProjectMemoryResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory/${encodeURIComponent(memoryID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function deleteProjectMemory(projectID: string, memoryID: string): Promise<void> {
  return fetchJSON<void>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory/${encodeURIComponent(memoryID)}`,
    { method: "DELETE" },
  );
}

export async function getProjectMemoryCandidates(
  projectID: string,
  includeResolved = false,
): Promise<ProjectMemoryCandidateListResponse> {
  const query = includeResolved ? "?include_resolved=true" : "";
  return fetchJSON<ProjectMemoryCandidateListResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory/candidates${query}`,
  );
}

export async function createProjectMemoryCandidate(
  projectID: string,
  payload: CreateProjectMemoryCandidatePayload,
): Promise<ProjectMemoryCandidateResponse> {
  return fetchJSON<ProjectMemoryCandidateResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory/candidates`,
    { method: "POST", body: payload },
  );
}

export async function promoteProjectMemoryCandidate(
  projectID: string,
  candidateID: string,
  payload: PromoteProjectMemoryCandidatePayload,
): Promise<ProjectMemoryCandidateResponse> {
  return fetchJSON<ProjectMemoryCandidateResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory/candidates/${encodeURIComponent(candidateID)}/promote`,
    { method: "POST", body: payload },
  );
}

export async function rejectProjectMemoryCandidate(
  projectID: string,
  candidateID: string,
  payload: RejectProjectMemoryCandidatePayload = {},
): Promise<ProjectMemoryCandidateResponse> {
  return fetchJSON<ProjectMemoryCandidateResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/memory/candidates/${encodeURIComponent(candidateID)}/reject`,
    { method: "POST", body: payload },
  );
}

export async function getProjectActivity(projectID: string): Promise<ProjectActivityResponse> {
  return fetchJSON<ProjectActivityResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/activity`,
  );
}

export async function getProjectHealth(projectID: string): Promise<ProjectHealthResponse> {
  return fetchJSON<ProjectHealthResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/health`,
  );
}

export async function getProjectOperationsBrief(
  projectID: string,
): Promise<ProjectOperationsBriefResponse> {
  return fetchJSON<ProjectOperationsBriefResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/operations/brief`,
  );
}

export async function getProjectSetupReadiness(
  projectID: string,
): Promise<ProjectSetupReadinessResponse> {
  return fetchJSON<ProjectSetupReadinessResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/setup-readiness`,
  );
}

export function getTeammates(signal?: AbortSignal): Promise<TeammatesResponse> {
  return fetchJSON(`${HECATE_API}/teammates`, { signal });
}

export function getAppAccounts(id: string, signal: AbortSignal): Promise<AppAccountsResponse> {
  return fetchJSON(`${HECATE_API}/settings/app-accounts/${encodeURIComponent(id)}`, {
    signal,
    cache: "no-store",
    redirect: "error",
  });
}

export function updateAppAccount(
  id: string,
  app: AppAccount["id"],
  body: AppAccountChange,
): Promise<AppAccountsResponse> {
  return fetchJSON(`${HECATE_API}/settings/app-accounts/${encodeURIComponent(id)}/${app}`, {
    method: "PUT",
    body,
    cache: "no-store",
    redirect: "error",
  });
}

export function getTeammateApps(id: string, signal: AbortSignal): Promise<TeammateAppsResponse> {
  return fetchJSON(`${HECATE_API}/teammates/${encodeURIComponent(id)}/apps`, {
    signal,
    cache: "no-store",
    redirect: "error",
  });
}

export function updateTeammateApp(
  id: string,
  app: TeammateApp["id"],
  body: TeammateAppChange,
): Promise<TeammateAppsResponse> {
  return fetchJSON(`${HECATE_API}/teammates/${encodeURIComponent(id)}/apps/${app}`, {
    method: "PUT",
    body,
    cache: "no-store",
    redirect: "error",
  });
}

export function getTeammateActivity(
  projectID: string,
  signal: AbortSignal,
): Promise<TeammateActivityResponse> {
  const query = new URLSearchParams({ scope: projectID ? "project" : "personal" });
  if (projectID) query.set("project_id", projectID);
  return fetchJSON(`${HECATE_API}/teammate-activity?${query}`, { signal, cache: "no-store" });
}

function teammateURL(
  target: TeammateOutcomeTarget,
  path:
    | "outcomes"
    | "memory"
    | "memory/preview"
    | "memory/confirm"
    | "memory/recall"
    | "benchmark/preview"
    | "benchmark/run",
) {
  const query = new URLSearchParams({ scope: target.scope });
  if (target.scope === "project") {
    query.set("project_id", target.project_id);
    query.set("expected_membership_revision", target.membership_revision);
  }
  return `${HECATE_API}/teammates/${encodeURIComponent(target.teammate_id)}/${path}?${query}`;
}

export function getTeammateOutcomes(
  target: TeammateOutcomeTarget,
  signal?: AbortSignal,
): Promise<TeammateOutcomesResponse> {
  return fetchJSON(teammateURL(target, "outcomes"), { signal });
}

export function getTeammateMemory(
  target: TeammateOutcomeTarget,
  signal?: AbortSignal,
): Promise<TeammateMemoryResponse> {
  return fetchJSON(teammateURL(target, "memory"), { signal, cache: "no-store" });
}

export function previewTeammateRecall(
  target: TeammateOutcomeTarget,
  route: { provider: string; model: string },
  signal: AbortSignal,
): Promise<TeammateRecallResponse> {
  return fetchJSON(teammateURL(target, "memory/recall"), {
    method: "POST",
    body: route,
    signal,
    cache: "no-store",
  });
}

export function previewTeammateBenchmark(
  target: TeammateOutcomeTarget,
  body: TeammateBenchmarkInput,
  signal: AbortSignal,
): Promise<TeammateBenchmarkPreview> {
  return fetchJSON(teammateURL(target, "benchmark/preview"), {
    method: "POST",
    body,
    signal,
    cache: "no-store",
    redirect: "error",
  });
}

export function runTeammateBenchmark(
  target: TeammateOutcomeTarget,
  body: TeammateBenchmarkInput & { review_token: string },
  signal: AbortSignal,
): Promise<TeammateBenchmarkResponse> {
  return fetchJSON(teammateURL(target, "benchmark/run"), {
    method: "POST",
    body,
    signal,
    cache: "no-store",
    redirect: "error",
  });
}

export function previewTeammateMemory(
  target: TeammateOutcomeTarget,
  body: TeammateMemoryChange,
  signal?: AbortSignal,
): Promise<TeammateMemoryResponse> {
  return fetchJSON(teammateURL(target, "memory/preview"), {
    method: "POST",
    body,
    signal,
    cache: "no-store",
  });
}

export function confirmTeammateMemory(
  target: TeammateOutcomeTarget,
  body: TeammateMemoryChange & { preview_digest: string },
  signal?: AbortSignal,
): Promise<TeammateMemoryResponse> {
  return fetchJSON(teammateURL(target, "memory/confirm"), {
    method: "POST",
    body,
    signal,
    cache: "no-store",
  });
}

export function createTeammate(payload: CreateTeammatePayload): Promise<TeammateResponse> {
  return fetchJSON(`${HECATE_API}/teammates`, { method: "POST", body: payload });
}

export function updateTeammate(id: string, payload: TeammatePayload): Promise<TeammateResponse> {
  return fetchJSON(`${HECATE_API}/teammates/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: payload,
  });
}

export function deleteTeammate(id: string): Promise<void> {
  return fetchJSON(`${HECATE_API}/teammates/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function projectRosterURL(projectID: string) {
  return `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roster`;
}

function teammateResponsibilitiesURL(projectID: string, teammateID: string) {
  return `${projectRosterURL(projectID)}/${encodeURIComponent(teammateID)}/responsibilities`;
}

export function getTeammateResponsibilities(
  projectID: string,
  teammateID: string,
  revision: string,
  signal?: AbortSignal,
): Promise<TeammateResponsibilitiesResponse> {
  const query = new URLSearchParams({ expected_membership_revision: revision });
  return fetchJSON(`${teammateResponsibilitiesURL(projectID, teammateID)}?${query}`, { signal });
}

export function createTeammateResponsibility(
  projectID: string,
  teammateID: string,
  body: CreateTeammateResponsibilityPayload,
): Promise<TaskResponse> {
  return fetchJSON(teammateResponsibilitiesURL(projectID, teammateID), { method: "POST", body });
}

export function getProjectRoster(
  projectID: string,
  signal?: AbortSignal,
): Promise<ProjectRosterResponse> {
  return fetchJSON(projectRosterURL(projectID), { signal });
}

export function reviewParallelWork(projectID: string, body: ParallelWorkPayload) {
  return fetchJSON<{ object: "parallel_work_preview"; data: ParallelWorkPreview }>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/parallel-work/preflight`,
    { method: "POST", body },
  );
}

export function startParallelWork(
  projectID: string,
  body: ParallelWorkPayload & { review_digest: string },
) {
  return fetchJSON<{ object: "parallel_work"; data: ParallelWorkResult }>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/parallel-work`,
    { method: "POST", body },
  );
}

export function getParallelPatch(taskID: string, runID: string, signal: AbortSignal) {
  return fetchJSON<{ object: "parallel_patch"; data: { base_commit: string; diff: string } }>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/parallel-patch`,
    { signal },
  );
}

export function putProjectRosterMember(
  projectID: string,
  teammateID: string,
  roleID: string,
): Promise<ProjectRosterMemberResponse> {
  return fetchJSON(`${projectRosterURL(projectID)}/${encodeURIComponent(teammateID)}`, {
    method: "PUT",
    body: { role_id: roleID },
  });
}

export function deleteProjectRosterMember(
  projectID: string,
  teammateID: string,
  body: RosterRemovalPayload,
): Promise<void> {
  return fetchJSON(`${projectRosterURL(projectID)}/${encodeURIComponent(teammateID)}`, {
    method: "DELETE",
    body,
  });
}

export async function getProjectWorkRoles(projectID: string): Promise<ProjectWorkRolesResponse> {
  return fetchJSON<ProjectWorkRolesResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roles`,
  );
}

export async function getProjectSkills(projectID: string): Promise<ProjectSkillsResponse> {
  return fetchJSON<ProjectSkillsResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/skills`,
  );
}

export async function discoverProjectSkills(projectID: string): Promise<ProjectSkillsResponse> {
  return fetchJSON<ProjectSkillsResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/skills/discover`,
    { method: "POST" },
  );
}

export async function updateProjectSkill(
  projectID: string,
  skillID: string,
  payload: UpdateProjectSkillPayload,
): Promise<ProjectSkillResponse> {
  return fetchJSON<ProjectSkillResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/skills/${encodeURIComponent(skillID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function createProjectWorkRole(
  projectID: string,
  payload: CreateProjectWorkRolePayload,
): Promise<ProjectWorkRoleResponse> {
  return fetchJSON<ProjectWorkRoleResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roles`,
    { method: "POST", body: payload },
  );
}

export async function updateProjectWorkRole(
  projectID: string,
  roleID: string,
  payload: UpdateProjectWorkRolePayload,
): Promise<ProjectWorkRoleResponse> {
  return fetchJSON<ProjectWorkRoleResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roles/${encodeURIComponent(roleID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function deleteProjectWorkRole(projectID: string, roleID: string): Promise<void> {
  return fetchJSON<void>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/roles/${encodeURIComponent(roleID)}`,
    { method: "DELETE" },
  );
}

export async function getProjectWorkItems(projectID: string): Promise<ProjectWorkItemsResponse> {
  return fetchJSON<ProjectWorkItemsResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items`,
  );
}

export async function createProjectWorkItem(
  projectID: string,
  payload: CreateProjectWorkItemPayload,
): Promise<ProjectWorkItemResponse> {
  return fetchJSON<ProjectWorkItemResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items`,
    { method: "POST", body: payload },
  );
}

export async function getProjectWorkItem(
  projectID: string,
  workItemID: string,
): Promise<ProjectWorkItemResponse> {
  return fetchJSON<ProjectWorkItemResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}`,
  );
}

export async function getProjectWorkItemReadiness(
  projectID: string,
  workItemID: string,
): Promise<ProjectWorkItemReadinessResponse> {
  return fetchJSON<ProjectWorkItemReadinessResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/readiness`,
  );
}

export async function updateProjectWorkItem(
  projectID: string,
  workItemID: string,
  payload: UpdateProjectWorkItemPayload,
): Promise<ProjectWorkItemResponse> {
  return fetchJSON<ProjectWorkItemResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function deleteProjectWorkItem(projectID: string, workItemID: string): Promise<void> {
  return fetchJSON<void>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}`,
    { method: "DELETE" },
  );
}

export async function getProjectAssignments(
  projectID: string,
  workItemID: string,
): Promise<ProjectAssignmentsResponse> {
  return fetchJSON<ProjectAssignmentsResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments`,
  );
}

export async function createProjectAssignment(
  projectID: string,
  workItemID: string,
  payload: CreateProjectAssignmentPayload,
): Promise<ProjectAssignmentResponse> {
  return fetchJSON<ProjectAssignmentResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments`,
    { method: "POST", body: payload },
  );
}

export async function updateProjectAssignment(
  projectID: string,
  workItemID: string,
  assignmentID: string,
  payload: UpdateProjectAssignmentPayload,
): Promise<ProjectAssignmentResponse> {
  return fetchJSON<ProjectAssignmentResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}`,
    { method: "PATCH", body: payload },
  );
}

export async function replaceProjectAssignment(
  projectID: string,
  workItemID: string,
  assignmentID: string,
  payload: { reason: string; expected_updated_at: string },
): Promise<ProjectAssignmentResponse> {
  return fetchJSON<ProjectAssignmentResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}/replace`,
    { method: "POST", body: payload },
  );
}

export async function deleteProjectAssignment(
  projectID: string,
  workItemID: string,
  assignmentID: string,
): Promise<void> {
  return fetchJSON<void>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}`,
    { method: "DELETE" },
  );
}

export async function startProjectAssignment(
  projectID: string,
  workItemID: string,
  assignmentID: string,
  driverKind = "hecate_task",
  teammate?: AssignmentTeammateSelection,
): Promise<ProjectAssignmentResponse> {
  return fetchJSON<ProjectAssignmentResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}/start`,
    {
      method: "POST",
      body: {
        driver_kind: driverKind,
        teammate_id: teammate?.teammate_id,
        expected_membership_revision: teammate?.membership_revision,
        teammate_recall_token:
          driverKind === "hecate_task" ? teammate?.teammate_recall_token : undefined,
      },
    },
  );
}

export async function getProjectAssignmentContext(
  projectID: string,
  workItemID: string,
  assignmentID: string,
): Promise<ContextPacketResponse> {
  return fetchJSON<ContextPacketResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}/context`,
  );
}

export async function getProjectAssignmentPreflight(
  projectID: string,
  workItemID: string,
  assignmentID: string,
): Promise<ContextPacketResponse> {
  return fetchJSON<ContextPacketResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}/preflight`,
  );
}

export async function getProjectAssignmentLaunchReadiness(
  projectID: string,
  workItemID: string,
  assignmentID: string,
): Promise<ProjectAssignmentLaunchReadinessResponse> {
  return fetchJSON<ProjectAssignmentLaunchReadinessResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/assignments/${encodeURIComponent(assignmentID)}/launch-readiness`,
  );
}

export async function discoverProjectContextSources(projectID: string): Promise<ProjectResponse> {
  return fetchJSON<ProjectResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/context-sources/discover`,
    { method: "POST", body: {} },
  );
}

export async function getAgentPresets(signal?: AbortSignal): Promise<AgentPresetsResponse> {
  return fetchJSON<AgentPresetsResponse>(`${HECATE_API}/agent-presets`, { signal });
}

export async function createAgentPreset(
  payload: CreateAgentPresetPayload,
): Promise<AgentPresetResponse> {
  return fetchJSON<AgentPresetResponse>(`${HECATE_API}/agent-presets`, {
    method: "POST",
    body: payload,
  });
}

export async function updateAgentPreset(
  id: string,
  payload: UpdateAgentPresetPayload,
): Promise<AgentPresetResponse> {
  return fetchJSON<AgentPresetResponse>(`${HECATE_API}/agent-presets/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: payload,
  });
}

export async function deleteAgentPreset(id: string): Promise<void> {
  return fetchJSON<void>(`${HECATE_API}/agent-presets/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function getProjectCollaborationArtifacts(
  projectID: string,
  workItemID: string,
): Promise<ProjectCollaborationArtifactsResponse> {
  return fetchJSON<ProjectCollaborationArtifactsResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/artifacts`,
  );
}

export async function createProjectCollaborationArtifact(
  projectID: string,
  workItemID: string,
  payload: CreateProjectCollaborationArtifactPayload,
): Promise<ProjectCollaborationArtifactResponse> {
  return fetchJSON<ProjectCollaborationArtifactResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/artifacts`,
    { method: "POST", body: payload },
  );
}

export async function getProjectHandoffs(
  projectID: string,
  workItemID: string,
): Promise<ProjectHandoffsResponse> {
  return fetchJSON<ProjectHandoffsResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/handoffs`,
  );
}

export async function createProjectHandoff(
  projectID: string,
  workItemID: string,
  payload: CreateProjectHandoffPayload,
): Promise<ProjectHandoffResponse> {
  return fetchJSON<ProjectHandoffResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/handoffs`,
    { method: "POST", body: payload },
  );
}

export async function updateProjectHandoff(
  projectID: string,
  workItemID: string,
  handoffID: string,
  payload: UpdateProjectHandoffPayload,
  expectedUpdatedAt: string,
): Promise<ProjectHandoffResponse> {
  return fetchJSON<ProjectHandoffResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/handoffs/${encodeURIComponent(handoffID)}`,
    { method: "PATCH", body: { ...payload, expected_updated_at: expectedUpdatedAt } },
  );
}

export async function updateProjectHandoffStatus(
  projectID: string,
  workItemID: string,
  handoffID: string,
  status: string,
  expectedUpdatedAt: string,
): Promise<ProjectHandoffResponse> {
  return fetchJSON<ProjectHandoffResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/handoffs/${encodeURIComponent(handoffID)}/status`,
    { method: "POST", body: { status, expected_updated_at: expectedUpdatedAt } },
  );
}

export async function acceptProjectHandoffWithFollowUp(
  projectID: string,
  workItemID: string,
  handoffID: string,
  payload: AcceptProjectHandoffWithFollowUpPayload,
): Promise<ProjectHandoffFollowUpResponse> {
  return fetchJSON<ProjectHandoffFollowUpResponse>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/handoffs/${encodeURIComponent(handoffID)}/accept-with-follow-up`,
    { method: "POST", body: payload },
  );
}

export async function deleteProjectHandoff(
  projectID: string,
  workItemID: string,
  handoffID: string,
  expectedUpdatedAt: string,
): Promise<void> {
  return fetchJSON<void>(
    `${HECATE_API}/projects/${encodeURIComponent(projectID)}/work-items/${encodeURIComponent(workItemID)}/handoffs/${encodeURIComponent(handoffID)}`,
    { method: "DELETE", body: { expected_updated_at: expectedUpdatedAt } },
  );
}

export async function getChatSessions(): Promise<ChatSessionsResponse> {
  return fetchJSON<ChatSessionsResponse>(`${HECATE_API}/chat/sessions`);
}

export async function createChatSession(
  payload: CreateChatSessionPayload,
  signal?: AbortSignal,
): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(`${HECATE_API}/chat/sessions`, {
    method: "POST",
    body: payload,
    signal,
  });
}

export async function getChatSession(
  id: string,
  signal?: AbortSignal,
): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(`${HECATE_API}/chat/sessions/${encodeURIComponent(id)}`, {
    signal,
  });
}

export async function updateChatSession(id: string, title: string): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(`${HECATE_API}/chat/sessions/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { title },
  });
}

export async function deleteChatSession(id: string): Promise<void> {
  await fetchJSON<unknown>(`${HECATE_API}/chat/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function cancelChatActivity(
  sessionID: string,
  messageID: string,
  activityID: string,
  token: string,
): Promise<void> {
  const reply = await fetchJSON<{ accepted: boolean }>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/activities/cancel`,
    {
      method: "POST",
      body: { message_id: messageID, activity_id: activityID, cancel_token: token },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (reply?.accepted !== true) throw new Error("Activity stop was not acknowledged");
}

export async function cancelChatSession(id: string): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/cancel`,
    { method: "POST", body: {} },
  );
}

export async function acceptChatGoal(
  id: string,
  goalID: string,
  turnID: string,
): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/goal/accept`,
    { method: "POST", body: { goal_id: goalID, expected_turn_id: turnID } },
  );
}

export async function compactChatSession(id: string): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/compact`,
    { method: "POST", body: {} },
  );
}

export async function createChatMessage(
  id: string,
  payload: string | CreateChatMessagePayload,
): Promise<ChatSessionResponse> {
  const body = typeof payload === "string" ? { content: payload } : payload;
  return fetchJSON<ChatSessionResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/messages`,
    { method: "POST", body },
  );
}

export async function uploadChatAttachment(
  sessionID: string,
  file: File,
  signal?: AbortSignal,
): Promise<ChatAttachmentRecord> {
  const form = new FormData();
  form.append("file", file, file.name);
  const payload = await fetchJSON<ChatAttachmentResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/attachments`,
    { method: "POST", body: form, signal },
  );
  return payload.data;
}

export async function deleteChatAttachment(sessionID: string, attachmentID: string): Promise<void> {
  await fetchJSON<void>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/attachments/${encodeURIComponent(attachmentID)}`,
    { method: "DELETE" },
  );
}

export async function getChatAttachmentContentBlob(
  sessionID: string,
  attachmentID: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const url = `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/attachments/${encodeURIComponent(attachmentID)}/content`;
  const response = await fetchWithNetworkError(url, { ...buildRequestOptions({}, url), signal });
  if (!response.ok) {
    throw await apiError(response, "failed to load chat attachment");
  }
  return response.blob();
}

export async function getChatMessageContext(
  sessionID: string,
  messageID: string,
): Promise<ContextPacketResponse> {
  return fetchJSON<ContextPacketResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/messages/${encodeURIComponent(messageID)}/context`,
  );
}

export async function setChatConfigOption(
  id: string,
  configID: string,
  value: string | boolean,
): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/config-options/${encodeURIComponent(configID)}`,
    { method: "POST", body: { value } },
  );
}

export async function setChatSettings(
  id: string,
  settings: {
    rtk_enabled?: boolean;
    workspace_mode?: "persistent" | "ephemeral" | "in_place";
  },
): Promise<ChatSessionResponse> {
  return fetchJSON<ChatSessionResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/settings`,
    { method: "PATCH", body: settings },
  );
}

export async function listChatMessageFiles(
  sessionID: string,
  messageID: string,
): Promise<ChatChangedFilesResponse> {
  return fetchJSON<ChatChangedFilesResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/messages/${encodeURIComponent(messageID)}/files`,
  );
}

export async function getChatWorkspaceDiff(sessionID: string): Promise<ChatWorkspaceDiffResponse> {
  return fetchJSON<ChatWorkspaceDiffResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/workspace-diff`,
  );
}

export async function getChatWorkspaceFiles(
  sessionID: string,
): Promise<ChatWorkspaceFilesResponse> {
  return fetchJSON<ChatWorkspaceFilesResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/workspace-files`,
  );
}

export async function getChatWorkspaceFileDiff(
  sessionID: string,
  path: string,
): Promise<ChatChangedFileDiffResponse> {
  return fetchJSON<ChatChangedFileDiffResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/workspace-diff/files/${encodeURIComponent(path)}`,
  );
}

export async function revertChatWorkspaceFiles(
  sessionID: string,
  paths: string[],
  expectedRevision: string,
): Promise<ChatWorkspaceDiffResponse> {
  return fetchJSON<ChatWorkspaceDiffResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/workspace-diff/revert`,
    { method: "POST", body: { paths, expected_revision: expectedRevision } },
  );
}

export async function getChatMessageFileDiff(
  sessionID: string,
  messageID: string,
  path: string,
): Promise<ChatChangedFileDiffResponse> {
  return fetchJSON<ChatChangedFileDiffResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/messages/${encodeURIComponent(messageID)}/files/${encodeURIComponent(path)}`,
  );
}

// streamChatSession reads the per-session SSE feed and dispatches
// each event to the consumer as a typed ChatStreamEvent. The Type
// discriminator on the wire (`session_update`, `approval.requested`,
// `approval.resolved`) maps directly onto the union members. Unknown
// event names are silently ignored — frontends are forward-compatible
// with new event kinds added on the backend.
export async function streamChatSession(
  id: string,
  onEvent: (event: ChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const url = `${HECATE_API}/chat/sessions/${encodeURIComponent(id)}/stream`;
  const response = await fetchWithNetworkError(url, { ...buildRequestOptions({}, url), signal });
  if (!response.ok) {
    throw await apiError(response, "request failed");
  }
  if (!response.body) {
    throw new Error("stream response body is unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let currentData = "";

  const flushEvent = () => {
    if (!currentData.trim()) {
      currentEvent = "message";
      currentData = "";
      return;
    }
    const raw = currentData;
    currentData = "";
    const eventName = currentEvent;
    currentEvent = "message";

    // Default event name is "message" (no `event:` line). The backend
    // always sends an explicit `event: …` line for every typed event,
    // so unnamed events are treated as legacy session updates.
    const dispatched = dispatchChatStreamEvent(eventName, raw);
    if (dispatched) {
      onEvent(dispatched);
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      flushEvent();
      return;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.replace(/\r$/, "");
      if (trimmed === "") {
        flushEvent();
        continue;
      }
      if (trimmed.startsWith(":")) {
        continue;
      }
      if (trimmed.startsWith("event: ")) {
        currentEvent = trimmed.slice(7).trim() || "message";
        continue;
      }
      if (trimmed.startsWith("data: ")) {
        currentData += trimmed.slice(6);
      }
    }
  }
}

// dispatchChatStreamEvent maps a wire SSE event name + JSON
// payload onto the typed ChatStreamEvent union. Returns null for
// unknown event types so the consumer doesn't see noise. Exported for
// unit tests.
export function dispatchChatStreamEvent(
  eventName: string,
  rawData: string,
): ChatStreamEvent | null {
  switch (eventName) {
    case "session_update":
    case "snapshot":
    case "done":
    case "message":
      return { type: "session_update", payload: JSON.parse(rawData) as ChatSessionResponse };
    case "approval.requested":
      return {
        type: "approval.requested",
        payload: JSON.parse(rawData) as ChatApprovalRequestedEvent,
      };
    case "approval.resolved":
      return {
        type: "approval.resolved",
        payload: JSON.parse(rawData) as ChatApprovalResolvedEvent,
      };
    default:
      return null;
  }
}

// ─── Agent-chat approvals ──────────────────────────────────────────────────────

// listChatApprovals fetches approvals for a session. Pass
// status="pending" to scope to the operator's review queue.
export async function listChatApprovals(
  sessionID: string,
  status?: string,
): Promise<ChatApprovalsResponse> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : "";
  return fetchJSON<ChatApprovalsResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/approvals${qs}`,
  );
}

export async function getChatApproval(
  sessionID: string,
  approvalID: string,
): Promise<ChatApprovalResponse> {
  return fetchJSON<ChatApprovalResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/approvals/${encodeURIComponent(approvalID)}`,
  );
}

export type ResolveChatApprovalPayload = {
  decision: "approve" | "deny";
  scope: string;
  selected_option?: string;
  note?: string;
};

export async function resolveChatApproval(
  sessionID: string,
  approvalID: string,
  payload: ResolveChatApprovalPayload,
): Promise<ChatApprovalResponse> {
  const result = await fetchJSON<ChatApprovalResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/approvals/${encodeURIComponent(approvalID)}/resolve`,
    { method: "POST", body: payload },
  );
  notifyApprovalResolved();
  return result;
}

export async function cancelChatApproval(
  sessionID: string,
  approvalID: string,
): Promise<ChatApprovalResponse> {
  const result = await fetchJSON<ChatApprovalResponse>(
    `${HECATE_API}/chat/sessions/${encodeURIComponent(sessionID)}/approvals/${encodeURIComponent(approvalID)}/cancel`,
    { method: "POST", body: {} },
  );
  notifyApprovalResolved();
  return result;
}

export type ChatGrantFilter = {
  adapter_id?: string;
  scope?: string;
  tool_kind?: string;
};

export async function listChatGrants(filter: ChatGrantFilter = {}): Promise<ChatGrantsResponse> {
  const params = new URLSearchParams();
  if (filter.adapter_id) params.set("adapter_id", filter.adapter_id);
  if (filter.scope) params.set("scope", filter.scope);
  if (filter.tool_kind) params.set("tool_kind", filter.tool_kind);
  const qs = params.toString();
  return fetchJSON<ChatGrantsResponse>(`${HECATE_API}/chat/grants${qs ? `?${qs}` : ""}`);
}

export async function deleteChatGrant(grantID: string): Promise<void> {
  await fetchJSON<unknown>(`${HECATE_API}/chat/grants/${encodeURIComponent(grantID)}`, {
    method: "DELETE",
  });
}

export async function chooseWorkspaceDirectory(): Promise<WorkspaceDialogResponse> {
  return fetchJSON<WorkspaceDialogResponse>(`${HECATE_API}/workspace-dialog`, {
    method: "POST",
    body: {},
  });
}

export async function openWorkspaceTargetViaAPI(path: string, target: string): Promise<unknown> {
  return fetchJSON(`${HECATE_API}/workspace-open`, {
    method: "POST",
    body: { path, target },
  });
}

export async function getUsageEvents(limit = 20): Promise<UsageEventsResponse> {
  return fetchJSON<UsageEventsResponse>(
    `${HECATE_API}/usage/events?limit=${encodeURIComponent(String(limit))}`,
  );
}

export async function getSettingsConfig(): Promise<ConfiguredStateResponse> {
  return fetchJSON<ConfiguredStateResponse>(`${HECATE_API}/settings`);
}

export function getGitHubConnection(signal?: AbortSignal): Promise<GitHubConnectionResponse> {
  return fetchJSON(`${HECATE_API}/settings/github`, { signal });
}

export function inspectGitHubPullRequest(
  url: string,
  signal?: AbortSignal,
): Promise<GitHubPullRequestResponse> {
  return fetchJSON(`${HECATE_API}/github/pull-request/inspect`, {
    method: "POST",
    body: { url },
    signal,
  });
}

export async function getBrowserSettings(signal?: AbortSignal): Promise<BrowserSettingsResponse> {
  return fetchJSON<BrowserSettingsResponse>(`${HECATE_API}/settings/browser`, { signal });
}

export async function enableBrowser(
  candidateID: string,
  signal?: AbortSignal,
): Promise<BrowserSettingsResponse> {
  return fetchJSON<BrowserSettingsResponse>(`${HECATE_API}/settings/browser`, {
    method: "PUT",
    body: { candidate_id: candidateID },
    signal,
  });
}

export async function disableBrowser(signal?: AbortSignal): Promise<BrowserSettingsResponse> {
  return fetchJSON<BrowserSettingsResponse>(`${HECATE_API}/settings/browser`, {
    method: "DELETE",
    signal,
  });
}

export async function upsertPolicyRule(payload: PolicyRuleUpsertPayload): Promise<unknown> {
  return fetchJSON(`${HECATE_API}/settings/policy-rules`, { method: "POST", body: payload });
}

export async function deletePolicyRule(id: string): Promise<unknown> {
  return fetchJSON(`${HECATE_API}/settings/policy-rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// updateProvider applies a partial update to an existing provider record.
// Editable fields:
//   - base_url:    any provider (repoint endpoint)
//   - name:        custom providers only (preset names are fixed)
//   - custom_name: any provider (operator disambiguation label)
// Credentials live behind PUT /providers/{id}/api-key, not here.
export async function updateProvider(
  id: string,
  patch: { base_url?: string; name?: string; custom_name?: string; account_id?: string },
): Promise<unknown> {
  return fetchJSON(`${HECATE_API}/settings/providers/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: patch,
  });
}

// setProviderAPIKey sets the provider's API key. An empty `key` clears it.
export async function setProviderAPIKey(id: string, key: string): Promise<unknown> {
  return fetchJSON(`${HECATE_API}/settings/providers/${encodeURIComponent(id)}/api-key`, {
    method: "PUT",
    body: { key },
  });
}

export async function createProvider(params: {
  name: string;
  preset_id?: string;
  account_id?: string;
  custom_name?: string;
  base_url?: string;
  api_key?: string;
  kind: string;
  protocol: string;
}): Promise<{ object: "settings_provider"; data: { id: string } }> {
  return fetchJSON(`${HECATE_API}/settings/providers`, { method: "POST", body: params });
}

export async function deleteProvider(id: string): Promise<unknown> {
  return fetchJSON(`${HECATE_API}/settings/providers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// setProviderBaseURL is a thin wrapper around updateProvider for the
// most common edit surface — local providers rotating their endpoint.
export async function setProviderBaseURL(id: string, baseURL: string): Promise<unknown> {
  return updateProvider(id, { base_url: baseURL });
}

// setProviderName renames a custom (non-preset) provider's display
// label. Rejected by the backend with 400 for preset providers — those
// keep their catalog name and reach for setProviderCustomName instead.
export async function setProviderName(id: string, name: string): Promise<unknown> {
  return updateProvider(id, { name });
}

// setProviderCustomName sets/clears the operator disambiguation label
// that appears alongside name in the providers table. Empty string
// clears it. Allowed for any provider, including presets.
export async function setProviderCustomName(id: string, customName: string): Promise<unknown> {
  return updateProvider(id, { custom_name: customName });
}

export async function setProviderAccountID(id: string, accountID: string): Promise<unknown> {
  return updateProvider(id, { account_id: accountID });
}

// createProvider params include the optional custom_name disambiguator.
// When two instances of the same preset are created, the second's
// custom_name lifts the slug off the colliding default.

export async function runRetention(payload: RetentionRunPayload): Promise<RetentionRunResponse> {
  return fetchJSON<RetentionRunResponse>(`${HECATE_API}/system/retention/run`, {
    method: "POST",
    body: payload,
  });
}

export async function getRetentionRuns(limit = 10): Promise<RetentionRunsResponse> {
  return fetchJSON<RetentionRunsResponse>(
    `${HECATE_API}/system/retention/runs?limit=${encodeURIComponent(String(limit))}`,
  );
}

export function getPendingApprovals(signal: AbortSignal): Promise<PendingApprovalsResponse> {
  return fetchJSON(`${HECATE_API}/approvals/pending`, { signal });
}

export function getTeammateInbox(signal: AbortSignal): Promise<TeammateInboxResponse> {
  return fetchJSON(`${HECATE_API}/teammate-inbox`, { signal });
}

export async function getTasks(limit = 20, projectID?: string | null): Promise<TasksResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (projectID !== undefined && projectID !== null) {
    params.set("project_id", projectID);
  }
  return fetchJSON<TasksResponse>(`${HECATE_API}/tasks?${params.toString()}`);
}

export async function createTask(payload: CreateTaskPayload): Promise<TaskResponse> {
  return fetchJSON<TaskResponse>(`${HECATE_API}/tasks`, { method: "POST", body: payload });
}

export async function getTask(taskID: string): Promise<TaskResponse> {
  return fetchJSON<TaskResponse>(`${HECATE_API}/tasks/${encodeURIComponent(taskID)}`);
}

export async function getTaskSchedules(taskIDs: string[]): Promise<TaskSchedulesResponse> {
  const params = new URLSearchParams();
  taskIDs.forEach((taskID) => params.append("task_id", taskID));
  if (taskIDs.length > 100) params.set("limit", "200");
  return fetchJSON<TaskSchedulesResponse>(`${HECATE_API}/task-schedules?${params.toString()}`);
}

export async function getTaskSchedule(taskID: string): Promise<TaskScheduleResponse> {
  return fetchJSON<TaskScheduleResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/schedule`,
  );
}

export async function upsertTaskSchedule(
  taskID: string,
  payload: UpsertTaskSchedulePayload,
): Promise<TaskScheduleResponse> {
  return fetchJSON<TaskScheduleResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/schedule`,
    { method: "PUT", body: payload },
  );
}

export async function deleteTaskSchedule(taskID: string): Promise<void> {
  await fetchJSON(`${HECATE_API}/tasks/${encodeURIComponent(taskID)}/schedule`, {
    method: "DELETE",
  });
}

export async function getTaskScheduleOccurrences(
  taskID: string,
  limit = 20,
): Promise<TaskScheduleOccurrencesResponse> {
  return fetchJSON<TaskScheduleOccurrencesResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/schedule/occurrences?limit=${encodeURIComponent(String(limit))}`,
  );
}

export async function getTaskRuns(taskID: string): Promise<TaskRunsResponse> {
  return fetchJSON<TaskRunsResponse>(`${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs`);
}

export async function steerTaskRun(
  taskID: string,
  runID: string,
  content: string,
  clientRequestID: string,
): Promise<{ object: string; data: RunSteeringRecord }> {
  return fetchJSON(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/steer`,
    {
      method: "POST",
      body: { client_request_id: clientRequestID, content },
    },
  );
}

export async function deleteTask(taskID: string): Promise<void> {
  await fetchJSON(`${HECATE_API}/tasks/${encodeURIComponent(taskID)}`, { method: "DELETE" });
}

export async function startTask(taskID: string): Promise<TaskRunResponse> {
  return fetchJSON<TaskRunResponse>(`${HECATE_API}/tasks/${encodeURIComponent(taskID)}/start`, {
    method: "POST",
  });
}

export async function getTaskApprovals(taskID: string): Promise<TaskApprovalsResponse> {
  return fetchJSON<TaskApprovalsResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/approvals`,
  );
}

export async function getTaskRunSteps(taskID: string, runID: string): Promise<TaskStepsResponse> {
  return fetchJSON<TaskStepsResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/steps`,
  );
}

export async function getTaskRunArtifacts(
  taskID: string,
  runID: string,
): Promise<TaskArtifactsResponse> {
  return fetchJSON<TaskArtifactsResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/artifacts`,
  );
}

export async function getTaskRunArtifact(
  taskID: string,
  runID: string,
  artifactID: string,
  signal?: AbortSignal,
): Promise<TaskArtifactResponse> {
  return fetchJSON<TaskArtifactResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/artifacts/${encodeURIComponent(artifactID)}`,
    { signal },
  );
}

export async function applyTaskRunPatch(
  taskID: string,
  runID: string,
  artifactID: string,
): Promise<TaskPatchResponse> {
  return fetchJSON<TaskPatchResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/patches/${encodeURIComponent(artifactID)}/apply`,
    { method: "POST" },
  );
}

export async function revertTaskRunPatch(
  taskID: string,
  runID: string,
  artifactID: string,
): Promise<TaskPatchResponse> {
  return fetchJSON<TaskPatchResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/patches/${encodeURIComponent(artifactID)}/revert`,
    { method: "POST" },
  );
}

export async function getTaskRunEvents(
  taskID: string,
  runID: string,
  afterSequence = 0,
): Promise<TaskRunEventsResponse> {
  return fetchJSON<TaskRunEventsResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/events?after_sequence=${encodeURIComponent(String(afterSequence))}`,
  );
}

export async function getTaskRunContext(
  taskID: string,
  runID: string,
): Promise<ContextPacketResponse> {
  return fetchJSON<ContextPacketResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/context`,
  );
}

export async function resolveTaskApproval(
  taskID: string,
  approvalID: string,
  payload: ResolveTaskApprovalPayload,
): Promise<void> {
  await fetchJSON(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/approvals/${encodeURIComponent(approvalID)}/resolve`,
    { method: "POST", body: payload, redirect: "error" },
  );
  notifyApprovalResolved();
}

export async function cancelTaskRun(taskID: string, runID: string): Promise<void> {
  await fetchJSON(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/cancel`,
    { method: "POST" },
  );
  notifyApprovalResolved();
}

export async function retryTaskRun(taskID: string, runID: string): Promise<TaskRunResponse> {
  return fetchJSON<TaskRunResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/retry`,
    { method: "POST", body: {} },
  );
}

export async function resumeTaskRun(taskID: string, runID: string): Promise<TaskRunResponse> {
  return fetchJSON<TaskRunResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/resume`,
    { method: "POST", body: {} },
  );
}

// resumeTaskRunRaisingCeiling pairs a budget-update with a resume in
// one server-side transaction — used by the "Raise ceiling and
// resume" affordance after a cost_ceiling_exceeded failure. The
// gateway persists the new ceiling on the task before queueing the
// resumed run so the agent loop's budget check sees the raised
// value on its very first model call (no race between PATCH-task and
// POST-resume). budgetMicrosUSD must be >= the current ceiling;
// the gateway rejects lower values with a 400.
export async function resumeTaskRunRaisingCeiling(
  taskID: string,
  runID: string,
  budgetMicrosUSD: number,
): Promise<TaskRunResponse> {
  return fetchJSON<TaskRunResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/resume`,
    { method: "POST", body: { budget_micros_usd: budgetMicrosUSD } },
  );
}

// retryTaskRunFromModelCall re-runs an agent_loop run starting at model call N
// with the prior conversation preserved up to (but not including)
// that model call's assistant message. Returns the newly-created run.
// The optional reason is stored in the run.resumed_from_event event so operators
// can annotate why they branched from a particular model call.
export async function retryTaskRunFromModelCall(
  taskID: string,
  runID: string,
  modelCallIndex: number,
  reason?: string,
): Promise<TaskRunResponse> {
  return fetchJSON<TaskRunResponse>(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/retry-from-model-call`,
    {
      method: "POST",
      body: { model_call_index: modelCallIndex, reason: reason ?? "" },
    },
  );
}

export async function appendTaskRunEvent(
  taskID: string,
  runID: string,
  payload: AppendTaskRunEventPayload,
): Promise<void> {
  await fetchJSON(
    `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/events`,
    { method: "POST", body: payload },
  );
}

export async function streamTaskRun(
  taskID: string,
  runID: string,
  onEvent: (event: { event: string; payload: TaskRunStreamEventResponse }) => void,
  afterSequence = 0,
  signal?: AbortSignal,
): Promise<void> {
  const url = `${HECATE_API}/tasks/${encodeURIComponent(taskID)}/runs/${encodeURIComponent(runID)}/stream?after_sequence=${encodeURIComponent(String(afterSequence))}`;
  const response = await fetchWithNetworkError(url, { ...buildRequestOptions({}, url), signal });
  if (!response.ok) {
    throw await apiError(response, "request failed");
  }
  if (!response.body) {
    throw new Error("stream response body is unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "message";
  let currentData = "";

  const flushEvent = () => {
    if (!currentData.trim()) {
      currentEvent = "message";
      currentData = "";
      return;
    }
    const payload = JSON.parse(currentData) as TaskRunStreamEventResponse;
    onEvent({ event: currentEvent, payload });
    currentEvent = "message";
    currentData = "";
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      flushEvent();
      return;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.replace(/\r$/, "");
      if (trimmed === "") {
        flushEvent();
        continue;
      }
      if (trimmed.startsWith(":")) {
        continue;
      }
      if (trimmed.startsWith("event: ")) {
        currentEvent = trimmed.slice(7).trim() || "message";
        continue;
      }
      if (trimmed.startsWith("data: ")) {
        currentData += trimmed.slice(6);
      }
    }
  }
}

type StreamedToolCall = { id: string; name: string; arguments: string };

export async function chatCompletionsStream(
  payload: ChatCompletionPayload,
  onChunk: (delta: string) => void,
): Promise<{ headers: RuntimeHeaders; finishReason: string; toolCalls: StreamedToolCall[] }> {
  const url = "/v1/chat/completions";
  const response = await fetchWithNetworkError(
    url,
    buildRequestOptions({ method: "POST", body: { ...payload, stream: true } }, url),
  );
  if (!response.ok) {
    throw await apiError(response, "request failed");
  }

  const headers = readRuntimeHeaders(response);

  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finishReason = "stop";
  // Accumulate tool call argument deltas indexed by tool_call index.
  const tcAccum: Record<number, { id: string; name: string; arguments: string }> = {};

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const raw = line.slice(6).trim();
      if (raw === "[DONE]") {
        const toolCalls = Object.values(tcAccum);
        return { headers, finishReason, toolCalls };
      }
      try {
        const chunk = JSON.parse(raw) as {
          choices?: Array<{
            delta?: {
              content?: string;
              tool_calls?: Array<{
                index: number;
                id?: string;
                type?: string;
                function?: { name?: string; arguments?: string };
              }>;
            };
            finish_reason?: string | null;
          }>;
          error?: { message?: string };
        };
        if (chunk.error?.message) throw new Error(chunk.error.message);
        const choice = chunk.choices?.[0];
        if (!choice) continue;

        if (choice.finish_reason) finishReason = choice.finish_reason;

        const delta = choice.delta;
        if (delta?.content) onChunk(delta.content);

        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            if (!tcAccum[tc.index]) {
              tcAccum[tc.index] = { id: "", name: "", arguments: "" };
            }
            if (tc.id) tcAccum[tc.index].id = tc.id;
            if (tc.function?.name) tcAccum[tc.index].name = tc.function.name;
            if (tc.function?.arguments) tcAccum[tc.index].arguments += tc.function.arguments;
          }
        }
      } catch (parseError) {
        if (parseError instanceof Error && parseError.message !== "JSON") throw parseError;
      }
    }
  }

  const toolCalls = Object.values(tcAccum);
  return { headers, finishReason, toolCalls };
}

export async function chatCompletions(
  payload: ChatCompletionPayload,
): Promise<{ data: ChatResponse; headers: RuntimeHeaders }> {
  const url = "/v1/chat/completions";
  const response = await fetchWithNetworkError(
    url,
    buildRequestOptions({ method: "POST", body: payload }, url),
  );
  if (!response.ok) {
    throw await apiError(response, "request failed");
  }

  const data = (await response.json()) as ChatResponse;
  return {
    data,
    headers: readRuntimeHeaders(response),
  };
}

function readRuntimeHeaders(response: Response): RuntimeHeaders {
  return {
    requestId: response.headers.get("X-Request-Id") ?? "",
    traceId: response.headers.get("X-Trace-Id") ?? "",
    spanId: response.headers.get("X-Span-Id") ?? "",
    provider: response.headers.get("X-Runtime-Provider") ?? "",
    providerKind: response.headers.get("X-Runtime-Provider-Kind") ?? "",
    routeReason: response.headers.get("X-Runtime-Route-Reason") ?? "",
    requestedModel: response.headers.get("X-Runtime-Requested-Model") ?? "",
    resolvedModel: response.headers.get("X-Runtime-Model") ?? "",
    attempts: response.headers.get("X-Runtime-Attempts") ?? "",
    retries: response.headers.get("X-Runtime-Retries") ?? "",
    fallbackFrom: response.headers.get("X-Runtime-Fallback-From") ?? "",
    costUsd: response.headers.get("X-Runtime-Cost-USD") ?? "",
  };
}

export function buildRequestOptions(options: RequestOptions, url = ""): RequestInit {
  const headers = new Headers();
  const multipart = typeof FormData !== "undefined" && options.body instanceof FormData;
  if (options.body !== undefined && !multipart) {
    headers.set("Content-Type", "application/json");
  }
  const runtimeToken = readRuntimeToken();
  if (runtimeToken && isHecateNativeURL(url)) {
    headers.set(HECATE_RUNTIME_TOKEN_HEADER, runtimeToken);
  }
  const inferenceToken = readInferenceToken();
  if (inferenceToken && isLocalProviderInferenceURL(url)) {
    headers.set("Authorization", `Bearer ${inferenceToken}`);
  }

  return {
    method: options.method ?? "GET",
    headers,
    ...(options.cache ? { cache: options.cache } : {}),
    ...(options.redirect ? { redirect: options.redirect } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    body:
      options.body === undefined
        ? undefined
        : multipart
          ? (options.body as FormData)
          : JSON.stringify(options.body),
  };
}

function isHecateNativeURL(url: string): boolean {
  return url === HECATE_API || url.startsWith(`${HECATE_API}/`);
}

function isLocalProviderInferenceURL(url: string): boolean {
  const path = localURLPath(url);
  if (!path) return false;
  return path === "/v1/models" || path === "/v1/chat/completions" || path === "/v1/messages";
}

function localURLPath(url: string): string {
  if (!url) return "";
  try {
    const base = typeof window === "undefined" ? "http://localhost" : window.location.origin;
    const parsed = new URL(url, base);
    if (typeof window !== "undefined" && parsed.origin !== window.location.origin) {
      return "";
    }
    return parsed.pathname;
  } catch {
    return "";
  }
}

function readRuntimeToken(): string {
  return readStoredToken(HECATE_RUNTIME_TOKEN_STORAGE_KEY);
}

function readInferenceToken(): string {
  return readStoredToken(HECATE_INFERENCE_TOKEN_STORAGE_KEY);
}

function readStoredToken(storageKey: string): string {
  if (typeof window === "undefined") return "";
  try {
    return (
      window.sessionStorage.getItem(storageKey)?.trim() ||
      window.localStorage.getItem(storageKey)?.trim() ||
      ""
    );
  } catch {
    return "";
  }
}

// ApiError preserves the HTTP status alongside the error message so
// callers can react differently to 404s (stale resource — refresh
// the list), 401/403 (re-auth), and 5xx (transient — retry/notify).
// Without this, every fetchJSON failure looked the same and we
// couldn't distinguish "task you clicked is gone" from "network is
// down" — both surfaced as an opaque message and silent UI states.
export class ApiError extends Error {
  status: number;
  code: string;
  userMessage: string;
  operatorAction: string;
  requestId: string;
  traceId: string;
  fields: Record<string, unknown>;
  constructor(
    message: string,
    status: number,
    code = "",
    details: Partial<Pick<ApiError, "userMessage" | "operatorAction" | "requestId" | "traceId">> & {
      fields?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.userMessage = details.userMessage ?? "";
    this.operatorAction = details.operatorAction ?? "";
    this.requestId = details.requestId ?? "";
    this.traceId = details.traceId ?? "";
    this.fields = details.fields ?? {};
  }
}

export async function fetchJSON<T>(url: string, options: RequestOptions = {}): Promise<T> {
  const response = await fetchWithNetworkError(url, buildRequestOptions(options, url));
  if (!response.ok) {
    throw await apiError(response, "request failed");
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

async function fetchWithNetworkError(url: string, options: RequestInit): Promise<Response> {
  try {
    return await fetch(url, options);
  } catch (error) {
    throw new Error(networkErrorMessage(url, error));
  }
}

function networkErrorMessage(url: string, error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    message === "Load failed" ||
    message === "Failed to fetch" ||
    message.includes("NetworkError")
  ) {
    return `Gateway request failed to load (${url}). Check that the gateway is running on http://127.0.0.1:8765 and that the Vite dev proxy is active.`;
  }
  return `Gateway request failed (${url}): ${message}`;
}

async function apiError(response: Response, fallback: string): Promise<ApiError> {
  const payload = await errorPayload(response, fallback);
  return new ApiError(payload.userMessage || payload.message, response.status, payload.code, {
    userMessage: payload.userMessage,
    operatorAction: payload.operatorAction,
    requestId: payload.requestId || response.headers.get("X-Request-Id") || "",
    traceId: payload.traceId || response.headers.get("X-Trace-Id") || "",
    fields: payload.fields,
  });
}

async function errorPayload(
  response: Response,
  fallback: string,
): Promise<{
  message: string;
  code: string;
  userMessage: string;
  operatorAction: string;
  requestId: string;
  traceId: string;
  fields: Record<string, unknown>;
}> {
  try {
    const payload = (await response.clone().json()) as ErrorPayload;
    return {
      message: payload.error?.message ?? fallback,
      code: payload.error?.type ?? "",
      userMessage: payload.error?.user_message ?? "",
      operatorAction: payload.error?.operator_action ?? "",
      requestId: payload.error?.request_id ?? "",
      traceId: payload.error?.trace_id ?? "",
      fields: payload.error ? extraErrorFields(payload.error) : {},
    };
  } catch {
    const text = await response.text().catch(() => "");
    const detail = text.trim();
    return {
      message: detail ? `${fallback} (${response.status}): ${detail}` : fallback,
      code: "",
      userMessage: "",
      operatorAction: "",
      requestId: "",
      traceId: "",
      fields: {},
    };
  }
}

function extraErrorFields(error: NonNullable<ErrorPayload["error"]>): Record<string, unknown> {
  const {
    type,
    message,
    user_message,
    operator_action,
    request_id,
    trace_id,
    status,
    stage,
    hint,
    ...fields
  } = error;
  void type;
  void message;
  void user_message;
  void operator_action;
  void request_id;
  void trace_id;
  void status;
  void stage;
  void hint;
  return fields;
}
