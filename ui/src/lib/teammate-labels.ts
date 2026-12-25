import type { TeammateRecord } from "../types/teammate";

type Contact = Pick<TeammateRecord, "id" | "name">;
export const personalTeammateLabel = "Personal teammate";

// Display names aren't unique. Keep disambiguation separate from the
// editable name, and use the random suffix rather than the shared ID prefix.
function teammateLabeler(teammates: Contact[], reservedName?: string) {
  // Several threads can have the same owner, and one owner's frozen name
  // may differ across threads. Only distinct IDs constitute a collision.
  const owners = new Map<string, string | null>();
  if (reservedName) owners.set(reservedName.toLowerCase(), null);
  for (const { id, name } of teammates) {
    const key = name.toLowerCase();
    if (!owners.has(key)) owners.set(key, id);
    else if (owners.get(key) !== id) owners.set(key, null);
  }
  return ({ id, name }: Contact) =>
    owners.get(name.toLowerCase()) === null ? `${name} · ${id.slice(-8)}` : name;
}

export function chatTeammateLabeler(sessions: { teammate?: Contact }[], active?: Contact) {
  const contacts = sessions.flatMap(({ teammate }) =>
    teammate && teammate.id !== "personal" ? [teammate] : [],
  );
  // A directly opened thread may not be in the loaded page of summaries.
  if (active && active.id !== "personal") contacts.push(active);
  const label = teammateLabeler(contacts, personalTeammateLabel);
  return (contact: Contact) => (contact.id === "personal" ? personalTeammateLabel : label(contact));
}

export function teammateLabels(teammates: Contact[], reservedName?: string) {
  const label = teammateLabeler(teammates, reservedName);
  return new Map(teammates.map((item) => [item.id, label(item)]));
}
