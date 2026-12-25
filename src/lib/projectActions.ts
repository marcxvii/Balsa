import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { api } from "./api";
import { clearEditorCache } from "./cm";
import { basename, cancelAllAutoSaves, normalizePath, reloadOpenTabsFromDisk, reloadTabFromDisk, scheduleTreeRefresh } from "./fileActions";
import { invalidateGitRequests, resetGitState, scheduleGitRefresh, scheduleLogRefresh } from "./gitActions";
import { invalidatePackageRequests, refreshPackages } from "./packagesActions";
import { terminalManager } from "./terminals";
import { cancelTsc, runTscCheck, scheduleTscCheck, shouldRerunTscForPath } from "./tscActions";
import { getState } from "./store";

let fsUnlisten: UnlistenFn | null = null;
let fsListening = false;
let fsStartPromise: Promise<void> | null = null;

function toRel(root: string, absOrRel: string): string | null {
  const slashPath = absOrRel.replace(/\\/g, "/");
  const isAbsolute = slashPath.startsWith("/") || /^[A-Za-z]:/.test(slashPath) || slashPath.startsWith("//");
  if (!isAbsolute) {
    const rel = slashPath.replace(/^(\.\/)+/, "").replace(/^\/+/, "");
    return rel;
  }
  const nr = normalizePath(root);
  const na = normalizePath(slashPath);
  if (na === nr) return "";
  if (na.startsWith(nr + "/")) {
    const rootNorm = root.replace(/\\/g, "/").replace(/\/+$/, "");
    return slashPath.slice(rootNorm.length + 1);
  }
  return null;
}

function normalizeRoot(rawRoot: string): string {
  const trimmed = rawRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!trimmed) return rawRoot;
  // "D:" is drive-relative on Windows; keep the slash for drive roots.
  return /^[A-Za-z]:$/.test(trimmed) ? `${trimmed}/` : trimmed;
}

export async function openProject(rawRoot: string): Promise<void> {
  const root = normalizeRoot(rawRoot);
  if (!root) return;
  try {
    await api.listDir(root, "");
  } catch (e) {
    getState().toast(`无法打开项目目录: ${e}`, "error");
    return;
  }
  if (getState().projectRoot && normalizePath(getState().projectRoot!) === normalizePath(root)) {
    return;
  }
  try {
    if (await api.focusProjectWindow(root)) return;
  } catch {
    // fall through to open in this window
  }
  if (getState().projectRoot) closeProject();

  clearEditorCache();
  cancelTsc();
  resetGitState();
  invalidatePackageRequests();
  getState().patch({
    projectRoot: root,
    projectName: basename(root) || root,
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
    searchResult: null,
    searchLoading: false,
    searchError: null,
    tsResult: null,
    tsChecking: false,
    tsError: null,
    packages: [],
    packagesLoading: false,
    bottomVisible: false,
    bottomTab: "terminal",
  });
  getState().addRecent(root);
  void api.registerWindowProject(root).catch(() => undefined);

  try {
    const entries = await api.listDir(root, "");
    if (getState().projectRoot === root) {
      getState().patch({ dirCache: { ...getState().dirCache, "": entries } });
    }
  } catch (e) {
    if (getState().projectRoot === root) getState().toast(`读取目录失败: ${e}`, "error");
  }

  void api.watchProject(root).catch((e) => {
    if (getState().projectRoot === root) getState().toast(`文件监听启动失败: ${e}`, "error");
  });
  void ensureFsListener();
  void refreshPackages();
  void scheduleGitRefresh(30);
  void loadShells();
  if (getState().tsAuto) void runTscCheck();
}

export async function openProjectInNewWindow(
  rawRoot: string,
  filePath: string | null = null,
): Promise<boolean> {
  const root = normalizeRoot(rawRoot);
  if (!root) return false;
  try {
    await api.openProjectWindow(root, filePath);
    return true;
  } catch (e) {
    getState().toast(`打开新窗口失败: ${e}`, "error");
    return false;
  }
}

export async function openFavoriteProject(rawRoot: string): Promise<void> {
  const root = normalizeRoot(rawRoot);
  if (!root) return;
  const current = getState().projectRoot;
  if (!current) {
    await openProject(root);
    return;
  }
  if (normalizePath(current) === normalizePath(root)) return;
  await openProjectInNewWindow(root);
}

let pendingWindowProject: Promise<string | null> | null = null;
let pendingWindowProjectHandled = false;

export async function openPendingWindowProject(): Promise<void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  if (!pendingWindowProject) {
    pendingWindowProject = api.takeWindowProject().catch(() => null);
  }
  const root = await pendingWindowProject;
  if (!root || pendingWindowProjectHandled) return;
  pendingWindowProjectHandled = true;
  await openProject(root);
}

export function closeProject(): void {
  void api.unregisterWindowProject().catch(() => undefined);
  cancelAllAutoSaves();
  terminalManager.disposeAll();
  void api.unwatchProject().catch(() => undefined);
  cancelTsc();
  invalidateGitRequests();
  resetGitState();
  invalidatePackageRequests();
  clearEditorCache();
  getState().patch({
    projectRoot: null,
    projectName: "",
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
    searchResult: null,
    searchLoading: false,
    searchError: null,
    packages: [],
    packagesLoading: false,
    tsResult: null,
    tsChecking: false,
    tsError: null,
    terminals: [],
    activeTerminalId: null,
  });
}

export async function loadShells(): Promise<void> {
  try {
    const shells = await api.ptyListShells();
    getState().patch({ shells });
  } catch {
    // shell list is optional; backend falls back to default shell
  }
}

export async function refreshPackagesNow(): Promise<void> {
  await refreshPackages();
}

function handleFsChanged(payload: { paths?: string[]; git?: boolean }): void {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  const rels: string[] = [];
  for (const abs of payload.paths ?? []) {
    const rel = toRel(root, abs);
    if (rel === null || rel === "") continue;
    if (rel === ".git" || rel.startsWith(".git/")) continue;
    rels.push(rel);
  }

  let pkgChanged = false;
  let tscRelevant = false;
  const reloadIds: string[] = [];
  const tabs = getState().tabs;
  const seen = new Set<string>();
  for (const rel of rels) {
    if (basename(rel) === "package.json") pkgChanged = true;
    if (shouldRerunTscForPath(rel)) tscRelevant = true;
    const normRel = normalizePath(rel);
    for (const t of tabs) {
      if (t.kind !== "file" || seen.has(t.id)) continue;
      if (normalizePath(t.path) === normRel) {
        seen.add(t.id);
        reloadIds.push(t.id);
      }
    }
  }

  if (rels.length > 0) scheduleTreeRefresh();
  if (pkgChanged) void refreshPackages();
  if (tscRelevant && getState().tsAuto) scheduleTscCheck(2500);
  // Working tree edits change git status without touching .git, so refresh on any path change too.
  if (payload.git || rels.length > 0) scheduleGitRefresh(450);
  if (payload.git) scheduleLogRefresh(450);
  for (const id of reloadIds) void reloadTabFromDisk(id, false);
}

let lastFocusSyncAt = 0;
let focusSyncRegistered = false;

// 窗口重新聚焦/可见时兜底全量重读已打开文件：监听事件可能遗漏（休眠、原子替换等），磁盘内容始终为准。
function syncTabsFromDiskOnFocus(): void {
  if (typeof document !== "undefined" && document.hidden) return;
  const now = Date.now();
  if (now - lastFocusSyncAt < 1000) return;
  lastFocusSyncAt = now;
  void reloadOpenTabsFromDisk(false);
}

function ensureFocusSync(): void {
  if (focusSyncRegistered || typeof window === "undefined") return;
  focusSyncRegistered = true;
  window.addEventListener("focus", syncTabsFromDiskOnFocus);
  document.addEventListener("visibilitychange", syncTabsFromDiskOnFocus);
}

async function ensureFsListener(): Promise<void> {
  ensureFocusSync();
  if (fsListening) return;
  if (fsStartPromise) {
    await fsStartPromise;
    return;
  }
  fsStartPromise = (async () => {
    try {
      if (!fsUnlisten) {
        fsUnlisten = await listen<{ paths: string[]; git: boolean }>("fs-changed", (ev) => {
          handleFsChanged(ev.payload);
        });
      }
      fsListening = true;
    } catch (e) {
      getState().toast(`订阅文件变更事件失败: ${e}`, "error");
    } finally {
      fsStartPromise = null;
    }
  })();
  await fsStartPromise;
}
