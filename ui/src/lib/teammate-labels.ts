import type { TeammateRecord } from "../types/teammate";

// Display names aren't unique. Keep disambiguation separate from the
// editable name, and use the random suffix rather than the shared ID prefix.
export function teammateLabels(teammates: Pick<TeammateRecord, "id" | "name">[]) {
  const counts = new Map<string, number>();
  for (const { name } of teammates) {
    const key = name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map(
    teammates.map(({ id, name }) => [
      id,
      counts.get(name.toLowerCase()) === 1 ? name : `${name} · ${id.slice(-8)}`,
    ]),
  );
}
