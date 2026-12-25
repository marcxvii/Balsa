import { api } from "./api";
import { dropEditorCache, flushTab, markEditorTabDirty } from "./cm";
import { scheduleGitRefresh } from "./gitActions";
import { getState, nextTabId, type EditorTab } from "./store";
import type { DiffNavInfo, DiffResult, DirEntryInfo } from "../types";
import { scheduleTscCheck, shouldRerunTscForPath } from "./tscActions";

const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

export function normalizePath(p: string): string {
  const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return isWindows ? s.toLowerCase() : s;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx|mdown|mkd)$/i.test(path);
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
    dirty: false,
    mtime: 0,
    editMode: true,
    preview: isMarkdownPath(path) && line == null,
    rev: 0,
    loading: true,
    error: null,
    bom: false,
    eol: "lf",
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
    return;
  }

  const id = nextTabId("file");
  const tab = makeFileTab(id, norm, opts.line ?? null, opts.column ?? null);
  getState().addTab(tab);

  try {
    const res = await api.readFile(s.projectRoot, norm);
    if (!getState().tabs.some((t) => t.id === id)) return;
    getState().patchTab(id, {
      content: res.content,
      savedContent: res.content,
      dirty: false,
      mtime: res.mtime,
      eol: res.eol === "crlf" ? "crlf" : "lf",
      bom: res.bom,
      loading: false,
      error: null,
    });
  } catch (e) {
    if (!getState().tabs.some((t) => t.id === id)) return;
    getState().patchTab(id, { loading: false, error: String(e), editMode: false });
  }
}

export function openDiffTab(
  title: string,
  diff: DiffResult,
  key: string,
  nav?: DiffNavInfo | null,
): void {
  const id = `diff:${key}`;
  const s = getState();
  if (s.tabs.some((t) => t.id === id)) {
    getState().patchTab(id, { title, diff, diffNav: nav ?? null, loading: false, error: null });
    getState().activateTab(id);
  } else {
    getState().addTab({
      id,
      kind: "diff",
      path: diff.path,
      title,
      content: "",
      savedContent: "",
      dirty: false,
      mtime: 0,
      editMode: false,
      preview: false,
      rev: 0,
      loading: false,
      error: null,
      bom: false,
      eol: "lf",
      diff,
      diffNav: nav ?? null,
      jumpLine: null,
      jumpColumn: null,
      jumpSeq: 0,
    });
  }
}

export async function saveTab(tabId: string, force = false, silent = false): Promise<boolean> {
  const latest = flushTab(tabId);
  const s = getState();
  const root = s.projectRoot;
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!root || !tab || tab.kind !== "file") return false;
  if (!tab.editMode) return false;
  if (tab.loading || tab.error) return false;
  const contentToSave = latest ?? tab.content;
  const revAtStart = tab.rev;
  try {
    const res = await api.writeFile(
      root,
      tab.path,
      contentToSave,
      tab.eol,
      tab.bom,
      force ? null : tab.mtime,
    );
    const curAfter = getState().tabs.find((t) => t.id === tabId);
    if (!curAfter || getState().projectRoot !== root) return false;
    if (curAfter.rev !== revAtStart) {
      // 保存期间磁盘版本已刷新（rev 变化），不要用本次保存的旧快照覆盖新状态。
      return true;
    }
    const after = flushTab(tabId);
    const latestAfter = after ?? contentToSave;
    const stillDirty = latestAfter !== contentToSave;
    getState().patchTab(tabId, {
      content: latestAfter,
      savedContent: contentToSave,
      dirty: stillDirty,
      mtime: res.mtime,
      error: null,
    });
    markEditorTabDirty(tabId, stillDirty);
    if (!silent) getState().toast(`已保存 ${tab.title}`, "success");
    scheduleGitRefresh(250);
    if (getState().tsAuto && shouldRerunTscForPath(tab.path)) {
      scheduleTscCheck(2500);
    }
    return true;
  } catch (e) {
    const msg = String(e);
    if (msg.includes("文件冲突：")) {
      // 磁盘版本已更新：取消待触发的自动保存，直接同步到磁盘最新内容，不再提示用户二选一。
      cancelAutoSave(tabId);
      void reloadTabFromDisk(tabId, true);
      return false;
    }
    getState().toast(msg, "error");
    return false;
  }
}

const AUTO_SAVE_DELAY_MS = 900;
const autoSaveTimers = new Map<string, number>();
const saveInFlight = new Set<string>();

export function scheduleAutoSave(tabId: string): void {
  const prev = autoSaveTimers.get(tabId);
  if (prev != null) window.clearTimeout(prev);
  const timer = window.setTimeout(() => {
    autoSaveTimers.delete(tabId);
    void runAutoSave(tabId);
  }, AUTO_SAVE_DELAY_MS);
  autoSaveTimers.set(tabId, timer);
}

async function runAutoSave(tabId: string): Promise<void> {
  const root = getState().projectRoot;
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!root || !tab || tab.kind !== "file") return;
  if (tab.loading || tab.error || !tab.editMode || !tab.dirty) return;
  if (saveInFlight.has(tabId)) {
    scheduleAutoSave(tabId);
    return;
  }
  saveInFlight.add(tabId);
  try {
    const saved = await saveTab(tabId, false, true);
    const after = getState().tabs.find((t) => t.id === tabId);
    if (saved && after?.dirty) scheduleAutoSave(tabId);
  } finally {
    saveInFlight.delete(tabId);
  }
}

export function cancelAutoSave(tabId: string): void {
  const timer = autoSaveTimers.get(tabId);
  if (timer != null) {
    window.clearTimeout(timer);
    autoSaveTimers.delete(tabId);
  }
}

export function cancelAllAutoSaves(): void {
  for (const timer of autoSaveTimers.values()) window.clearTimeout(timer);
  autoSaveTimers.clear();
}

export async function closeTab(tabId: string): Promise<void> {
  const latest = flushTab(tabId);
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab) return;
  if (tab.kind === "file" && (latest ?? tab.content) !== tab.savedContent) {
    const ok = await getState().confirmAction({
      title: "放弃未保存的修改？",
      message: `${tab.title} 有未保存的修改，关闭标签页后这些修改将丢失。`,
      confirmLabel: "关闭并放弃",
      danger: true,
    });
    if (!ok) return;
  }
  dropEditorCache(tabId);
  cancelAutoSave(tabId);
  getState().closeTabState(tabId);
}

export function toggleEditMode(tabId: string): void {
  const tab = getState().tabs.find((t) => t.id === tabId);
  if (!tab || tab.kind !== "file" || tab.loading || tab.error) return;
  getState().patchTab(tabId, { editMode: !tab.editMode });
}

// 磁盘文件永远是最新版本：外部改动直接覆盖标签内容，不再弹出询问。_force 仅为兼容既有调用方保留。
export async function reloadTabFromDisk(tabId: string, _force = false): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  const tab = s.tabs.find((t) => t.id === tabId);
  if (!tab || tab.kind !== "file") return;
  try {
    const res = await api.readFile(root, tab.path);
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur || getState().projectRoot !== root) return;
    const eol = res.eol === "crlf" ? "crlf" : "lf";
    const latest = flushTab(tabId) ?? cur.content;
    if (res.content === latest) {
      getState().patchTab(tabId, {
        content: latest,
        savedContent: res.content,
        dirty: false,
        mtime: res.mtime,
        eol,
        bom: res.bom,
        error: null,
        loading: false,
      });
      markEditorTabDirty(tabId, false);
    } else if (res.content === cur.savedContent) {
      // 磁盘内容与上次保存一致（自身写入的监听回响或仅 mtime 变化），不打扰正在编辑的内容与光标。
      getState().patchTab(tabId, { mtime: res.mtime, loading: false });
    } else {
      // 外部新版本：先取消该标签待触发的自动保存，防止旧内容反向覆盖刚同步的磁盘文件。
      cancelAutoSave(tabId);
      getState().patchTab(tabId, {
        content: res.content,
        savedContent: res.content,
        dirty: false,
        mtime: res.mtime,
        eol,
        bom: res.bom,
        rev: cur.rev + 1,
        error: null,
        loading: false,
      });
      markEditorTabDirty(tabId, false);
    }
  } catch (e) {
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur) return;
    getState().patchTab(tabId, { error: String(e), loading: false, editMode: false });
  }
}

export async function reloadOpenTabsFromDisk(force = false): Promise<void> {
  const ids = getState()
    .tabs.filter((t) => t.kind === "file")
    .map((t) => t.id);
  await Promise.all(ids.map((id) => reloadTabFromDisk(id, force)));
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

function isUnder(path: string, normBase: string): boolean {
  const norm = normalizePath(path);
  return norm === normBase || norm.startsWith(normBase + "/");
}

export interface FileClipboardEntry {
  path: string;
  isDir: boolean;
}

let treeClipboard: FileClipboardEntry | null = null;

export function getTreeClipboard(): FileClipboardEntry | null {
  return treeClipboard;
}

export function setTreeClipboard(entry: FileClipboardEntry | null): void {
  treeClipboard = entry;
}

function copyName(name: string, isDir: boolean, index: number): string {
  const suffix = index === 1 ? " (副本)" : ` (副本 ${index})`;
  if (isDir) return `${name}${suffix}`;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return `${name}${suffix}`;
  return `${name.slice(0, dot)}${suffix}${name.slice(dot)}`;
}

async function resolveCopyDestination(
  root: string,
  targetRel: string,
  name: string,
  isDir: boolean,
  takenNames?: Set<string>,
): Promise<string> {
  const dir = targetRel;
  let taken: Set<string>;
  if (takenNames) {
    taken = new Set(takenNames);
  } else {
    let entries: DirEntryInfo[];
    try {
      entries = await api.listDir(root, dir);
    } catch {
      entries = [];
    }
    taken = new Set(entries.map((e) => e.name.toLowerCase()));
  }
  const joinRel = (n: string) => (dir ? `${dir}/${n}` : n);
  let candidate = joinRel(name);
  if (!taken.has(name.toLowerCase())) return candidate;
  for (let i = 1; i <= 999; i++) {
    const next = copyName(name, isDir, i);
    if (!taken.has(next.toLowerCase())) {
      candidate = joinRel(next);
      return candidate;
    }
  }
  return candidate;
}

export async function pasteTreePath(targetDir: string): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  const clip = treeClipboard;
  if (!root || !clip) return false;
  const srcName = basename(clip.path);
  let dest: string;
  try {
    dest = await resolveCopyDestination(root, targetDir, srcName, clip.isDir);
    await api.copyPath(root, clip.path, dest);
  } catch (e) {
    getState().toast(String(e), "error");
    return false;
  }
  if (getState().projectRoot !== root) return false;
  await refreshTree();
  getState().toast(`已粘贴为 ${dest}`, "success");
  return true;
}

/** Returns true when the system clipboard currently holds file/folder paths (CF_HDROP). */
export async function hasSystemClipboardFiles(): Promise<boolean> {
  try {
    const paths = await api.readClipboardFiles();
    return paths.length > 0;
  } catch {
    return false;
  }
}

/** Paste whatever file/folder paths are on the system clipboard into targetDir. */
export async function pasteFromSystemClipboard(targetDir: string): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return false;
  let paths: string[];
  try {
    paths = await api.readClipboardFiles();
  } catch (e) {
    getState().toast(`读取系统剪贴板失败: ${e}`, "error");
    return false;
  }
  if (paths.length === 0) {
    // No CF_HDROP: fall back to the in-app tree clipboard if it exists.
    if (treeClipboard) return pasteTreePath(targetDir);
    return false;
  }
  let taken: Set<string> | null = null;
  const pasted: string[] = [];
  for (const srcAbs of paths) {
    const name = basename(srcAbs);
    if (!taken) {
      try {
        const entries = await api.listDir(root, targetDir);
        taken = new Set(entries.map((e) => e.name.toLowerCase()));
      } catch {
        taken = new Set();
      }
    }
    let dest: string;
    try {
      dest = await resolveCopyDestination(root, targetDir, name, false, taken);
      try {
        const res = await api.copyAbsPath(root, srcAbs, dest);
        dest = res.path;
      } catch (e) {
        // A colliding directory whose name contains a dot gets a different copy suffix.
        const dirDest = await resolveCopyDestination(root, targetDir, name, true, taken);
        if (dirDest === dest || !String(e).includes("已存在")) throw e;
        const res = await api.copyAbsPath(root, srcAbs, dirDest);
        dest = res.path;
      }
    } catch (e) {
      if (pasted.length > 0) await refreshTree();
      getState().toast(String(e), "error");
      return false;
    }
    taken.add(basename(dest).toLowerCase());
    pasted.push(dest);
  }
  if (getState().projectRoot !== root) return false;
  await refreshTree();
  getState().toast(
    pasted.length === 1 ? `已粘贴为 ${pasted[0]}` : `已粘贴 ${pasted.length} 项到 ${targetDir || "项目根目录"}`,
    "success",
  );
  return true;
}

export async function copyTreePath(rel: string, isDir: boolean): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  setTreeClipboard({ path: rel, isDir });
  if (root) {
    try {
      await api.copyPathsToClipboard(root, [rel]);
    } catch (e) {
      getState().toast(`写入系统剪贴板失败: ${e}`, "error");
      return false;
    }
  }
  getState().toast(`已复制 ${basename(rel)}，可在目标文件夹或资源管理器中粘贴`, "info");
  return true;
}

export async function refreshTree(remap?: { from: string; to: string }): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  let expandedDirs = s.expandedDirs;
  if (remap) {
    const next: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(s.expandedDirs)) {
      if (k === remap.from) next[remap.to] = v;
      else if (k.startsWith(remap.from + "/")) next[remap.to + k.slice(remap.from.length)] = v;
      else next[k] = v;
    }
    expandedDirs = next;
  }
  const keys = new Set<string>([""]);
  for (const [k, v] of Object.entries(expandedDirs)) if (v) keys.add(k);
  const results = await Promise.all(
    [...keys].map(async (key) => {
      try {
        return [key, await api.listDir(root, key)] as const;
      } catch {
        return [key, null] as const;
      }
    }),
  );
  if (getState().projectRoot !== root) return;
  const dirCache: Record<string, DirEntryInfo[]> = {};
  const liveExpanded: Record<string, boolean> = {};
  for (const [key, entries] of results) {
    if (entries) {
      dirCache[key] = entries;
      if (expandedDirs[key]) liveExpanded[key] = true;
    }
  }
  getState().patch({ dirCache, expandedDirs: liveExpanded, fileListLoaded: false });
  scheduleGitRefresh(50);
}

export async function createTreeEntry(parentDir: string, name: string, kind: "file" | "dir"): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return false;
  const rel = parentDir ? `${parentDir}/${name}` : name;
  try {
    if (kind === "file") await api.createFile(root, rel);
    else await api.createDir(root, rel);
  } catch (e) {
    getState().toast(String(e), "error");
    return false;
  }
  if (getState().projectRoot !== root) return false;
  if (kind === "dir") {
    getState().patch({ expandedDirs: { ...getState().expandedDirs, [rel]: true } });
  }
  await refreshTree();
  if (kind === "file") {
    const existing = getState().tabs.find((t) => t.kind === "file" && normalizePath(t.path) === normalizePath(rel));
    if (existing) {
      await reloadTabFromDisk(existing.id, true);
      getState().activateTab(existing.id);
    } else {
      await openFile(rel);
    }
  }
  return true;
}

export async function renameTreePath(oldRel: string, newName: string): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return false;
  const dir = dirname(oldRel);
  const newRel = dir ? `${dir}/${newName}` : newName;
  if (newRel === oldRel) return true;
  try {
    await api.renamePath(root, oldRel, newRel);
  } catch (e) {
    getState().toast(String(e), "error");
    return false;
  }
  if (getState().projectRoot !== root) return false;
  const normOld = normalizePath(oldRel);
  for (const t of getState().tabs) {
    if (t.kind !== "file") continue;
    const normTab = normalizePath(t.path);
    if (normTab === normOld) {
      getState().patchTab(t.id, { path: newRel, title: basename(newRel) });
    } else if (normTab.startsWith(normOld + "/")) {
      getState().patchTab(t.id, { path: newRel + t.path.slice(oldRel.length) });
    }
  }
  await refreshTree({ from: oldRel, to: newRel });
  getState().toast(`已重命名为 ${newName}`, "success");
  return true;
}

export async function deleteTreePath(rel: string, isDir: boolean): Promise<boolean> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return false;
  const normRel = normalizePath(rel);
  const affected = getState().tabs.filter((t) => t.kind === "file" && isUnder(t.path, normRel));
  const dirty = affected.filter((t) => {
    const latest = flushTab(t.id) ?? t.content;
    return latest !== t.savedContent;
  });
  const label = isDir ? `文件夹「${basename(rel)}」及其全部内容` : `文件「${basename(rel)}」`;
  const dirtyNote =
    dirty.length > 0
      ? `\n\n以下已打开的文件有未保存的修改，删除后这些修改也会丢失：\n${dirty.map((t) => t.title).join("、")}`
      : "";
  const ok = await getState().confirmAction({
    title: isDir ? "删除文件夹？" : "删除文件？",
    message: `确定要永久删除${label}吗？此操作无法通过 Balsa 撤销。${dirtyNote}`,
    confirmLabel: "永久删除",
    danger: true,
  });
  if (!ok || getState().projectRoot !== root) return false;
  try {
    await api.deletePath(root, rel);
  } catch (e) {
    getState().toast(String(e), "error");
    return false;
  }
  if (getState().projectRoot !== root) return false;
  for (const t of getState().tabs) {
    if (t.kind !== "file" || !isUnder(t.path, normRel)) continue;
    dropEditorCache(t.id);
    getState().closeTabState(t.id);
  }
  await refreshTree();
  getState().toast(`已删除 ${basename(rel)}`, "success");
  return true;
}
