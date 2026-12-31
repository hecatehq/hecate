import { describe, expect, it } from "bun:test";
import { cloudRetryView, createAutoRefreshLoop, refreshMobileCloudData, shouldAutoRefresh } from "../mobile/auto-refresh.js";

function createTimerHarness() {
  let nextId = 1;
  const timers = new Map();

  return {
    clearTimeoutFn(id) {
      timers.delete(id);
    },
    runNext() {
      const entry = timers.entries().next().value;
      if (!entry) throw new Error("No refresh is scheduled");
      const [id, { callback }] = entry;
      timers.delete(id);
      callback();
    },
    setTimeoutFn(callback, delay) {
      const id = nextId++;
      timers.set(id, { callback, delay });
      return id;
    },
    get scheduled() {
      return [...timers.values()];
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("mobile auto refresh loop", () => {
  it("lets connection recovery run before optional cleanup can renew the cooldown", async () => {
    const timers = createTimerHarness();
    let now = 0;
    const operations = [];
    const loop = createAutoRefreshLoop({
      refresh: () => refreshMobileCloudData({
        refreshStatus: async () => { operations.push("local status"); },
        shouldRefreshConnections: () => true,
        loadConnections: async () => { operations.push("connections"); },
        refreshNotificationStatus: async () => {
          operations.push("optional cleanup");
          loop.setRetryAfterSeconds(30); // persistent push endpoint 503
        },
      }),
      intervalMs: 10_000,
      nowFn: () => now,
      ...timers,
    });
    loop.setEnabled(true);
    await loop.refreshNow();
    expect(operations).toEqual(["local status", "connections", "optional cleanup"]);
    loop.setEnabled(true, { immediate: true });
    await expect(loop.refreshNow()).resolves.toBe(false);
    expect(operations).toHaveLength(3);
    now = 30_000;
    await loop.refreshNow();
    expect(operations).toEqual([
      "local status", "connections", "optional cleanup",
      "local status", "connections", "optional cleanup",
    ]);
  });

  it("rechecks sign-in after local status before reading connections", async () => {
    const operations = [];
    let signedIn = true;
    await refreshMobileCloudData({
      refreshStatus: async () => { signedIn = false; operations.push("local status"); },
      shouldRefreshConnections: () => signedIn,
      loadConnections: async () => { operations.push("connections"); },
      refreshNotificationStatus: async () => { operations.push("notification status"); },
    });
    expect(operations).toEqual(["local status", "notification status"]);
  });

  it("bounds retry guidance and keeps the signed-in outage distinct from sign-out", () => {
    const status = { signed_in: true, retry_after_seconds: 30, message: "Cloud is busy." };
    expect(shouldAutoRefresh(status, false)).toBe(true);
    expect(cloudRetryView(status)).toEqual({
      retryAfterSeconds: 30,
      message: "Cloud is busy. Retrying in 30s.",
    });
    for (const value of [undefined, null, "30", -1, NaN, Infinity, 0]) {
      expect(cloudRetryView({ retry_after_seconds: value })).toEqual({ retryAfterSeconds: 0, message: "" });
    }
    expect(cloudRetryView({ retry_after_seconds: 90_000 }).retryAfterSeconds).toBe(86_400);
  });

  it("does not let foreground or manual refresh bypass a Cloud cooldown", async () => {
    const timers = createTimerHarness();
    let now = 0;
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: async () => { refreshCount += 1; },
      intervalMs: 10_000,
      nowFn: () => now,
      ...timers,
    });
    loop.setEnabled(true);
    loop.setRetryAfterSeconds(30);
    expect(timers.scheduled[0].delay).toBe(30_000);
    loop.setEnabled(true, { immediate: true });
    await expect(loop.refreshNow()).resolves.toBe(false);
    expect(refreshCount).toBe(0);
    now = 15_000;
    loop.setRetryAfterSeconds(15); // fresh local status does not restart a 30s wait
    expect(timers.scheduled[0].delay).toBe(15_000);
    now = 30_000;
    timers.runNext();
    await Promise.resolve();
    expect(refreshCount).toBe(1);
    expect(timers.scheduled[0].delay).toBe(10_000);
  });

  it("uses the remaining cooldown instead of adding another polling interval", async () => {
    const timers = createTimerHarness();
    let now = 0;
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: async () => { refreshCount += 1; },
      intervalMs: 10_000,
      nowFn: () => now,
      ...timers,
    });

    loop.setEnabled(true);
    loop.setRetryAfterSeconds(9);
    expect(timers.scheduled[0].delay).toBe(9_000);
    now = 8_000;
    loop.setRetryAfterSeconds(1);
    expect(timers.scheduled[0].delay).toBe(1_000);
    now = 8_998.5;
    timers.runNext();
    expect(refreshCount).toBe(0);
    expect(timers.scheduled[0].delay).toBe(2);
    now = 9_000;
    timers.runNext();
    await Promise.resolve();
    expect(refreshCount).toBe(1);
    expect(timers.scheduled).toHaveLength(1);
    expect(timers.scheduled[0].delay).toBe(10_000);
  });

  it("retries once when a local status poll observes expiry before the timer fires", async () => {
    const timers = createTimerHarness();
    let now = 0;
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: async () => {
        refreshCount += 1;
        loop.setRetryAfterSeconds(0);
      },
      intervalMs: 10_000,
      nowFn: () => now,
      ...timers,
    });

    loop.setEnabled(true);
    loop.setRetryAfterSeconds(4);
    now = 4_000;
    loop.setRetryAfterSeconds(0);
    loop.setRetryAfterSeconds(0);
    expect(timers.scheduled).toHaveLength(1);
    expect(timers.scheduled[0].delay).toBe(0);
    timers.runNext();
    await Promise.resolve();
    expect(refreshCount).toBe(1);
    expect(timers.scheduled[0].delay).toBe(10_000);
  });

  it("clears a prior account cooldown and cancels a backgrounded retry", async () => {
    const timers = createTimerHarness();
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: async () => { refreshCount += 1; },
      intervalMs: 10_000,
      nowFn: () => 0,
      ...timers,
    });
    loop.setEnabled(true);
    loop.setRetryAfterSeconds(30);
    loop.setEnabled(false);
    expect(timers.scheduled).toHaveLength(0);
    loop.setRetryAfterSeconds(0); // signed-out native status has no cooldown
    loop.setEnabled(true, { immediate: true });
    await Promise.resolve();
    expect(refreshCount).toBe(1);
  });

  it("runs only for a signed-in session on a visible page", () => {
    expect(shouldAutoRefresh({ signed_in: true }, false)).toBe(true);
    expect(shouldAutoRefresh({ signed_in: false }, false)).toBe(false);
    expect(shouldAutoRefresh({ signed_in: true }, true)).toBe(false);
    expect(shouldAutoRefresh(null, false)).toBe(false);
  });

  it("refreshes on the interval and schedules the next run after completion", async () => {
    const timers = createTimerHarness();
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: async () => {
        refreshCount += 1;
      },
      intervalMs: 10_000,
      ...timers,
    });

    loop.setEnabled(true);
    expect(timers.scheduled).toEqual([{ callback: expect.any(Function), delay: 10_000 }]);

    timers.runNext();
    await Promise.resolve();
    expect(refreshCount).toBe(1);
    expect(timers.scheduled).toHaveLength(1);
  });

  it("does not overlap an active refresh", async () => {
    const timers = createTimerHarness();
    const firstRefresh = deferred();
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: () => {
        refreshCount += 1;
        return firstRefresh.promise;
      },
      intervalMs: 10_000,
      ...timers,
    });

    loop.setEnabled(true);
    timers.runNext();
    await Promise.resolve();

    expect(refreshCount).toBe(1);
    expect(timers.scheduled).toHaveLength(0);
    await expect(loop.refreshNow()).resolves.toBe(false);
    expect(refreshCount).toBe(1);

    firstRefresh.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(timers.scheduled).toHaveLength(1);
  });

  it("cancels scheduled work when disabled", () => {
    const timers = createTimerHarness();
    const loop = createAutoRefreshLoop({
      refresh: () => {},
      intervalMs: 10_000,
      ...timers,
    });

    loop.setEnabled(true);
    expect(timers.scheduled).toHaveLength(1);
    loop.setEnabled(false);
    expect(timers.scheduled).toHaveLength(0);
  });

  it("does not reschedule when disabled during an active refresh", async () => {
    const timers = createTimerHarness();
    const activeRefresh = deferred();
    const loop = createAutoRefreshLoop({
      refresh: () => activeRefresh.promise,
      intervalMs: 10_000,
      ...timers,
    });

    loop.setEnabled(true);
    timers.runNext();
    await Promise.resolve();
    loop.setEnabled(false);
    activeRefresh.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(timers.scheduled).toHaveLength(0);
  });

  it("can refresh immediately when it becomes enabled", async () => {
    const timers = createTimerHarness();
    let refreshCount = 0;
    const loop = createAutoRefreshLoop({
      refresh: async () => {
        refreshCount += 1;
      },
      intervalMs: 10_000,
      ...timers,
    });

    loop.setEnabled(true, { immediate: true });
    await Promise.resolve();

    expect(refreshCount).toBe(1);
    expect(timers.scheduled).toHaveLength(1);
  });
});
