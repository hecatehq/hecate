export type PendingApproval = {
  id: string;
  kind: string;
  created_at: string;
} & (
  | { source: "task"; task_id: string; run_id: string; app_action?: string }
  | { source: "external_agent"; session_id: string; adapter_id: string }
);

export type PendingApprovalsResponse = {
  object: "pending_approvals";
  data: PendingApproval[];
  has_more: boolean;
};

type TeammateUpdate = {
  project_id: string;
  teammate_id: string;
  teammate_name: string;
  updated_at: string;
};

type ResponsibilityUpdate = TeammateUpdate & {
  source: "responsibility";
  task_id: string;
  title?: string;
  occurrence_id: string;
};

export type TeammateInboxItem =
  | ({
      source: "goal";
      session_id: string;
      goal_id: string;
      turn_id: string;
      status: "blocked" | "paused" | "interrupted" | "failed" | "review";
    } & TeammateUpdate)
  | (ResponsibilityUpdate & {
      status: "trigger_failed" | "run_failed";
      run_id?: string;
    });

export type TeammateReport = ResponsibilityUpdate & {
  status: "completed";
  run_id: string;
  step_count: number;
  artifact_count: number;
};

export type TeammateReview = TeammateUpdate & {
  task_id: string;
  source_task_id: string;
  source_run_id: string;
} & (
    | { status: "not_started"; run_id?: never }
    | {
        status: "queued" | "running" | "awaiting_approval" | "completed" | "failed" | "cancelled";
        run_id: string;
      }
  );

export type TeammateInboxResponse = {
  object: "teammate_inbox";
  data: TeammateInboxItem[];
  has_more: boolean;
  reports?: TeammateReport[];
  reports_have_more?: boolean;
  reviews?: TeammateReview[];
  reviews_have_more?: boolean;
};
