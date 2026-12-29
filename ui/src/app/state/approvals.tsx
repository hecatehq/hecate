// Approvals slice: pending agent-chat approval banners + grant
// list. Owns four state fields plus an internal mutation-version
// ref that protects the catch-up GET against races with the SSE
// stream and optimistic local actions.
//
// State map invariant: `pendingBySessionID` is replaced (never
// mutated in place) on update; React reference equality is the
// re-render trigger. Empty arrays are deleted from the map so
// `.get(sessionID)?.length` reads as "no pending banner" without
// a separate empty-vs-missing branch.
//
// Race protection: each live mutator (upsert, remove, invalidate)
// bumps a per-session version counter in a ref. `refetchPending` snapshots
// the version before its request and compares after; a mismatch
// means a live SSE update or optimistic local action landed
// during the catch-up, so we ignore the stale GET rather than
// clobbering newer state.
//
// Cross-slice concerns: action requests can fail; the slice
// returns discriminated Results so callers route success / error
// to the global `notice` banner without the slice importing it.

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";

import { applyOverride, CoordinatorOverridesContext } from "./coordinators/overrides";
import {
  type ChatGrantFilter,
  cancelChatApproval as cancelChatApprovalRequest,
  deleteChatGrant as deleteChatGrantRequest,
  getChatApproval as getChatApprovalRequest,
  listChatApprovals as listChatApprovalsRequest,
  listChatGrants as listChatGrantsRequest,
  type ResolveChatApprovalPayload,
  resolveChatApproval as resolveChatApprovalRequest,
} from "../../lib/api";
import { approvalRecordToPending } from "../runtimeConsoleChatHelpers";
import type { ChatApprovalRecord, ChatGrantRecord, PendingAgentApproval } from "../../types/chat";

export type ApprovalsState = {
  pendingBySessionID: Map<string, PendingAgentApproval[]>;
  grants: ChatGrantRecord[];
  grantsLoading: boolean;
  grantsError: string;
};

export type ApprovalActionResult = { ok: true } | { ok: false; error: string };
export type GetApprovalResult =
  | { ok: true; record: ChatApprovalRecord }
  | { ok: false; error: string };

export type ApprovalsActions = {
  // Mutation API — called from the SSE stream handler + the
  // session-select catch-up. Synchronous; no cross-cut.
  setPendingForSession: (sessionID: string, rows: PendingAgentApproval[]) => void;
  upsertPending: (event: PendingAgentApproval) => void;
  removePending: (sessionID: string, approvalID: string) => void;
  invalidatePendingForSession: (sessionID: string) => void;
  refetchPending: (
    sessionID: string,
    isCurrent?: () => boolean,
    onSnapshot?: (rows: PendingAgentApproval[]) => void,
  ) => Promise<void>;
  // Request API — return Results so callers can wire notice/UI
  // feedback without the slice importing them.
  getApproval: (sessionID: string, approvalID: string) => Promise<GetApprovalResult>;
  resolveApproval: (
    sessionID: string,
    approvalID: string,
    decision: ResolveChatApprovalPayload,
  ) => Promise<ApprovalActionResult>;
  cancelApproval: (sessionID: string, approvalID: string) => Promise<ApprovalActionResult>;
  // Grants — error state lives inside the slice (grantsError)
  // because Connections renders it inline; no Result needed for
  // loadGrants.
  loadGrants: (filter?: ChatGrantFilter) => Promise<void>;
  deleteGrant: (grantID: string) => Promise<ApprovalActionResult>;
};

type ApprovalsContextValue = {
  state: ApprovalsState;
  actions: ApprovalsActions;
};

type Action =
  | { type: "pending/setForSession"; sessionID: string; rows: PendingAgentApproval[] }
  | { type: "pending/upsert"; event: PendingAgentApproval }
  | { type: "pending/remove"; sessionID: string; approvalID: string }
  | { type: "grants/loadStart" }
  | { type: "grants/loaded"; rows: ChatGrantRecord[] }
  | { type: "grants/loadFailed"; error: string }
  | { type: "grants/removed"; grantID: string };

const initialState: ApprovalsState = {
  pendingBySessionID: new Map(),
  grants: [],
  grantsLoading: false,
  grantsError: "",
};

function reducer(state: ApprovalsState, action: Action): ApprovalsState {
  switch (action.type) {
    case "pending/setForSession": {
      const next = new Map(state.pendingBySessionID);
      if (action.rows.length === 0) {
        next.delete(action.sessionID);
      } else {
        next.set(action.sessionID, action.rows);
      }
      return { ...state, pendingBySessionID: next };
    }
    case "pending/upsert": {
      const next = new Map(state.pendingBySessionID);
      const existing = next.get(action.event.session_id) ?? [];
      const filtered = existing.filter((row) => row.approval_id !== action.event.approval_id);
      filtered.push(action.event);
      next.set(action.event.session_id, filtered);
      return { ...state, pendingBySessionID: next };
    }
    case "pending/remove": {
      const existing = state.pendingBySessionID.get(action.sessionID);
      if (!existing) return state;
      const filtered = existing.filter((row) => row.approval_id !== action.approvalID);
      if (filtered.length === existing.length) return state;
      const next = new Map(state.pendingBySessionID);
      if (filtered.length === 0) {
        next.delete(action.sessionID);
      } else {
        next.set(action.sessionID, filtered);
      }
      return { ...state, pendingBySessionID: next };
    }
    case "grants/loadStart":
      return { ...state, grantsLoading: true, grantsError: "" };
    case "grants/loaded":
      return { ...state, grants: action.rows, grantsLoading: false };
    case "grants/loadFailed":
      return { ...state, grantsLoading: false, grantsError: action.error };
    case "grants/removed":
      return {
        ...state,
        grants: state.grants.filter((grant) => grant.id !== action.grantID),
      };
  }
}

const ApprovalsContext = createContext<ApprovalsContextValue | null>(null);

export function ApprovalsProvider({
  children,
  initialState: seededState,
}: {
  children: ReactNode;
  initialState?: Partial<ApprovalsState>;
}) {
  const [state, dispatch] = useReducer(
    reducer,
    seededState ? { ...initialState, ...seededState } : initialState,
  );
  // Per-session mutation version. Lives outside the reducer
  // because every live mutation needs to bump it synchronously
  // before refetchPending captures the "before" snapshot; folding
  // it into a useReducer action would mean a separate render
  // pass between the bump and the read.
  const versionBySessionID = useRef<Map<string, number>>(new Map());

  const bumpVersion = useCallback((sessionID: string) => {
    const current = versionBySessionID.current.get(sessionID) ?? 0;
    versionBySessionID.current.set(sessionID, current + 1);
  }, []);

  const setPendingForSession = useCallback((sessionID: string, rows: PendingAgentApproval[]) => {
    dispatch({ type: "pending/setForSession", sessionID, rows });
  }, []);

  const upsertPending = useCallback(
    (event: PendingAgentApproval) => {
      bumpVersion(event.session_id);
      dispatch({ type: "pending/upsert", event });
    },
    [bumpVersion],
  );

  const removePending = useCallback(
    (sessionID: string, approvalID: string) => {
      bumpVersion(sessionID);
      dispatch({ type: "pending/remove", sessionID, approvalID });
    },
    [bumpVersion],
  );

  const invalidatePendingForSession = useCallback(
    (sessionID: string) => {
      if (!sessionID) return;
      // Stop is authoritative for actionability: clear every pending
      // control synchronously and bump the version before any follow-up
      // read can observe or restore the pre-Stop cache.
      bumpVersion(sessionID);
      dispatch({ type: "pending/setForSession", sessionID, rows: [] });
    },
    [bumpVersion],
  );

  const refetchPending = useCallback(
    async (
      sessionID: string,
      isCurrent: () => boolean = () => true,
      onSnapshot?: (rows: PendingAgentApproval[]) => void,
    ) => {
      if (!sessionID || !isCurrent()) return;
      const startedAtVersion = versionBySessionID.current.get(sessionID) ?? 0;
      try {
        const result = await listChatApprovalsRequest(sessionID, "pending");
        const currentVersion = versionBySessionID.current.get(sessionID) ?? 0;
        if (currentVersion !== startedAtVersion || !isCurrent()) {
          // A live SSE update, optimistic local action, or a newer
          // cancellation epoch landed during this catch-up. Ignore the
          // stale GET rather than restoring controls that no longer own
          // the session lifecycle.
          return;
        }
        const rows = (result.data ?? [])
          .filter((row) => row.session_id === sessionID && row.status === "pending")
          .map(approvalRecordToPending);
        dispatch({ type: "pending/setForSession", sessionID, rows });
        onSnapshot?.(rows);
      } catch {
        // Banner is best-effort; failure here just means the
        // operator doesn't see the catch-up state until the next
        // reconnect.
      }
    },
    [],
  );

  const getApproval = useCallback(
    async (sessionID: string, approvalID: string): Promise<GetApprovalResult> => {
      try {
        const payload = await getChatApprovalRequest(sessionID, approvalID);
        return { ok: true, record: payload.data };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "Failed to load approval.",
        };
      }
    },
    [],
  );

  const resolveApproval = useCallback(
    async (
      sessionID: string,
      approvalID: string,
      decision: ResolveChatApprovalPayload,
    ): Promise<ApprovalActionResult> => {
      try {
        await resolveChatApprovalRequest(sessionID, approvalID, decision);
        // Optimistic removal: the SSE `approval.resolved` event will
        // also fire and remove the row, but updating immediately
        // keeps the banner snappy when the operator closes the modal.
        bumpVersion(sessionID);
        dispatch({ type: "pending/remove", sessionID, approvalID });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "Failed to resolve approval.",
        };
      }
    },
    [bumpVersion],
  );

  const cancelApproval = useCallback(
    async (sessionID: string, approvalID: string): Promise<ApprovalActionResult> => {
      try {
        await cancelChatApprovalRequest(sessionID, approvalID);
        bumpVersion(sessionID);
        dispatch({ type: "pending/remove", sessionID, approvalID });
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : "Failed to cancel approval.",
        };
      }
    },
    [bumpVersion],
  );

  const loadGrants = useCallback(async (filter: ChatGrantFilter = {}): Promise<void> => {
    dispatch({ type: "grants/loadStart" });
    try {
      const payload = await listChatGrantsRequest(filter);
      dispatch({ type: "grants/loaded", rows: payload.data ?? [] });
    } catch (error) {
      const msg = error instanceof Error ? error.message : "failed to load grants";
      dispatch({ type: "grants/loadFailed", error: msg });
    }
  }, []);

  const deleteGrant = useCallback(async (grantID: string): Promise<ApprovalActionResult> => {
    try {
      await deleteChatGrantRequest(grantID);
      dispatch({ type: "grants/removed", grantID });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Failed to revoke grant.",
      };
    }
  }, []);

  const actions = useMemo<ApprovalsActions>(
    () => ({
      setPendingForSession,
      upsertPending,
      removePending,
      invalidatePendingForSession,
      refetchPending,
      getApproval,
      resolveApproval,
      cancelApproval,
      loadGrants,
      deleteGrant,
    }),
    [
      setPendingForSession,
      upsertPending,
      removePending,
      invalidatePendingForSession,
      refetchPending,
      getApproval,
      resolveApproval,
      cancelApproval,
      loadGrants,
      deleteGrant,
    ],
  );

  const value = useMemo(() => ({ state, actions }), [state, actions]);

  return <ApprovalsContext.Provider value={value}>{children}</ApprovalsContext.Provider>;
}

export function useApprovals(): ApprovalsContextValue {
  const ctx = useContext(ApprovalsContext);
  if (!ctx) {
    throw new Error("useApprovals must be used inside an <ApprovalsProvider>");
  }
  const overrides = useContext(CoordinatorOverridesContext);
  return { state: ctx.state, actions: applyOverride(ctx.actions, overrides?.approvalsSlice) };
}
