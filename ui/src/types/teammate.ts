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
  teammate_id: string;
  project_id: string;
  role_id?: string;
  updated_at: string;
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
