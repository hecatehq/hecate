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
