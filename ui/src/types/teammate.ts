export type TeammatePayload = {
  name: string;
  description?: string;
};

export type TeammateRecord = TeammatePayload & {
  id: string;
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

export type TeammatesResponse = { object: string; data: TeammateRecord[] };
export type TeammateResponse = { object: string; data: TeammateRecord };
export type ProjectRosterResponse = { object: string; data: ProjectRosterMemberRecord[] };
export type ProjectRosterMemberResponse = { object: string; data: ProjectRosterMemberRecord };
