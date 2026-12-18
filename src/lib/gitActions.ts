import { api } from "./api";
import { basename, normalizePath, openDiffTab, refreshLoadedDirs, reloadOpenTabsFromDisk } from "./fileActions";
import { refreshPackages } from "./packagesActions";
import { closedConflict, getState, type ConflictState } from "./store";
import { runTscCheck } from "./tscActions";
import type { CommitFile, CommitInfo, GitFile, GitOpResult, GitStatus } from "../types";

const LOG_PAGE = 200;
let gitReqSeq = 0;
let gitDebounce: number | undefined;
let logDebounce: number | undefined;
let lastGitErr: string | null = null;

export function showOutputTab(): void {
  getState().patch({ bottomVisible: true, bottomTab: "output" });
}

function setOutput(title: string, res: GitOpResult): void {
  getState().patch({
    gitOutput: {
      title,
      ok: res.ok,
      output: res.output || res.message || "",
      time: new Date().toLocaleTimeString(),
    },
  });
}

export function invalidateGitRequests(): void {
  gitReqSeq += 1;
  window.clearTimeout(gitDebounce);
  window.clearTimeout(logDebounce);
  lastGitErr = null;
}

export async function refreshGit(): Promise<GitStatus | null> {
  const root = getState().projectRoot;
  if (!root) return null;
  const seq = ++gitReqSeq;
  getState().patch({ gitLoading: true });
  try {
    const st = await api.gitStatus(root);
    if (seq !== gitReqSeq || getState().projectRoot !== root) return null;
    const unselected = { ...getState().gitUnselected };
    const present = new Set(st.files.map((f) => f.path));
    for (const key of Object.keys(unselected)) {
      if (!present.has(key)) delete unselected[key];
    }
    getState().patch({ gitStatus: st, gitLoading: false, gitUnselected: unselected });
    lastGitErr = null;
    return st;
  } catch (e) {
    if (seq !== gitReqSeq || getState().projectRoot !== root) return null;
    getState().patch({ gitLoading: false });
    const msg = String(e);
    if (lastGitErr !== msg) {
      lastGitErr = msg;
      getState().toast(msg, "error");
    }
    return null;
  }
}

export function scheduleGitRefresh(delay = 450): void {
  window.clearTimeout(gitDebounce);
  gitDebounce = window.setTimeout(() => {
    void refreshGit();
  }, delay);
}

// ---------- Conflict dialog ----------

export function patchConflict(partial: Partial<ConflictState>): void {
  getState().patch({ conflict: { ...getState().conflict, ...partial } });
}

export function openConflictDialog(partial: Partial<ConflictState> & Pick<ConflictState, "reason" | "message">): void {
  getState().patch({ conflict: { ...closedConflict, open: true, ...partial } });
}

function describeOperation(st: GitStatus): string {
  switch (st.operation) {
    case "merge":
      return "仓库正处于合并（merge）中断状态，存在未解决的冲突。";
    case "rebase":
      return "仓库正处于变基（rebase）中断状态，存在未解决的冲突。";
    case "cherry-pick":
      return "仓库正处于 cherry-pick 中断状态，存在未解决的冲突。";
    case "revert":
      return "仓库正处于 revert 中断状态，存在未解决的冲突。";
    default:
      return st.conflicted.length > 0 ? "工作区存在未解决的冲突文件。" : "仓库处于冲突/中断状态。";
  }
}

export function openConflictFromStatus(): void {
  const st = getState().gitStatus;
  if (!st) return;
  openConflictDialog({
    reason: "existing",
    files: st.conflicted,
    message: describeOperation(st),
    detail: "",
  });
}

export function closeConflictDialog(force = false): void {
  const c = getState().conflict;
  if (c.busy && !force) return;
  getState().patch({ conflict: { ...closedConflict } });
  if (!force) {
    getState().toast("已取消，Git 仓库现场保持原样，可在 WebStorm 中继续处理", "info");
  }
}

export async function executeTakeRemote(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.conflict.busy) return;
  patchConflict({
    busy: true,
    busyLabel: "正在中止进行中的操作、Fetch 并重置本地分支…",
    resultOutput: null,
    resultOk: null,
  });
  try {
    const res = await api.gitResolveTakeRemote(root);
    setOutput("用远程文件全盘覆盖本地", res);
    if (res.ok) {
      getState().patch({ conflict: { ...closedConflict } });
      getState().toast(res.message || "已用远端版本覆盖本地", "success");
      await refreshGit();
      await refreshLoadedDirs();
      await reloadOpenTabsFromDisk(true);
      void refreshPackages();
      refreshLogIfLoaded();
      if (getState().tsAuto) void runTscCheck();
      showOutputTab();
    } else {
      patchConflict({
        busy: false,
        resultOk: false,
        resultOutput: res.output || res.message || "操作失败",
        message: res.message || getState().conflict.message,
      });
      showOutputTab();
      getState().toast(res.message || "用远程覆盖本地失败", "error");
      await refreshGit();
    }
  } catch (e) {
    patchConflict({ busy: false, resultOk: false, resultOutput: String(e) });
    getState().toast(String(e), "error");
  }
}

export async function executeTakeLocal(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.conflict.busy) return;
  patchConflict({
    busy: true,
    busyLabel: "正在中止进行中的操作并执行 git push --force-with-lease…",
    resultOutput: null,
    resultOk: null,
  });
  try {
    const res = await api.gitResolveTakeLocal(root);
    setOutput("用本地文件全盘覆盖远程", res);
    await refreshGit();
    if (res.ok) {
      getState().patch({ conflict: { ...closedConflict } });
      getState().toast(res.message || "已用本地提交覆盖远端分支", "success");
      refreshLogIfLoaded();
      showOutputTab();
    } else if (res.lease_rejected) {
      patchConflict({
        busy: false,
        step: "lease-rejected",
        resultOk: false,
        resultOutput: res.output || res.message || "",
        message: res.message || "远端分支已有新提交，--force-with-lease 被拒绝。",
      });
      showOutputTab();
      getState().toast("--force-with-lease 被拒绝：请先 Fetch 核对远端差异", "error");
    } else {
      patchConflict({
        busy: false,
        resultOk: false,
        resultOutput: res.output || res.message || "操作失败",
        message: res.message || getState().conflict.message,
      });
      showOutputTab();
      getState().toast(res.message || "用本地覆盖远程失败", "error");
    }
  } catch (e) {
    patchConflict({ busy: false, resultOk: false, resultOutput: String(e) });
    getState().toast(String(e), "error");
  }
}

export async function conflictFetchAgain(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.conflict.busy) return;
  patchConflict({ busy: true, busyLabel: "正在 Fetch 远端最新提交…", resultOutput: null, resultOk: null });
  try {
    const res = await api.gitFetch(root);
    setOutput("git fetch --all --prune", res);
    const st = await refreshGit();
    if (res.ok) {
      patchConflict({
        busy: false,
        step: "choose",
        resultOutput: null,
        resultOk: null,
        files: st?.conflicted ?? [],
        message: "已完成 Fetch。请先核对远端新提交与本地差异，再决定是否重新确认覆盖。",
      });
      getState().toast("Fetch 完成，请核对后重新选择", "success");
    } else {
      patchConflict({
        busy: false,
        step: "lease-rejected",
        resultOk: false,
        resultOutput: res.output || res.message || "Fetch 失败",
      });
      showOutputTab();
      getState().toast("Fetch 失败，请查看原始输出", "error");
    }
  } catch (e) {
    patchConflict({ busy: false, resultOk: false, resultOutput: String(e) });
    getState().toast(String(e), "error");
  }
}

export async function openInWebStorm(): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  try {
    const res = await api.openInWebstorm(root);
    if (res.opened) {
      getState().toast(res.message, "success");
    } else {
      let copied = false;
      try {
        await navigator.clipboard.writeText(root);
        copied = true;
      } catch {
        copied = false;
      }
      getState().toast(copied ? `${res.message}（路径已复制）` : res.message, "info");
    }
  } catch (e) {
    getState().toast(String(e), "error");
  }
}

// ---------- Fetch / Pull / Push / Commit ----------

export async function doFetch(silent = false): Promise<GitOpResult | null> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return null;
  getState().patch({ gitBusy: "fetch" });
  try {
    const res = await api.gitFetch(root);
    setOutput("git fetch --all --prune", res);
    await refreshGit();
    if (!res.ok) {
      showOutputTab();
      getState().toast(res.message || "Fetch 失败", "error");
    } else if (!silent) {
      getState().toast(res.message || "Fetch 完成", "success");
    }
    return res;
  } catch (e) {
    getState().toast(`Fetch 失败: ${e}`, "error");
    return null;
  } finally {
    getState().patch({ gitBusy: null });
  }
}

export async function doPull(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return;
  const mode = s.pullMode;
  getState().patch({ gitBusy: "pull" });
  try {
    const res = await api.gitPull(root, mode);
    setOutput(mode === "rebase" ? "git pull --rebase" : "git pull --no-rebase --no-edit", res);
    const st = await refreshGit();
    void refreshLoadedDirs();
    void reloadOpenTabsFromDisk(false);
    void refreshPackages();
    if (getState().tsAuto) void runTscCheck();
    if (res.conflict) {
      showOutputTab();
      const files = res.conflict_files.length ? res.conflict_files : (st?.conflicted ?? []);
      openConflictDialog({
        reason: "pull",
        files,
        message: res.message || "更新产生冲突",
        detail: res.output,
      });
      getState().toast("更新产生冲突，请选择处理方式", "error");
    } else if (!res.ok) {
      showOutputTab();
      getState().toast(res.message || "更新失败", "error");
    } else {
      getState().toast(res.message || "更新完成", "success");
      refreshLogIfLoaded();
    }
  } catch (e) {
    getState().toast(`更新失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

async function handlePushResult(res: GitOpResult, title: string): Promise<void> {
  setOutput(title, res);
  const st = await refreshGit();
  if (res.ok) {
    getState().toast(res.message || "推送成功", "success");
    refreshLogIfLoaded();
    return;
  }
  showOutputTab();
  if (res.conflict || res.non_fast_forward) {
    const files = res.conflict_files.length ? res.conflict_files : (st?.conflicted ?? []);
    openConflictDialog({
      reason: "push",
      files,
      message: res.message || "远端存在本地没有的新提交，推送被拒绝（非快进）。",
      detail: res.output,
    });
    getState().toast("推送被拒绝：远端有新提交", "error");
  } else {
    getState().toast(res.message || "推送失败", "error");
  }
}

export async function doPush(): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return;
  getState().patch({ gitBusy: "push" });
  try {
    const res = await api.gitPush(root);
    await handlePushResult(res, "git push");
  } catch (e) {
    getState().toast(`推送失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

export async function doCommit(andPush: boolean): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return;
  const curStatus = getState().gitStatus;
  if (curStatus && !curStatus.is_repo) return;
  const message = s.commitMessage.trim();
  if (!message) {
    getState().toast("请输入 Commit Message", "info");
    return;
  }
  const files = s.gitStatus?.files ?? [];
  if (files.length === 0) {
    getState().toast("没有可提交的变更", "info");
    return;
  }
  const selected = files.filter((f) => !s.gitUnselected[f.path]).map((f) => f.path);
  if (selected.length === 0) {
    getState().toast("请先勾选要提交的文件", "info");
    return;
  }
  const stageAll = selected.length === files.length;
  getState().patch({ gitBusy: andPush ? "commit-push" : "commit" });
  try {
    const res = andPush
      ? await api.gitCommitAndPush(root, message, stageAll ? null : selected, stageAll)
      : await api.gitCommit(root, message, stageAll ? null : selected, stageAll);
    setOutput(andPush ? "git commit && git push" : "git commit", res);
    if (res.ok || res.commit_hash) {
      getState().patch({ commitMessage: "" });
      refreshLogIfLoaded();
    }
    const st = await refreshGit();
    void refreshLoadedDirs();
    if (res.ok) {
      getState().toast(res.message || (andPush ? "提交并推送成功" : "提交成功"), "success");
      return;
    }
    showOutputTab();
    if (res.conflict || res.non_fast_forward) {
      const files2 = res.conflict_files.length ? res.conflict_files : (st?.conflicted ?? []);
      openConflictDialog({
        reason: "push",
        files: files2,
        message: res.message || "已提交，但推送被远端拒绝（非快进）。",
        detail: res.output,
      });
      getState().toast("已提交，但推送被远端拒绝", "error");
    } else {
      getState().toast(res.message || "提交失败", "error");
    }
  } catch (e) {
    getState().toast(`提交失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

// ---------- Working tree / commit diffs ----------

export async function openWorkingDiff(file: GitFile): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  try {
    const diff = await api.gitWorkingDiff(root, file.path, file.orig_path);
    openDiffTab(`${basename(file.path)} · 工作区 Diff`, diff, `working:${file.path}`);
  } catch (e) {
    getState().toast(`读取 Diff 失败: ${e}`, "error");
  }
}

export async function openCommitFileDiff(commit: CommitInfo, file: CommitFile): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  try {
    const diff = await api.gitCommitDiff(root, commit.hash, file.path, file.old_path);
    openDiffTab(`${basename(file.path)} · ${commit.short_hash}`, diff, `commit:${commit.hash}:${file.path}`);
  } catch (e) {
    getState().toast(`读取 Diff 失败: ${e}`, "error");
  }
}

// ---------- Log ----------

export async function loadBranches(): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  try {
    const branches = await api.gitBranches(root);
    if (getState().projectRoot === root) getState().patch({ logBranches: branches });
  } catch {
    // non-critical
  }
}

export async function loadLog(reset: boolean): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  if (!reset && s.logLoading) return;
  const seq = s.logRequestSeq + 1;
  const skip = reset ? 0 : s.logCommits.length;
  getState().patch({
    logRequestSeq: seq,
    logLoading: true,
    ...(reset ? { logHasMore: false, logDetail: null, logDetailHash: null } : {}),
  });
  try {
    const cur = getState();
    const commits = await api.gitLog(root, {
      branch: cur.logBranch || undefined,
      search: cur.logSearch,
      author: cur.logAuthor,
      skip,
      limit: LOG_PAGE,
    });
    const now = getState();
    if (now.projectRoot !== root || now.logRequestSeq !== seq) return;
    const merged = reset ? commits : [...now.logCommits, ...commits];
    getState().patch({ logCommits: merged, logHasMore: commits.length === LOG_PAGE, logLoading: false });
    if (reset && merged.length > 0) {
      void loadLogDetail(merged[0].hash);
    }
  } catch (e) {
    const now = getState();
    if (now.projectRoot !== root || now.logRequestSeq !== seq) return;
    getState().patch({ logLoading: false, logCommits: reset ? [] : now.logCommits });
    getState().toast(`读取提交历史失败: ${e}`, "error");
  }
}

export async function loadMoreLog(): Promise<void> {
  await loadLog(false);
}

export function scheduleLogReload(delay = 350): void {
  window.clearTimeout(logDebounce);
  logDebounce = window.setTimeout(() => {
    void loadLog(true);
  }, delay);
}

export async function loadLogDetail(hash: string): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  getState().patch({ logDetailHash: hash, logDetailLoading: true });
  try {
    const detail = await api.gitShowCommit(root, hash);
    const cur = getState();
    if (cur.logDetailHash !== hash || cur.projectRoot !== root) return;
    getState().patch({ logDetail: detail, logDetailLoading: false });
  } catch (e) {
    if (getState().logDetailHash === hash) getState().patch({ logDetailLoading: false });
    getState().toast(`读取提交详情失败: ${e}`, "error");
  }
}

export function refreshLogIfLoaded(): void {
  const s = getState();
  if (s.mainView === "log" || s.logCommits.length > 0) {
    void loadBranches();
    void loadLog(true);
  }
}

export function resetGitState(): void {
  invalidateGitRequests();
  getState().patch({
    gitStatus: null,
    gitLoading: false,
    gitBusy: null,
    gitUnselected: {},
    commitMessage: "",
    gitOutput: { title: "", ok: true, output: "", time: "" },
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
    conflict: { ...closedConflict },
  });
}

export function isPathSelected(path: string): boolean {
  return !getState().gitUnselected[path];
}

export { normalizePath };
