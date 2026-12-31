export function shouldAutoRefresh(status, documentHidden) {
  return status?.signed_in === true && documentHidden !== true;
}

export function cloudRetryView(status) {
  const value = status?.retry_after_seconds;
  const seconds = Number.isFinite(value) && value > 0 ? Math.min(86_400, Math.ceil(value)) : 0;
  return {
    retryAfterSeconds: seconds,
    message: seconds > 0
      ? `${status?.message || "Hecate Cloud is temporarily unavailable."} Retrying in ${seconds}s.`
      : "",
  };
}

export async function refreshMobileCloudData({
  refreshStatus,
  shouldRefreshConnections,
  loadConnections,
  refreshNotificationStatus,
}) {
  await refreshStatus();
  if (shouldRefreshConnections()) await loadConnections();
  // Optional push cleanup must not renew a shared cooldown before the
  // primary connection list has had its opportunity to recover.
  await refreshNotificationStatus();
}

export function createAutoRefreshLoop({
  refresh,
  intervalMs,
  setTimeoutFn = globalThis.setTimeout,
  clearTimeoutFn = globalThis.clearTimeout,
  nowFn = () => performance.now(),
}) {
  if (typeof refresh !== "function") throw new TypeError("refresh must be a function");
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw new TypeError("intervalMs must be a positive number");
  }

  let enabled = false;
  let running = false;
  let timer = null;
  let retryNotBefore = 0;

  function clearScheduledRefresh() {
    if (timer === null) return;
    clearTimeoutFn(timer);
    timer = null;
  }

  function schedule(delay = intervalMs) {
    if (!enabled || running || timer !== null) return;
    // The native cooldown replaces the normal poll interval, including its
    // last few seconds. A timer may wake just before the deadline.
    if (retryNotBefore > 0) delay = Math.max(0, Math.ceil(retryNotBefore - nowFn()));
    timer = setTimeoutFn(() => {
      timer = null;
      void run().catch(() => {});
    }, delay);
  }

  async function run() {
    if (!enabled || running) return false;
    clearScheduledRefresh();
    if (nowFn() < retryNotBefore) {
      schedule();
      return false;
    }
    retryNotBefore = 0;
    running = true;
    try {
      await refresh();
      return true;
    } finally {
      running = false;
      schedule();
    }
  }

  function setEnabled(nextEnabled, { immediate = false } = {}) {
    enabled = Boolean(nextEnabled);
    if (!enabled) {
      clearScheduledRefresh();
      return;
    }
    if (immediate) {
      clearScheduledRefresh();
      void run().catch(() => {});
      return;
    }
    schedule();
  }

  return {
    refreshNow: run,
    setEnabled,
    setRetryAfterSeconds(seconds) {
      const delay = cloudRetryView({ retry_after_seconds: seconds }).retryAfterSeconds;
      if (delay === 0 && retryNotBefore === 0) return;
      retryNotBefore = delay > 0 ? nowFn() + delay * 1_000 : 0;
      clearScheduledRefresh();
      // Local status can report expiry before the retry timer fires.
      schedule(0);
    },
  };
}
