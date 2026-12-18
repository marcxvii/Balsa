import { api } from "./api";
import { dropEditorCache } from "./cm";
import { getState, nextTabId, type EditorTab } from "./store";
import type { DiffResult } from "../types";
import { scheduleTscCheck, shouldRerunTscForPath } from "./tscActions";

const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

export function normalizePath(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return isWindows ? s.toLowerCase() : s;
}

export function basename(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || p;
}

export function dirname(p: string): string {
  const norm = p.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx === -1 ? "" : norm.slice(0, idx);
}

function makeFileTab(id: string, path: string, line: number | null, column: number | null): EditorTab {
  return {
    id,
    kind: "file",
    path,
    title: basename(path),
    content: "",
    savedContent: "",
    mtime: 0,
    editMode: false,
    rev: 0,
    loading: true,
    error: null,
    externalChange: false,
    externalContent: null,
    diff: null,
    jumpLine: line,
    jumpColumn: column,
    jumpSeq: 1,
  };
}

export async function openFile(
  rel: string,
  opts: { line?: number; column?: number } = {},
): Promise<void> {
  const norm = rel.replace(/\\/g, "/");
  const s = getState();
  if (!s.projectRoot) return;
  const existing = s.tabs.find(
    (t) => t.kind === "file" && normalizePath(t.path) === normalizePath(norm),
  );
  if (existing) {
    getState().patchTab(existing.id, {
      jumpLine: opts.line ?? null,
      jumpColumn: opts.column ?? null,
      jumpSeq: existing.jumpSeq + 1,
    });
    getState().activateTab(existing.id);
    if (getState().mainView !== "editor") getState().patch({ mainView: "editor" });
    return;
  }

  const id = nextTabId("file");
  const tab = makeFileTab(id, norm, opts.line ?? null, opts.column ?? null);
  getState().addTab(tab);
  if (getState().mainView !== "editor") getState().patch({ mainView: "editor" });

  try {
    const res = await api.readFile(s.projectRoot, norm);
    if (!getState().tabs.some((t) => t.id === id)) return;
    getState().patchTab(id, {
      content: res.content,
      savedContent: res.content,
      mtime: res.mtime,
      loading: false,
      error: null,
    });
  } catch (e) {
    if (!getState().tabs.some((t) => t.id === id)) return;
    getState().patchTab(id, { loading: false, error: String(e) });
  }
}

export function openDiffTab(title: string, diff: DiffResult, key: string): void {
  const id = `diff:${key}`;
  const s = getState();
  if (s.tabs.some((t) => t.id === id)) {
    getState().patchTab(id, { diff, loading: false, error: null });
    getState().activateTab(id);
  } else {
    getState().addTab({
      id,
      kind: "diff",
      path: diff.path,
      title,
      content: "",
      savedContent: "",
      mtime: 0,
      editMode: false,
      rev: 0,
      loading: false,
      error: null,
      externalChange: false,
      externalContent: null,
      diff,
      jumpLine: null,
      jumpColumn: null,
      jumpSeq: 0,
    });
  }
  getState().patch({ mainView: "editor" });
}

export async function saveTab(tabId: string): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!root || !tab || tab.kind !== "file") return false;
  if (!tab.editMode) return false;
  if (tab.loading) return false;
  const contentToSave = tab.content;
  try {
    const res = await api.writeFile(root, tab.path, contentToSave);
    getState().patchTab(tabId, {
      savedContent: contentToSave,
      mtime: res.mtime,
      externalChange: false,
      externalContent: null,
      error: null,
    });
    getState().toast(`已保存 ${tab.title}`, "success");
    if (getState().tsAuto && shouldRerunTscForPath(tab.path)) {
      scheduleTscCheck(700);
    }
    return true;
  } catch (e) {
    getState().toast(String(e), "error");
    return false;
  }
}

export async function closeTab(tabId: string): Promise<void> {
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (tab.kind === "file" && tab.content !== tab.savedContent) {
    const ok = await getState().confirmAction({
      title: "放弃未保存的修改？",
      message: `${tab.title} 有未保存的修改，关闭标签页后这些修改将丢失。`,
      confirmLabel: "关闭并放弃",
      danger: true,
    });
    if (!ok) return;
  }
  dropEditorCache(tabId);
  getState().closeTabState(tabId);
}

export function toggleEditMode(tabId: string): void {
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab || tab.kind !== "file") return;
  getState().patchTab(tabId, { editMode: !tab.editMode });
}

export async function reloadTabFromDisk(tabId: string, force = false): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab || tab.kind !== "file") return;
  try {
    const res = await api.readFile(root, tab.path);
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur || getState().projectRoot !== root) return;
    const dirty = cur.content !== cur.savedContent;
    if (res.content === cur.content) {
      getState().patchTab(tabId, {
        mtime: res.mtime,
        error: null,
        externalChange: false,
        externalContent: null,
        loading: false,
      });
    } else if (!dirty || force) {
      getState().patchTab(tabId, {
        content: res.content,
        savedContent: res.content,
        mtime: res.mtime,
        rev: cur.rev + 1,
        error: null,
        externalChange: false,
        externalContent: null,
        loading: false,
      });
    } else {
      getState().patchTab(tabId, {
        externalChange: true,
        externalContent: res.content,
        mtime: res.mtime,
        error: null,
      });
    }
  } catch (e) {
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur) return;
    getState().patchTab(tabId, { error: String(e), loading: false });
  }
}

export async function reloadOpenTabsFromDisk(force = false): Promise<void> {
  const ids = getState()
    .tabs.filter((t) => t.kind === "file")
    .map((t) => t.id);
  await Promise.all(ids.map((id) => reloadTabFromDisk(id, force)));
}

export function acceptExternalVersion(tabId: string): void {
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab || tab.externalContent == null) return;
  getState().patchTab(tabId, {
    content: tab.externalContent,
    savedContent: tab.externalContent,
    externalContent: null,
    externalChange: false,
    rev: tab.rev + 1,
  });
}

export function dismissExternalChange(tabId: string): void {
  getState().patchTab(tabId, { externalChange: false, externalContent: null });
}

let fileListPromise: Promise<void> | null = null;

export async function ensureFileList(force = false): Promise<string[]> {
  const s = getState();
  if (!s.projectRoot) return [];
  if (s.fileListLoaded && !force && s.fileList.length > 0) return s.fileList;
  if (fileListPromise) {
    await fileListPromise;
    return getState().fileList;
  }
  const root = s.projectRoot;
  fileListPromise = (async () => {
    try {
      const files = await api.listFiles(root);
      if (getState().projectRoot !== root) return;
      getState().patch({ fileList: files, fileListLoaded: true });
    } catch (e) {
      getState().toast(`读取文件列表失败: ${e}`, "error");
    } finally {
      fileListPromise = null;
    }
  })();
  await fileListPromise;
  return getState().fileList;
}

export async function refreshLoadedDirs(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  const keys = Object.keys(s.dirCache);
  if (!keys.includes("")) keys.push("");
  const results = await Promise.all(
    keys.map(async (key) => {
      try {
        return [key, await api.listDir(root, key)] as const;
      } catch {
        return null;
      }
    }),
  );
  if (getState().projectRoot !== root) return;
  const next = { ...getState().dirCache };
  for (const item of results) {
    if (item) next[item[0]] = item[1];
  }
  getState().patch({ dirCache: next, fileListLoaded: false });
}

let treeTimer: number | undefined;
export function scheduleTreeRefresh(): void {
  window.clearTimeout(treeTimer);
  treeTimer = window.setTimeout(() => {
    void refreshLoadedDirs();
  }, 180);
}
