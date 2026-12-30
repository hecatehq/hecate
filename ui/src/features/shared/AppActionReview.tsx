const actions = {
  gmail_send: {
    title: "Send from the teammate’s Gmail",
    fields: { to: "To", subject: "Subject", body: "Message" },
  },
  calendar_create: {
    title: "Add to the teammate’s Google Calendar",
    fields: { summary: "Title", start: "Start", end: "End" },
  },
  slack_post: {
    title: "Post as this teammate’s Slack bot",
    fields: { channel: "Channel ID", text: "Message" },
  },
  slack_user_history: {
    title: "Read my Slack messages",
    personalRead: "Read up to 10 recent messages using your Slack account.",
    fields: { channel: "Conversation ID" },
  },
  gmail_user_search: {
    title: "Search my Gmail",
    personalRead: "Read up to 5 email previews using your Gmail account.",
    fields: { query: "Search query" },
  },
  calendar_user_list: {
    title: "Read my primary Google Calendar",
    personalRead: "Read up to 10 events using your Google Calendar account.",
    fields: { start: "Start", end: "End" },
  },
};

export function isAppAction(kind?: string) {
  return kind === "connected_app_write" || kind === "connected_app_read";
}

function actionFor(kind?: string, name?: string) {
  if (!isAppAction(kind) || typeof name !== "string" || !Object.hasOwn(actions, name)) return;
  const action = actions[name as keyof typeof actions];
  if ("personalRead" in action !== (kind === "connected_app_read")) return;
  return action;
}

// The Inbox can name a request without fetching the approval or its arguments.
export function appInboxTitle(kind: string, name?: string) {
  if (!isAppAction(kind)) return;
  return (
    actionFor(kind, name)?.title ??
    (kind === "connected_app_read" ? "Personal account read" : "Teammate account action")
  );
}

type Review = {
  blockedReason?: string;
  title: string;
  personalRead?: string;
  fields?: { label: string; value: string }[];
};

// The second entry is the exact JSON reviewed by the runtime. Never approve
// a partial projection, including one with new fields this UI cannot display.
export function appActionReview(
  kind?: string,
  summary?: string[],
  incomplete?: boolean,
  reviewer?: { hostID?: string; teammateLabel?: string },
): Review | undefined {
  if (!isAppAction(kind)) return;
  const blocked = { title: "App action" };
  if (incomplete || summary?.length !== 2) return blocked;
  const action = actionFor(kind, summary[0]);
  if (!action) return blocked;
  const personalRead = "personalRead" in action ? action.personalRead : undefined;
  try {
    const data: Record<string, unknown> = JSON.parse(summary[1]);
    const entries = Object.entries(action.fields);
    if (!data || Array.isArray(data) || Object.keys(data).length !== entries.length) return blocked;
    const fields = [];
    for (const [key, label] of entries) {
      const value = data[key];
      if (typeof value !== "string" || !value.trim() || /\p{Bidi_Control}/u.test(value)) {
        return blocked;
      }
      fields.push({ label, value });
    }
    const blockedReason = !reviewer?.hostID
      ? "Approve on the computer running Hecate using its local address."
      : !reviewer.teammateLabel?.trim()
        ? "Open the original conversation to confirm which teammate requested this action."
        : undefined;
    return { title: action.title, fields, personalRead, blockedReason };
  } catch {
    return blocked;
  }
}

export function AppActionReview({
  review,
  teammateLabel,
}: {
  review: Review;
  teammateLabel?: string;
}) {
  if (!review.fields) {
    return <p role="alert">The full action is unavailable. Reject it and request a new action.</p>;
  }
  return (
    <>
      {teammateLabel && (
        <p style={{ overflowWrap: "anywhere" }}>
          Requested by{" "}
          <strong>
            <bdi>{teammateLabel}</bdi>
          </strong>
        </p>
      )}
      {review.blockedReason && <p role="alert">{review.blockedReason}</p>}
      {review.personalRead && (
        <p>{review.personalRead} Results may reach the selected model and task history.</p>
      )}
      <dl
        aria-label={review.title}
        style={{ margin: "8px 0 0", color: "var(--t1)", fontSize: 13, lineHeight: 1.5 }}
      >
        {review.fields.map(({ label, value }) => (
          <div key={label} style={{ marginTop: 6 }}>
            <dt style={{ fontSize: 12, color: "var(--t2)", fontWeight: 600 }}>{label}</dt>
            <dd style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              <bdi>{value}</bdi>
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}
