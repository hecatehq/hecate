import { useEffect, useRef, useState } from "react";
import { useProvidersAndModels } from "../../app/state/providersAndModels";
import { useSettings } from "../../app/state/settings";
import { ApiError } from "../../lib/api";
import { providerDisplayName } from "../../lib/provider-utils";
import {
  deliverTeammateMessage,
  previewTeammateMessage,
  requestTeammateReview,
} from "../../lib/teammate-messages";
import type { TeammateReview } from "../../types/approval-inbox";
import type { TaskRecord, TaskRunRecord } from "../../types/task";
import type { TeammateMessageReview, TeammateMessageSource } from "../../types/teammate-message";
import { useChatTeammates } from "../chats/useChatTeammates";
import { Modal } from "../shared/Overlays";
import { ModelPicker } from "../shared/ModelPicker";
import { ProviderPicker } from "../shared/ProviderPicker";

// Keep the decimal input exact. Rounding a fraction of a micro-dollar
// could authorize a larger ceiling than the operator entered.
function reviewBudget(input: string) {
  if (!/^\d*(?:\.\d{1,6})?$/.test(input)) return 0;
  const [whole, fraction = ""] = input.split(".");
  const micros = Number(whole + fraction.padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? micros : 0;
}

function reviewRequestError(error: unknown) {
  if (error instanceof ApiError && error.status === 409)
    return "The answer or membership changed, or a review already exists. Check Inbox and refresh the source Run.";
  if (error instanceof ApiError && error.status >= 400 && error.status < 500)
    return "Review request rejected. Check the recipient, model and cost ceiling.";
  return "Couldn’t confirm the review request. Check Inbox and Tasks before trying again.";
}

export function TeammateMessageSender({
  task,
  run,
  projectID,
  onOpenReview,
}: {
  task: TaskRecord;
  run: TaskRunRecord;
  projectID: string;
  onOpenReview?: (review: TeammateReview) => void;
}) {
  const [open, setOpen] = useState(false);
  const member = task.teammate;
  if (
    !projectID ||
    projectID !== task.project_id ||
    projectID !== run.project_id ||
    task.id !== run.task_id ||
    !member?.membership_revision ||
    !member.teammate_id ||
    member.teammate_id === "personal" ||
    task.execution_kind !== "agent_loop" ||
    task.origin_kind === "teammate_review" ||
    task.origin_kind === "teammate_parallel" ||
    task.workflow_mode ||
    run.workflow_mode ||
    run.status !== "completed"
  )
    return null;
  return (
    <>
      <button
        className="btn btn-ghost btn-sm"
        type="button"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Message teammate
      </button>
      {open && (
        <SendReview
          key={JSON.stringify([
            projectID,
            task.id,
            run.id,
            member.teammate_id,
            member.membership_revision,
          ])}
          projectID={projectID}
          onOpenReview={onOpenReview}
          source={{
            sender_id: member.teammate_id,
            sender_revision: member.membership_revision,
            task_id: task.id,
            run_id: run.id,
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SendReview({
  projectID,
  source,
  onOpenReview,
  onClose,
}: {
  projectID: string;
  source: TeammateMessageSource;
  onOpenReview?: (review: TeammateReview) => void;
  onClose: () => void;
}) {
  const { choices, loading, failed } = useChatTeammates(projectID);
  const from = choices.find(
    (c) => c.value === source.sender_id && c.revision === source.sender_revision,
  );
  const peers = choices.filter((c) => c.value !== source.sender_id);
  const [id, setID] = useState("");
  const to = peers.find((c) => c.value === id);
  const revision = to?.revision;
  const [review, setReview] = useState<TeammateMessageReview>();
  const [request, setRequest] = useState<{ provider: string; model: string; budget: string }>();
  const [receipt, setReceipt] = useState<TeammateReview>();
  const submitting = useRef(false);
  const { models, providerPresets, providers } = useProvidersAndModels().state;
  const configured = useSettings().state.config?.providers;
  const providerOptions = providers
    .filter((p) => p.name && p.healthy && p.routing_ready !== false)
    .map((p) => ({
      id: p.name,
      name: providerDisplayName(p.name, configured, providerPresets, providers),
      kind: p.kind,
      healthy: p.healthy,
      configured: p.credential_ready,
    }));
  const scopedModels = models.filter(
    (m) =>
      m.metadata?.capabilities?.tool_calling !== "none" &&
      (!request?.provider || m.metadata?.provider === request.provider),
  );
  // An unpinned request carries only the model ID. Don't let a capable
  // provider mask another installation of the same model without tools.
  const needsProvider =
    !!request?.model &&
    !request.provider &&
    models.some((m) => m.id === request.model && m.metadata?.capabilities?.tool_calling === "none");
  const routeAvailable =
    !!request?.model &&
    !needsProvider &&
    (!request?.provider || providerOptions.some((p) => p.id === request.provider)) &&
    scopedModels.some(
      (m) =>
        m.id === request?.model &&
        m.metadata?.readiness?.ready !== false &&
        m.metadata?.readiness?.routing_ready !== false,
    );
  const micros = reviewBudget(request?.budget ?? "");
  const [status, setStatus] = useState<"idle" | "unavailable" | "sending" | "sent" | "failed">(
    "idle",
  );
  const [error, setError] = useState("");
  const { sender_id, sender_revision, task_id, run_id } = source;
  const pending = status === "sending";
  useEffect(() => {
    if (!id || !revision) return;
    const controller = new AbortController();
    const { signal } = controller;
    void previewTeammateMessage(
      { project_id: projectID, recipient_id: id, recipient_revision: revision },
      { sender_id, sender_revision, task_id, run_id },
      signal,
    )
      .then((result) => {
        if (!signal.aborted) setReview(result);
      })
      .catch(() => {
        if (!signal.aborted) setStatus("unavailable");
      });
    return () => controller.abort();
  }, [id, revision, projectID, sender_id, sender_revision, task_id, run_id]);
  const ready =
    status === "idle" &&
    (!request || (micros > 0 && routeAvailable)) &&
    review &&
    from &&
    to &&
    review.recipient_id === to.value &&
    review.recipient_revision === to.revision;
  async function send() {
    if (!ready || !review || !revision || submitting.current) return;
    submitting.current = true;
    setStatus("sending");
    const address = { project_id: projectID, recipient_id: id, recipient_revision: revision };
    try {
      if (request) {
        setReceipt(
          await requestTeammateReview(address, source, review.preview_digest, {
            requested_model: request.model,
            ...(request.provider && { requested_provider: request.provider }),
            budget_micros_usd: micros,
          }),
        );
      } else {
        await deliverTeammateMessage(address, source, review.preview_digest);
      }
      setStatus("sent");
    } catch (err) {
      setStatus("failed");
      setError(
        request
          ? reviewRequestError(err)
          : err instanceof ApiError && err.status === 409
            ? err.message
            : "Could not confirm delivery. Check the recipient’s messages before trying again.",
      );
    }
  }
  return (
    <Modal
      title="Message teammate"
      onClose={onClose}
      dismissible={!pending}
      focusToken={status}
      footer={
        receipt && onOpenReview ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onClose();
              onOpenReview(receipt);
            }}
          >
            Open review Task
          </button>
        ) : status === "sent" || status === "failed" ? (
          <button className="btn btn-primary" type="button" onClick={onClose}>
            Close
          </button>
        ) : (
          <button
            className="btn btn-primary"
            type="button"
            disabled={!ready}
            onClick={() => void send()}
          >
            {pending ? "Sending…" : request ? "Send & request review" : "Send to mailbox"}
          </button>
        )
      }
    >
      <div
        style={{
          display: "grid",
          gap: 12,
          lineHeight: 1.55,
          fontSize: 13,
          overflowWrap: "anywhere",
        }}
      >
        {loading ? (
          <span role="status">Checking project roster…</span>
        ) : failed || !from ? (
          <span role="alert">Couldn’t confirm the original sender’s project membership.</span>
        ) : !peers.length ? (
          <p>Add another teammate to this project to send a message.</p>
        ) : receipt ? (
          <span role="status">
            Review Task created for <bdi>{to?.label}</bdi>.{" "}
            {receipt.status === "not_started"
              ? "The first Run didn’t start. Open the Task to inspect it."
              : "Track progress and read the answer from Inbox."}
          </span>
        ) : status === "sent" ? (
          <span role="status">
            Sent to <bdi>{to?.label}</bdi>. Open the teammate’s profile → Messages to review it. No
            work started.
          </span>
        ) : status === "failed" ? (
          <span role="alert">{error}</span>
        ) : (
          <>
            <span>
              Forward <bdi>{from.label}</bdi>’s final answer without sharing the workspace.
            </span>
            <label>
              Recipient
              <select
                className="input"
                style={{ width: "100%", textOverflow: "ellipsis" }}
                value={id}
                disabled={pending}
                onChange={(e) => {
                  setReview(undefined);
                  setRequest(undefined);
                  setStatus("idle");
                  setID(e.target.value);
                }}
              >
                <option value="">Choose a project teammate</option>
                {peers.map((p) => (
                  <option key={p.value} value={p.value}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {status === "unavailable" ? (
              <span role="alert">
                Couldn’t verify this final answer or membership. Refresh the run before trying
                again.
              </span>
            ) : review ? (
              <>
                <strong>Unverified answer{review.truncated ? " (excerpt)" : ""}</strong>
                <div
                  dir="auto"
                  style={{
                    whiteSpace: "pre-wrap",
                    borderInlineStart: "2px solid var(--border)",
                    paddingInlineStart: 10,
                  }}
                >
                  {review.excerpt}
                </div>
                <small>Check the quoted text for sensitive information before sending.</small>
                <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <input
                    type="checkbox"
                    checked={!!request}
                    disabled={pending}
                    onChange={(e) =>
                      setRequest(
                        e.target.checked ? { provider: "", model: "", budget: "" } : undefined,
                      )
                    }
                  />
                  Request a one-time review
                </label>
                {request ? (
                  <fieldset
                    disabled={pending}
                    style={{
                      display: "grid",
                      gap: 10,
                      border: 0,
                      margin: 0,
                      padding: 0,
                      minWidth: 0,
                    }}
                  >
                    <span>
                      Start a separate Task for <bdi>{to?.label}</bdi> instead of sending to
                      Messages. The Task saves this quote and sends it to the selected model.
                    </span>
                    <span className="field-hint">
                      Review QA: empty, read-only workspace. No network or browser tools. Each tool
                      call needs approval.
                    </span>
                    <div className="field">
                      <span className="field-label">Provider &amp; model</span>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <ProviderPicker
                          value={request.provider}
                          options={providerOptions}
                          includeAuto
                          autoValue=""
                          autoLabel="Any provider"
                          triggerWidth={180}
                          onChange={(provider) => setRequest({ ...request, provider, model: "" })}
                        />
                        <ModelPicker
                          value={request.model}
                          models={scopedModels}
                          presets={providerPresets}
                          configuredProviders={configured}
                          runtimeProviders={providers}
                          showProvider={!request.provider}
                          triggerWidth={210}
                          onChange={(model) => setRequest({ ...request, model })}
                        />
                      </div>
                      {(!scopedModels.length || (request.model && !routeAvailable)) && (
                        <span role="alert">
                          {needsProvider
                            ? "Choose a provider. Not all providers support tools for this model."
                            : "Choose an available route or check models in Connections."}
                        </span>
                      )}
                    </div>
                    <label className="field">
                      <span className="field-label">Cost ceiling (USD)</span>
                      <input
                        className="input"
                        type="number"
                        inputMode="decimal"
                        min="0.000001"
                        step="0.000001"
                        required
                        value={request.budget}
                        onChange={(e) => setRequest({ ...request, budget: e.target.value })}
                      />
                    </label>
                    {request.budget && !micros && (
                      <span role="alert">
                        Enter a positive amount with up to six decimal places.
                      </span>
                    )}
                  </fieldset>
                ) : (
                  <span className="field-hint">
                    Only the quote and a reference to the Run go to Messages. No work starts.
                  </span>
                )}
              </>
            ) : (
              id && <span role="status">Checking final answer…</span>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
