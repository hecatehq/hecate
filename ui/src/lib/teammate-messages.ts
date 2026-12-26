import type {
  MailboxAddress,
  TeammateMessage,
  TeammateMessageReview,
  TeammateMessageSource,
} from "../types/teammate-message";
import { fetchJSON, projectRosterURL } from "./api";

function url(to: MailboxAddress, path = "") {
  const query = new URLSearchParams({ expected_membership_revision: to.recipient_revision });
  return (
    projectRosterURL(to.project_id) +
    "/" +
    encodeURIComponent(to.recipient_id) +
    "/messages" +
    path +
    "?" +
    query
  );
}

function validID(id: string) {
  return typeof id === "string" && !!id && id.trim() === id;
}

function check(
  to: MailboxAddress,
  item: MailboxAddress & TeammateMessageSource,
  source?: TeammateMessageSource,
) {
  if (
    item.project_id !== to.project_id ||
    item.recipient_id !== to.recipient_id ||
    item.recipient_revision !== to.recipient_revision ||
    item.sender_id === to.recipient_id ||
    ![item.sender_id, item.sender_revision, item.task_id, item.run_id].every(validID) ||
    (source &&
      (item.sender_id !== source.sender_id ||
        item.sender_revision !== source.sender_revision ||
        item.task_id !== source.task_id ||
        item.run_id !== source.run_id))
  )
    throw new Error("Message scope changed");
}

function checkReceipt(item: TeammateMessage) {
  if (!validID(item.id) || !Number.isFinite(Date.parse(item.created_at)))
    throw new Error("Invalid receipt");
}

type ReviewResponse = { object: "teammate_message_review"; data: TeammateMessageReview };

function review(
  to: MailboxAddress,
  source: TeammateMessageSource,
  response: ReviewResponse,
  id?: string,
) {
  const { object, data } = response;
  check(to, data, source);
  if (
    object !== "teammate_message_review" ||
    data.id !== id ||
    !validID(data.preview_digest) ||
    typeof data.excerpt !== "string" ||
    !data.excerpt.trim() ||
    typeof data.truncated !== "boolean"
  )
    throw new Error("Invalid review");
  return data;
}

export async function previewTeammateMessage(
  to: MailboxAddress,
  source: TeammateMessageSource,
  signal: AbortSignal,
) {
  return review(
    to,
    source,
    await fetchJSON<ReviewResponse>(url(to, "/preview"), { method: "POST", body: source, signal }),
  );
}

export async function deliverTeammateMessage(
  to: MailboxAddress,
  source: TeammateMessageSource,
  digest: string,
) {
  const { object, data } = await fetchJSON<{ object: "teammate_message"; data: TeammateMessage }>(
    url(to),
    {
      method: "POST",
      body: { ...source, preview_digest: digest },
    },
  );
  if (object !== "teammate_message") throw new Error("Unknown delivery");
  check(to, data, source);
  checkReceipt(data);
}

export async function listTeammateMessages(to: MailboxAddress, signal: AbortSignal) {
  const { object, data } = await fetchJSON<{
    object: "teammate_messages";
    data: TeammateMessage[];
  }>(url(to), { signal });
  if (
    object !== "teammate_messages" ||
    !Array.isArray(data) ||
    new Set(data.map((row) => row.id)).size !== data.length
  )
    throw new Error("Invalid mailbox");
  for (const row of data) {
    check(to, row);
    checkReceipt(row);
  }
  return data;
}

export async function openTeammateMessage(item: TeammateMessage, signal: AbortSignal) {
  return review(
    item,
    item,
    await fetchJSON<ReviewResponse>(url(item, "/" + encodeURIComponent(item.id)), { signal }),
    item.id,
  );
}

export function dismissTeammateMessage(item: TeammateMessage) {
  return fetchJSON<void>(url(item, "/" + encodeURIComponent(item.id)), { method: "DELETE" });
}
