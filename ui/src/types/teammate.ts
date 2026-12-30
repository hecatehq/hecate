import type { ChatAgentPresetSnapshotRecord, ChatGoalRecord } from "./chat";

export type TeammateActivityGoal = {
  session_id: string;
  goal_id: string;
  turn_id: string;
  status: Exclude<ChatGoalRecord["status"], "cancelled" | "accepted"> | "queued";
  launch_steps: number;
  updated_at: string;
};

export type TeammateActivity = {
  teammate_id: string;
  membership_revision?: string;
  status: TeammateActivityGoal["status"] | "idle" | "unknown";
  goals: TeammateActivityGoal[];
};

export type TeammateActivityResponse = {
  object: "teammate_activity";
  scope: "personal" | "project";
  project_id?: string;
  data: TeammateActivity[];
  has_more: boolean;
};

export type AppAccount = {
  id: "gmail" | "calendar" | "slack";
  configured: boolean;
  revision: string;
};

export type AppAccountsResponse = {
  object: "app_accounts";
  data: { owner_id: string; apps: AppAccount[] };
};

export type TeammateApp = AppAccount & {
  read: boolean;
  write: boolean;
  personal_configured: boolean;
  reset_required?: boolean;
  read_as_me: boolean;
};

export type TeammateAppsResponse = {
  object: "teammate_apps";
  data: { teammate_id: string; apps: TeammateApp[] };
};

export type TeammateAppChange = Pick<TeammateApp, "revision" | "read" | "write" | "read_as_me">;

export type AppAccountChange = Pick<AppAccount, "revision"> &
  (
    | { disconnect: true; credentials?: never }
    | {
        disconnect?: never;
        credentials:
          | { access_token: string }
          | { client_id: string; client_secret: string; refresh_token: string };
      }
  );

export type TeammatePayload = {
  name: string;
  description?: string;
  // On edit, omit to preserve the binding; an empty ID clears it.
  agent_preset_id?: string;
};

export type TeammateJob = {
  request_id: string;
  instructions: string;
  provider: string;
  model: string;
};

export type CreateTeammatePayload = TeammatePayload &
  ({ job?: never } | { job: TeammateJob; agent_preset_id?: never });

export type TeammateRecord = TeammatePayload & {
  id: string;
  execution_revision?: string;
  agent_preset?: Omit<ChatAgentPresetSnapshotRecord, "instructions">;
  created_at: string;
  updated_at: string;
};

export type ProjectRosterMemberRecord = {
  membership_revision: string;
  removal_mode?: RosterRemovalMode;
  teammate_id: string;
  project_id: string;
  role_id?: string;
  updated_at: string;
};

export type TeammateResponsibilitiesResponse = {
  object: "teammate_responsibilities";
  data: Pick<import("./task").TaskRecord, "id" | "title" | "status">[];
  has_more: boolean;
};

export type ParallelWorkPayload = {
  source_root: string;
  requested_provider?: string;
  requested_model?: string;
  members: {
    teammate_id: string;
    expected_membership_revision: string;
    title: string;
    prompt: string;
    agent_preset_id: string;
    budget_micros_usd: number;
  }[];
};

export type ParallelWorkPreview = {
  review_digest: string;
  queue_workers: number;
  tasks: import("./task").TaskRecord[];
};

export type ParallelWorkResult = {
  group_id: string;
  tasks: { task_id: string; run_id?: string; status: "admitted" | "start_unconfirmed" }[];
};

export type CreateTeammateResponsibilityPayload = {
  expected_membership_revision: string;
  title: string;
  prompt: string;
  agent_preset_id: string;
  source_root?: string;
  requested_provider?: string;
  requested_model?: string;
  budget_micros_usd?: number;
};

export type RosterRemovalMode = "finish" | "stop";
export type RosterRemovalPayload = { expected_membership_revision: string } & (
  | { mode?: never; review_token?: never }
  | { mode: RosterRemovalMode; review_token: string }
);

export type RosterRemovalReview = {
  review_token: string;
  removal_mode?: RosterRemovalMode;
  active_runs: { task_id: string; run_id: string; title: string; status: string }[];
};

export type AssignmentTeammateRecord = {
  teammate_id: string;
  name: string;
  role_id: string;
  membership_revision: string;
};

// Launch-only choices never belong to the persisted roster or assignment.
export type AssignmentTeammateSelection = AssignmentTeammateRecord & {
  teammate_recall_token?: string;
};

export type ChatDelegationTarget = {
  teammate_id: string;
  expected_membership_revision: string;
  expected_execution_revision?: string;
};

export type ChatGoalRequest =
  | { action: "start"; goal_id?: never; expected_turn_id?: never }
  | { action: "start" | "continue"; goal_id: string; expected_turn_id: string };

// These choices are only valid on the live message. Never save them in a draft or queue.
export type ChatTeammateSelection = { start_fresh?: boolean } & (
  | {
      teammate_recall_token?: string;
      expected_recall_task_id?: string;
      delegation_targets?: never;
      goal?: never;
    }
  | {
      delegation_targets: ChatDelegationTarget[];
      goal?: never;
      teammate_recall_token?: never;
      expected_recall_task_id?: never;
    }
  | {
      goal: ChatGoalRequest;
      delegation_targets?: ChatDelegationTarget[];
      teammate_recall_token?: never;
      expected_recall_task_id?: never;
    }
);

export type TeammateOutcomeTarget = { teammate_id: string } & (
  | { scope: "personal"; project_id?: never; membership_revision?: never }
  | { scope: "project"; project_id: string; membership_revision: string }
);

export type TeammateOutcomeRecord = {
  task_id: string;
  run_id: string;
  kind: "conversation" | "assignment";
  status: "completed" | "failed" | "cancelled";
  started_at: string;
  elapsed_ms: number | null;
  provider: string | null;
  model: string | null;
  execution_profile: string;
  tool_group: number | null;
  lesson_delivery: "none" | "sent" | "uncertain" | "withheld";
  cost_micros_usd: number | null;
  total_tokens: number | null;
  reattempts: number;
};

export type TeammateOutcomesResponse = {
  object: "teammate_outcomes";
  data: TeammateOutcomeTarget & { sample_limit: number; outcomes: TeammateOutcomeRecord[] };
};

export type TeammateLessonVersion = {
  text: string;
  source: "operator";
  created_at: string;
  expires_at?: string;
  learned?: boolean;
  package_directory?: string;
  reusable: boolean;
};

export type TeammateSuggestion = {
  id: string;
  text: string;
  directory: string;
  manager: string;
  observed_at: string;
  expires_at: string;
  task_count: number;
};

export type TeammateLesson = {
  id: string;
  status: "saved" | "paused" | "expired" | "needs_review";
  versions: TeammateLessonVersion[];
};

export type TeammateShare = {
  id: string;
  lesson_id: string;
  version: number;
  recipient_id: string;
  recipient_membership_revision: string;
};

export type TeammateReceived = {
  id: string;
  source_id: string;
  source_membership_revision: string;
  text: string;
  version: number;
  expires_at?: string;
};

export type TeammateMemoryResponse = {
  object: "teammate_memory";
  data: TeammateOutcomeTarget & {
    revision: string;
    lessons: TeammateLesson[];
    suggestions?: TeammateSuggestion[];
    shares?: TeammateShare[];
    received?: TeammateReceived[];
    preview_digest?: string;
    prior_status?: TeammateLesson["status"];
  };
};

export type TeammateRecallResponse = {
  object: "teammate_recall";
  data: TeammateOutcomeTarget & {
    provider: string;
    model: string;
    review_token?: string;
    lessons: {
      id: string;
      scope: "personal" | "project" | "shared";
      version: number;
      selected: boolean;
      reason: string;
      text?: string;
    }[];
  };
};

export type TeammateBenchmarkInput = {
  provider: string;
  model: string;
  cases: { question: string; expected: string }[];
};

export type TeammateBenchmarkPreview = {
  object: "teammate_benchmark_preview";
  data: TeammateRecallResponse["data"];
};

export type TeammateBenchmarkCheck = "pass" | "fail" | "inconclusive" | "not_run";

export type TeammateBenchmarkResponse = {
  object: "teammate_benchmark";
  data: TeammateOutcomeTarget & {
    provider: string;
    model: string;
    results: { without: TeammateBenchmarkCheck; with: TeammateBenchmarkCheck }[];
    stop_reason?: "changed" | "unavailable" | "limit";
  };
};

export type TeammateMemoryChange = { expected_revision: string } & (
  | (({ action: "add" } | { action: "correct"; lesson_id: string }) & {
      text: string;
      expires_at?: string;
      reusable?: boolean;
    })
  | { action: "pause" | "resume" | "forget"; lesson_id: string }
  | { action: "accept"; suggestion_id: string; text: string }
  | { action: "dismiss"; suggestion_id: string }
  | ({ action: "share" } & Omit<TeammateShare, "id">)
  | { action: "retire"; share_id: string }
);

export type TeammatesResponse = { object: string; data: TeammateRecord[] };
export type TeammateResponse = { object: string; data: TeammateRecord };
export type ProjectRosterResponse = { object: string; data: ProjectRosterMemberRecord[] };
export type ProjectRosterMemberResponse = { object: string; data: ProjectRosterMemberRecord };
