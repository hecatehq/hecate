import type { ChatSessionRecord } from "../types/chat";
import type { TeammateOutcomeTarget, TeammateRecallResponse } from "../types/teammate";

export function taskUsesLessons(session?: ChatSessionRecord | null) {
  if (!session?.teammate || !session.task_id) return false;
  const messages = session.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "assistant" || message.task_id !== session.task_id) continue;
    // A failed follow-up may omit the packet or mark a selected lesson
    // withheld. Neither revokes the selection for the rest of this Task.
    if (
      message.context_packet?.items?.some(
        (item) =>
          item.kind === "teammate_lesson" &&
          (item.included ||
            ["selected", "sent", "uncertain"].includes(item.metadata?.status ?? "")),
      )
    )
      return true;
  }
  return false;
}

export function verifiedRecall(
  { object, data }: TeammateRecallResponse,
  target: TeammateOutcomeTarget,
  provider: string,
  model: string,
) {
  if (object !== "teammate_recall") throw new Error("Unverified lesson preview");
  return verifiedRecallData(data, target, provider, model, "recall");
}

export function verifiedRecallData(
  data: TeammateRecallResponse["data"],
  target: TeammateOutcomeTarget,
  provider: string,
  model: string,
  purpose: "recall" | "benchmark",
) {
  if (
    data.teammate_id !== target.teammate_id ||
    data.scope !== target.scope ||
    data.project_id !== target.project_id ||
    data.membership_revision !== target.membership_revision ||
    data.provider !== provider ||
    data.model !== model ||
    (data.review_token !== undefined && !data.review_token.trim()) ||
    !Array.isArray(data.lessons) ||
    data.lessons.some(
      (item) =>
        !item.id?.trim() ||
        !Number.isInteger(item.version) ||
        item.version < 1 ||
        typeof item.selected !== "boolean" ||
        !item.reason?.trim() ||
        (item.scope === "shared"
          ? purpose !== "recall" ||
            target.scope !== "project" ||
            (item.selected && item.reason !== "shared")
          : item.reason === "shared" ||
            (item.scope !== target.scope && item.scope !== "personal")) ||
        (item.selected &&
          (!item.text?.trim() ||
            (target.scope === "project" &&
              item.scope === "personal" &&
              item.reason !== "reusable"))),
    ) ||
    data.lessons.some((item) => item.selected) !== Boolean(data.review_token?.trim())
  )
    throw new Error("Unverified lesson preview");
  return data;
}

export function lessonReason(code: string) {
  switch (code) {
    case "saved":
      return "Saved";
    case "reusable":
      return "Approved for cross-project use";
    case "shared":
      return "Shared by a project teammate";
    case "expired":
      return "Expired";
    case "paused":
      return "Paused";
    case "needs_review":
      return "Needs review";
    case "duplicate":
      return "Duplicate";
    case "budget":
      return "Over the lesson limit";
    default:
      return "Unavailable";
  }
}
