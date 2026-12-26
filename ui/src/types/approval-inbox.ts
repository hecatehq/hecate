export type PendingApproval = {
  id: string;
  kind: string;
  created_at: string;
} & (
  | { source: "task"; task_id: string; run_id: string }
  | { source: "external_agent"; session_id: string; adapter_id: string }
);

export type PendingApprovalsResponse = {
  object: "pending_approvals";
  data: PendingApproval[];
  has_more: boolean;
};

export type TeammateInboxItem = {
  project_id: string;
  teammate_id: string;
  teammate_name: string;
  updated_at: string;
} & (
  | {
      source: "goal";
      session_id: string;
      goal_id: string;
      turn_id: string;
      status: "blocked" | "paused" | "interrupted" | "failed" | "review";
    }
  | {
      source: "responsibility";
      task_id: string;
      title: string;
      occurrence_id: string;
      status: "trigger_failed" | "run_failed";
      run_id?: string;
    }
);

export type TeammateInboxResponse = {
  object: "teammate_inbox";
  data: TeammateInboxItem[];
  has_more: boolean;
};
