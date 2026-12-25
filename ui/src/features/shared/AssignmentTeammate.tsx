import type { AssignmentTeammateRecord } from "../../types/teammate";

export function AssignmentTeammate({ teammate }: { teammate: AssignmentTeammateRecord }) {
  return (
    <span
      title={`At launch: ${teammate.name} · ${teammate.role_id} · ${teammate.teammate_id}`}
      style={{ color: "var(--t1)", fontSize: 12, overflowWrap: "anywhere", minWidth: 0 }}
    >
      Teammate: <bdi>{teammate.name}</bdi>
    </span>
  );
}
