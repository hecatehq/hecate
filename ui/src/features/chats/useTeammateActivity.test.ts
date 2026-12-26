import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTeammateActivity } from "../../lib/api";
import type { TeammateActivityResponse } from "../../types/teammate";
import { useTeammateActivity } from "./useTeammateActivity";

vi.mock("../../lib/api", () => ({ getTeammateActivity: vi.fn() }));

const personal: TeammateActivityResponse = {
  object: "teammate_activity",
  scope: "personal",
  has_more: false,
  data: [{ teammate_id: "personal", goals: [], status: "idle" }],
};
const read = vi.mocked(getTeammateActivity);

describe("live teammate status", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    read.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  it("updates one visible scope, stops in the background and retires a timed out snapshot", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    read
      .mockResolvedValueOnce(personal)
      .mockResolvedValueOnce({ ...personal, data: [{ ...personal.data[0], status: "running" }] })
      .mockImplementation(() => new Promise(() => {}));
    const { result, unmount } = renderHook(() => useTeammateActivity(""));
    const tick = async (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await tick(0);
    expect(result.current.frame).toMatchObject({
      profiles: new Map([["personal", personal.data[0]]]),
    });
    await tick(10000);
    expect(result.current.frame).toMatchObject({
      profiles: new Map([["personal", { ...personal.data[0], status: "running" }]]),
    });
    hidden.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await tick(30000);
    expect(read).toHaveBeenCalledTimes(2);
    hidden.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(read).toHaveBeenCalledTimes(3);
    await tick(10000);
    expect(read.mock.calls[2][1].aborted).toBe(true);
    expect(result.current.frame).toBe("unavailable");
    unmount();
    await tick(60000);
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("drops late results across scopes, even when the transport ignored cancellation", async () => {
    let resolve!: (value: TeammateActivityResponse) => void;
    read
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            resolve = done;
          }),
      )
      .mockResolvedValueOnce({
        ...personal,
        scope: "project",
        project_id: "project",
        has_more: true,
        data: [],
      });
    const { result, rerender, unmount } = renderHook((id) => useTeammateActivity(id), {
      initialProps: "",
    });
    rerender("project");
    await act(async () => resolve(personal));
    expect(result.current.frame).toMatchObject({
      projectID: "project",
      partial: true,
      profiles: new Map(),
    });
    expect(read.mock.calls[0][1].aborted).toBe(true);
    unmount();
  });
  it.each([
    { ...personal, has_more: true },
    { ...personal, scope: "project" as const, project_id: "other" },
    { ...personal, data: [...personal.data, ...personal.data] },
  ])("does not mistake malformed or incomplete work for idle", async (response) => {
    read.mockResolvedValue(response);
    const { result, unmount } = renderHook(() => useTeammateActivity(""));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.frame).toBe("unavailable");
    unmount();
  });
});
