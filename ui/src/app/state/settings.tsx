// Settings slice: the server-fetched configuration snapshot the
// settings page renders against, the settings-mutation error string
// shown next to settings forms, and the transient cross-page notice
// banner (success / error toast).
//
// `notice` is a global UI concern rather than a settings concern —
// it's set after settings mutations but also after chat actions and
// other operator-driven events. Lives here because it had no better
// home and shipping a one-field "notice" slice felt heavier than
// the seam was worth; if the slice grows a second non-settings
// concern, split.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type ReactNode,
} from "react";

import { useMediaQuery } from "../../features/shared/useMediaQuery";
import { usePersistedState } from "../../lib/persistedState";
import { applyOverride, CoordinatorOverridesContext } from "./coordinators/overrides";
import type {
  BrowserEvidenceRuntimeReadiness,
  ConfiguredStateResponse,
} from "../../types/provider";

export type NoticeState = {
  kind: "success" | "error";
  message: string;
};

export type SettingsState = {
  config: ConfiguredStateResponse["data"] | null;
  error: string;
  notice: NoticeState | null;
};

export type SettingsActions = {
  setBrowserReadiness: (value: BrowserEvidenceRuntimeReadiness) => void;
  captureBrowserReadinessRevision: () => number;
  mergeConfigFromRead: (
    value: ConfiguredStateResponse["data"] | null,
    browserRevision: number,
    current: ConfiguredStateResponse["data"] | null,
  ) => ConfiguredStateResponse["data"] | null;
  setConfig: (value: ConfiguredStateResponse["data"] | null) => void;
  updateConfig: (
    updater: (
      current: ConfiguredStateResponse["data"] | null,
    ) => ConfiguredStateResponse["data"] | null,
  ) => void;
  setError: (value: string) => void;
  setNotice: (value: NoticeState | null) => void;
  dismissNotice: () => void;
  dismissNoticeIfMatching: (notice: NoticeState) => void;
};

type ThemePreference = "system" | "light" | "dark";

type SettingsContextValue = {
  theme: ThemePreference;
  setTheme: (theme: ThemePreference) => void;
  state: SettingsState;
  actions: SettingsActions;
};

type Action =
  | { type: "config/set"; value: ConfiguredStateResponse["data"] | null }
  | {
      type: "config/update";
      updater: (
        current: ConfiguredStateResponse["data"] | null,
      ) => ConfiguredStateResponse["data"] | null;
    }
  | { type: "error/set"; value: string }
  | { type: "notice/set"; value: NoticeState | null }
  | { type: "notice/dismissIfMatching"; notice: NoticeState };

const initialState: SettingsState = {
  config: null,
  error: "",
  notice: null,
};

function reducer(state: SettingsState, action: Action): SettingsState {
  switch (action.type) {
    case "config/set":
      return { ...state, config: action.value };
    case "config/update":
      return { ...state, config: action.updater(state.config) };
    case "error/set":
      return { ...state, error: action.value };
    case "notice/set":
      return { ...state, notice: action.value };
    case "notice/dismissIfMatching":
      return state.notice === action.notice ? { ...state, notice: null } : state;
  }
}

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({
  children,
  initialState: seededState,
}: {
  children: ReactNode;
  initialState?: Partial<SettingsState>;
}) {
  // Keep the existing per-device preference in sync with the pre-paint
  // script in index.html. An absent key follows the system, including live changes.
  const [theme, setTheme] = usePersistedState<ThemePreference>(
    "hecate.theme",
    (raw) => (raw === "light" || raw === "dark" ? raw : null),
    "system",
    { shouldRemove: (value) => value === "system" },
  );
  const prefersLight = useMediaQuery("(prefers-color-scheme: light)");
  const resolvedTheme = theme === "system" ? (prefersLight ? "light" : "dark") : theme;
  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  const [state, dispatch] = useReducer(
    reducer,
    seededState ? { ...initialState, ...seededState } : initialState,
  );
  const browserReadiness = useRef({
    revision: 0,
    value: seededState?.config?.browser_evidence,
  });
  const setBrowserReadiness = useCallback((value: BrowserEvidenceRuntimeReadiness) => {
    browserReadiness.current = { revision: browserReadiness.current.revision + 1, value };
    dispatch({
      type: "config/update",
      updater: (current) => (current ? { ...current, browser_evidence: value } : current),
    });
  }, []);
  const captureBrowserReadinessRevision = useCallback(() => browserReadiness.current.revision, []);
  const mergeConfigFromRead = useCallback(
    (
      value: ConfiguredStateResponse["data"] | null,
      browserRevision: number,
      current: ConfiguredStateResponse["data"] | null,
    ) => {
      // A dashboard started before browser setup settled must not restore its old
      // readiness. The rest of its settings snapshot can still be refreshed.
      if (!value || browserReadiness.current.revision === browserRevision) return value;
      return {
        ...value,
        browser_evidence: current ? current.browser_evidence : browserReadiness.current.value,
      };
    },
    [],
  );

  const setConfig = useCallback((value: ConfiguredStateResponse["data"] | null) => {
    dispatch({ type: "config/set", value });
  }, []);
  const updateConfig = useCallback(
    (
      updater: (
        current: ConfiguredStateResponse["data"] | null,
      ) => ConfiguredStateResponse["data"] | null,
    ) => {
      dispatch({ type: "config/update", updater });
    },
    [],
  );
  const setError = useCallback((value: string) => {
    dispatch({ type: "error/set", value });
  }, []);
  const setNotice = useCallback((value: NoticeState | null) => {
    dispatch({ type: "notice/set", value });
  }, []);
  const dismissNotice = useCallback(() => {
    dispatch({ type: "notice/set", value: null });
  }, []);
  const dismissNoticeIfMatching = useCallback((notice: NoticeState) => {
    dispatch({ type: "notice/dismissIfMatching", notice });
  }, []);

  const actions = useMemo<SettingsActions>(
    () => ({
      setBrowserReadiness,
      captureBrowserReadinessRevision,
      mergeConfigFromRead,
      setConfig,
      updateConfig,
      setError,
      setNotice,
      dismissNotice,
      dismissNoticeIfMatching,
    }),
    [
      setBrowserReadiness,
      captureBrowserReadinessRevision,
      mergeConfigFromRead,
      setConfig,
      updateConfig,
      setError,
      setNotice,
      dismissNotice,
      dismissNoticeIfMatching,
    ],
  );
  const value = useMemo(
    () => ({ state, actions, theme, setTheme }),
    [state, actions, theme, setTheme],
  );

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings(): SettingsContextValue {
  const ctx = useContext(SettingsContext);
  if (!ctx) {
    throw new Error("useSettings must be used inside a <SettingsProvider>");
  }
  const overrides = useContext(CoordinatorOverridesContext);
  return { ...ctx, actions: applyOverride(ctx.actions, overrides?.settingsSlice) };
}
