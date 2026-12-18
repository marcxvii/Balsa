import { create } from "zustand";
import { api } from "./api";
import type {
  CommitDetail,
  CommitFile,
  CommitInfo,
  DiffNavInfo,
  DiffResult,
  DirEntryInfo,
  GitBranches,
  GitStatus,
  PackageInfo,
  RepoSnapshot,
  SearchResult,
  SearchPopupState,
  ShellInfo,
  TsCheckResult,
} from "../types";

export type SidebarView = "files" | "search" | "git" | "scripts";
export type BottomTab = "terminal" | "problems" | "output" | "log";
export const THEMES = [
  { id: "claude", label: "Claude", hint: "暖米纸质 · 陶土橙" },
  { id: "light", label: "浅色", hint: "清爽高亮" },
  { id: "dark", label: "深色", hint: "低光深色" },
] as const;
export type Theme = (typeof THEMES)[number]["id"];
export type PullMode = "merge" | "rebase";

export interface PushDialogState {
  open: boolean;
  mode: "push" | "commit-push";
  loading: boolean;
  error: string | null;
  commits: CommitInfo[];
  files: CommitFile[];
  branch: string;
  remote: string;
  targetBranch: string;
  previewBeforePush: boolean;
}

export const closedPushDialog: PushDialogState = {
  open: false,
  mode: "push",
  loading: false,
  error: null,
  commits: [],
  files: [],
  branch: "",
  remote: "",
  targetBranch: "",
  previewBeforePush: true,
};

export type Eol = "lf" | "crlf";

export interface EditorTab {
  id: string;
  kind: "file" | "diff";
  path: string;
  title: string;
  content: string;
  savedContent: string;
  dirty: boolean;
  mtime: number;
  editMode: boolean;
  preview: boolean;
  rev: number;
  loading: boolean;
  error: string | null;
  externalChange: boolean;
  externalContent: string | null;
  externalEol: Eol | null;
  externalBom: boolean | null;
  externalMtime: number | null;
  bom: boolean;
  eol: Eol;
  diff: DiffResult | null;
  diffNav?: DiffNavInfo | null;
  jumpLine: number | null;
  jumpColumn: number | null;
  jumpSeq: number;
}

export interface TerminalTabMeta {
  id: string;
  title: string;
  cwd: string;
  shellLabel: string;
  exited: boolean;
  exitCode: number | null;
}

export interface ToastMsg {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
}

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

export type ConflictStep = "choose" | "confirm-remote" | "confirm-local" | "lease-rejected";

export interface ConflictState {
  open: boolean;
  reason: "pull" | "push" | "existing" | "other";
  files: string[];
  message: string;
  detail: string;
  step: ConflictStep;
  busy: boolean;
  busyLabel: string;
  resultOutput: string | null;
  resultOk: boolean | null;
  snapshot: RepoSnapshot | null;
  expectedRemoteSha: string | null;
}

export interface GitOutputState {
  title: string;
  ok: boolean;
  output: string;
  time: string;
}

export interface CursorPos {
  line: number;
  column: number;
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage failures
  }
}

function loadTheme(): Theme {
  try {
    const t = localStorage.getItem("balsa.theme");
    if (THEMES.some((item) => item.id === t)) return t as Theme;
  } catch {
    // ignore
  }
  return "claude";
}

const layout = loadJson("balsa.layout", { sidebarWidth: 280, bottomHeight: 230, bottomVisible: true });
const savedSettings = loadJson("balsa.settings", {
  pullMode: "merge" as PullMode,
  tsAuto: true,
  scriptsSort: "definition" as "definition" | "alphabetical",
  pmOverrides: {} as Record<string, string>,
  editorFontSize: 13,
  wordWrap: false,
});
const savedRecent = loadJson<string[]>("balsa.recent", []);
const savedFavorites = loadJson<string[]>("balsa.favorites", []);
function syncJumpList(projects: string[]) {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  void api.syncJumpList(projects).catch((e) => console.warn("同步任务栏跳转列表失败", e));
}
export function normalizeFavoritePath(raw: string): string {
  const trimmed = raw.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!trimmed) return "";
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed;
}

export function refreshJumpList() {
  syncJumpList(getState().favoriteProjects);
}
const savedShell = (() => {
  try {
    return localStorage.getItem("balsa.shell") || null;
  } catch {
    return null;
  }
})();

export function persistSettings(s: AppState) {
  saveJson("balsa.settings", {
    pullMode: s.pullMode,
    tsAuto: s.tsAuto,
    scriptsSort: s.scriptsSort,
    pmOverrides: s.pmOverrides,
    editorFontSize: s.editorFontSize,
    wordWrap: s.wordWrap,
  });
}

export const emptyGitOutput: GitOutputState = { title: "", ok: true, output: "", time: "" };

export const closedConflict: ConflictState = {
  open: false,
  reason: "other",
  files: [],
  message: "",
  detail: "",
  step: "choose",
  busy: false,
  busyLabel: "",
  resultOutput: null,
  resultOk: null,
  snapshot: null,
  expectedRemoteSha: null,
};

let toastSeq = 0;
let tabSeq = 0;
export function nextTabId(prefix: string): string {
  tabSeq += 1;
  return `${prefix}:${Date.now().toString(36)}:${tabSeq}`;
}

export interface AppState {
  // project
  projectRoot: string | null;
  projectName: string;
  recentProjects: string[];
  favoriteProjects: string[];

  // layout / ui
  theme: Theme;
  sidebarView: SidebarView;
  sidebarHidden: boolean;
  sidebarWidth: number;
  bottomVisible: boolean;
  bottomHeight: number;
  bottomTab: BottomTab;
  settingsOpen: boolean;
  editorFontSize: number;
  wordWrap: boolean;

  // explorer
  dirCache: Record<string, DirEntryInfo[]>;
  expandedDirs: Record<string, boolean>;
  fileList: string[];
  fileListLoaded: boolean;

  // editor tabs
  tabs: EditorTab[];
  activeTabId: string | null;
  cursor: CursorPos;

  // quick open
  quickOpen: boolean;
  searchPopup: SearchPopupState;

  // search
  searchQuery: string;
  searchRegex: boolean;
  searchCaseSensitive: boolean;
  searchInclude: string;
  searchExclude: string;
  searchOpenOnly: boolean;
  searchResult: SearchResult | null;
  searchLoading: boolean;
  searchError: string | null;

  // git commit panel
  gitStatus: GitStatus | null;
  gitLoading: boolean;
  gitBusy: string | null;
  gitUnselected: Record<string, boolean>;
  commitMessage: string;
  amend: boolean;
  commitPanelFocusSeq: number;
  branchMenuOpen: boolean;
  branchMenuCreating: boolean;
  pullMode: PullMode;
  gitOutput: GitOutputState;
  pushDialog: PushDialogState;

  // git log (bottom tool window)
  logTabOpen: boolean;
  logCommits: CommitInfo[];
  logBranches: GitBranches;
  logBranch: string;
  logSearch: string;
  logAuthor: string;
  logLoading: boolean;
  logHasMore: boolean;
  logDetail: CommitDetail | null;
  logDetailLoading: boolean;
  logDetailHash: string | null;
  logRequestSeq: number;

  // packages / scripts
  packages: PackageInfo[];
  packagesLoading: boolean;
  pmOverrides: Record<string, string>;
  scriptsFilter: string;
  scriptsSort: "definition" | "alphabetical";

  // tsc
  tsResult: TsCheckResult | null;
  tsChecking: boolean;
  tsAuto: boolean;
  tsError: string | null;

  // terminals
  shells: ShellInfo[];
  selectedShell: string | null;
  terminals: TerminalTabMeta[];
  activeTerminalId: string | null;

  // overlays
  conflict: ConflictState;
  confirm: ConfirmRequest | null;
  toasts: ToastMsg[];

  // generic partial update
  patch: (partial: Partial<AppState>) => void;

  // theme
  setTheme: (theme: Theme) => void;

  // recent
  addRecent: (root: string) => void;
  removeRecent: (root: string) => void;

  // favorites
  addFavorite: (root: string) => void;
  removeFavorite: (root: string) => void;

  // tabs
  addTab: (tab: EditorTab) => void;
  activateTab: (id: string) => void;
  patchTab: (id: string, partial: Partial<EditorTab>) => void;
  closeTabState: (id: string) => void;

  // toasts / confirm
  toast: (text: string, kind?: ToastMsg["kind"]) => void;
  dismissToast: (id: number) => void;
  confirmAction: (opts: { title: string; message: string; confirmLabel?: string; danger?: boolean }) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;

  // git selection helpers
  toggleGitUnselected: (path: string) => void;
  setGitUnselectedMany: (paths: string[], unselected: boolean) => void;
  setAllGitUnselected: (unselected: boolean) => void;

  // settings
  setPullMode: (mode: PullMode) => void;
  setTsAuto: (value: boolean) => void;
  setScriptsSort: (value: "definition" | "alphabetical") => void;
  setPmOverride: (dir: string, pm: string | null) => void;
  setSelectedShell: (path: string | null) => void;
  setEditorFontSize: (size: number) => void;
  setWordWrap: (value: boolean) => void;

  // layout persistence
  persistLayout: () => void;
}

export const useApp = create<AppState>((set, get) => ({
  projectRoot: null,
  projectName: "",
  recentProjects: Array.isArray(savedRecent) ? savedRecent : [],
  favoriteProjects: Array.isArray(savedFavorites) ? savedFavorites : [],

  theme: loadTheme(),
  sidebarView: "files",
  sidebarHidden: false,
  sidebarWidth: Math.min(640, Math.max(220, Number(layout.sidebarWidth) || 310)),
  bottomVisible: layout.bottomVisible !== false,
  bottomHeight: Math.min(720, Math.max(120, Number(layout.bottomHeight) || 230)),
  bottomTab: "terminal",
  settingsOpen: false,
  editorFontSize: Math.min(24, Math.max(10, Number(savedSettings.editorFontSize) || 13)),
  wordWrap: savedSettings.wordWrap === true,

  dirCache: {},
  expandedDirs: {},
  fileList: [],
  fileListLoaded: false,

  tabs: [],
  activeTabId: null,
  cursor: { line: 1, column: 1 },

  quickOpen: false,
  searchPopup: { open: false, replace: false },

  searchQuery: "",
  searchRegex: false,
  searchCaseSensitive: false,
  searchInclude: "",
  searchExclude: "",
  searchOpenOnly: false,
  searchResult: null,
  searchLoading: false,
  searchError: null,

  gitStatus: null,
  gitLoading: false,
  gitBusy: null,
  gitUnselected: {},
  commitMessage: "",
  amend: false,
  commitPanelFocusSeq: 0,
  branchMenuOpen: false,
  branchMenuCreating: false,
  pullMode: savedSettings.pullMode === "rebase" ? "rebase" : "merge",
  gitOutput: emptyGitOutput,
  pushDialog: { ...closedPushDialog },

  logTabOpen: false,
  logCommits: [],
  logBranches: { current: null, branches: [] },
  logBranch: "",
  logSearch: "",
  logAuthor: "",
  logLoading: false,
  logHasMore: false,
  logDetail: null,
  logDetailLoading: false,
  logDetailHash: null,
  logRequestSeq: 0,

  packages: [],
  packagesLoading: false,
  pmOverrides: savedSettings.pmOverrides && typeof savedSettings.pmOverrides === "object" ? savedSettings.pmOverrides : {},
  scriptsFilter: "",
  scriptsSort: savedSettings.scriptsSort === "alphabetical" ? "alphabetical" : "definition",

  tsResult: null,
  tsChecking: false,
  tsAuto: savedSettings.tsAuto !== false,
  tsError: null,

  shells: [],
  selectedShell: savedShell,
  terminals: [],
  activeTerminalId: null,

  conflict: closedConflict,
  confirm: null,
  toasts: [],

  patch: (partial) => set(partial),

  setTheme: (theme) => {
    try {
      localStorage.setItem("balsa.theme", theme);
    } catch {
      // ignore
    }
    document.documentElement.dataset.theme = theme;
    set({ theme });
  },

  addRecent: (root) => {
    const list = [root, ...get().recentProjects.filter((p) => p !== root)].slice(0, 10);
    saveJson("balsa.recent", list);
    set({ recentProjects: list });
  },

  removeRecent: (root) => {
    const list = get().recentProjects.filter((p) => p !== root);
    saveJson("balsa.recent", list);
    set({ recentProjects: list });
  },

  addFavorite: (raw) => {
    const root = normalizeFavoritePath(raw);
    if (!root) return;
    const list = [root, ...get().favoriteProjects.filter((p) => p !== root)];
    saveJson("balsa.favorites", list);
    set({ favoriteProjects: list });
    syncJumpList(list);
  },

  removeFavorite: (raw) => {
    const root = normalizeFavoritePath(raw);
    const list = get().favoriteProjects.filter((p) => normalizeFavoritePath(p) !== root);
    saveJson("balsa.favorites", list);
    set({ favoriteProjects: list });
    syncJumpList(list);
  },

  addTab: (tab) => set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id })),

  activateTab: (id) => set((s) => (s.tabs.some((t) => t.id === id) ? { activeTabId: id } : {})),

  patchTab: (id, partial) =>
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...partial } : t)) })),

  closeTabState: (id) =>
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx === -1) return {};
      const tabs = s.tabs.filter((t) => t.id !== id);
      let activeTabId = s.activeTabId;
      if (s.activeTabId === id) {
        const next = tabs[idx] ?? tabs[idx - 1] ?? null;
        activeTabId = next ? next.id : null;
      }
      return { tabs, activeTabId };
    }),

  toast: (text, kind = "info") => {
    toastSeq += 1;
    const id = toastSeq;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, text }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, kind === "error" ? 6000 : 3200);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  confirmAction: ({ title, message, confirmLabel = "确认", danger = false }) =>
    new Promise<boolean>((resolve) => {
      set({ confirm: { title, message, confirmLabel, danger, resolve } });
    }),

  resolveConfirm: (ok) => {
    const c = get().confirm;
    set({ confirm: null });
    c?.resolve(ok);
  },

  toggleGitUnselected: (path) =>
    set((s) => {
      const next = { ...s.gitUnselected };
      if (next[path]) delete next[path];
      else next[path] = true;
      return { gitUnselected: next };
    }),

  setGitUnselectedMany: (paths, unselected) =>
    set((s) => {
      const next = { ...s.gitUnselected };
      for (const p of paths) {
        if (unselected) next[p] = true;
        else delete next[p];
      }
      return { gitUnselected: next };
    }),

  setAllGitUnselected: (unselected) =>
    set((s) => {
      if (!unselected) return { gitUnselected: {} };
      const next: Record<string, boolean> = {};
      for (const f of s.gitStatus?.files ?? []) next[f.path] = true;
      return { gitUnselected: next };
    }),

  setPullMode: (mode) => {
    set({ pullMode: mode });
    persistSettings(get());
  },

  setTsAuto: (value) => {
    set({ tsAuto: value });
    persistSettings(get());
  },

  setScriptsSort: (value) => {
    set({ scriptsSort: value });
    persistSettings(get());
  },

  setPmOverride: (dir, pm) => {
    const next = { ...get().pmOverrides };
    if (pm) next[dir] = pm;
    else delete next[dir];
    set({ pmOverrides: next });
    persistSettings(get());
  },

  setSelectedShell: (path) => {
    try {
      if (path) localStorage.setItem("balsa.shell", path);
      else localStorage.removeItem("balsa.shell");
    } catch {
      // ignore
    }
    set({ selectedShell: path });
  },

  setEditorFontSize: (size) => {
    const clamped = Math.min(24, Math.max(10, Math.round(size)));
    set({ editorFontSize: clamped });
    persistSettings(get());
  },

  setWordWrap: (value) => {
    set({ wordWrap: value });
    persistSettings(get());
  },

  persistLayout: () => {
    const s = get();
    saveJson("balsa.layout", {
      sidebarWidth: s.sidebarWidth,
      bottomHeight: s.bottomHeight,
      bottomVisible: s.bottomVisible,
    });
  },
}));

export function getState(): AppState {
  return useApp.getState();
}
