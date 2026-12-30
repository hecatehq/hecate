import { ApiError } from "../../lib/api";

// A foreground response can settle while the agent still has work and
// approvals. The background observer follows it without blocking the composer.
export function hasLiveAgentActivity(
  session: { messages?: Array<{ activities?: Array<{ live?: boolean }> }> } | null,
): boolean {
  return session?.messages?.some((m) => m.activities?.some((a) => a.live)) ?? false;
}

const externalAgentObserverRetryBaseMS = 250;
const externalAgentObserverRetryMaxMS = 2_000;
const externalAgentObserverNonRetryableHTTPStatuses = new Set([401, 403, 404, 410]);

export function externalAgentObserverRetryDelayMS(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 0), 4);
  return Math.min(
    externalAgentObserverRetryBaseMS * 2 ** exponent,
    externalAgentObserverRetryMaxMS,
  );
}

export function externalAgentObserverFailureIsNonRetryable(error: unknown): error is ApiError {
  return (
    error instanceof ApiError && externalAgentObserverNonRetryableHTTPStatuses.has(error.status)
  );
}

// Missing proxy routes can return a plain 404. Only a runtime error
// identifying a missing session may discard locally queued prompts.
export function chatStreamConfirmsDeletion(error: unknown): boolean {
  return error instanceof ApiError && error.status === 404 && error.code === "not_found";
}

export function externalAgentObserverFailureIsOrphanedTurn(error: unknown): error is ApiError {
  return (
    error instanceof ApiError && error.status === 409 && error.code === "chat.session_not_running"
  );
}

export function waitForExternalAgentObserverRetry(
  signal: AbortSignal,
  delayMS: number,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timeout = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMS);
    const onAbort = () => {
      window.clearTimeout(timeout);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}
