import { api } from "./api";
import { basename, normalizePath, openDiffTab, refreshLoadedDirs, reloadOpenTabsFromDisk } from "./fileActions";
import { refreshPackages } from "./packagesActions";
import { closedConflict, closedPushDialog, getState, type ConflictState, type PushDialogState } from "./store";
import { runTscCheck } from "./tscActions";
import type { CommitFile, CommitInfo, GitFile, GitOpResult, GitStatus, RepoSnapshot } from "../types";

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

// ---------- Tool window / branch menu helpers ----------

export function openCommitPanel(): void {
  const s = getState();
  getState().patch({
    sidebarHidden: false,
    sidebarView: "git",
    commitPanelFocusSeq: s.commitPanelFocusSeq + 1,
  });
}

export function openLogTab(): void {
  const s = getState();
  const targetHeight = Math.max(s.bottomHeight, Math.min(560, Math.round(window.innerHeight * 0.52)));
  getState().patch({
    logTabOpen: true,
    bottomVisible: true,
    bottomTab: "log",
    bottomHeight: targetHeight,
  });
  if (s.logCommits.length === 0 && !s.logLoading) {
    void loadBranches();
    void loadLog(true);
  }
}

export function closeLogTab(): void {
  const s = getState();
  getState().patch({
    logTabOpen: false,
    ...(s.bottomTab === "log" ? { bottomTab: s.gitOutput.output ? ("output" as const) : ("terminal" as const) } : {}),
  });
}

export function openBranchMenu(creating = false): void {
  getState().patch({ branchMenuOpen: true, branchMenuCreating: creating });
}

export function closeBranchMenu(): void {
  getState().patch({ branchMenuOpen: false, branchMenuCreating: false });
}

const RECENT_BRANCH_KEY = "balsa.recentBranches";

export function loadRecentBranches(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_BRANCH_KEY);
    const list = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function pushRecentBranch(name: string): void {
  const next = [name, ...loadRecentBranches().filter((b) => b !== name)].slice(0, 8);
  try {
    localStorage.setItem(RECENT_BRANCH_KEY, JSON.stringify(next));
  } catch {
    // ignore storage failures
  }
}

// ---------- Push dialog ----------

export function patchPushDialog(partial: Partial<PushDialogState>): void {
  getState().patch({ pushDialog: { ...getState().pushDialog, ...partial } });
}

export function closePushDialog(): void {
  if (getState().gitBusy) return;
  getState().patch({ pushDialog: { ...closedPushDialog } });
}

export async function openPushDialog(mode: PushDialogState["mode"] = "push"): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy || s.pushDialog.open) return;
  const st = mode === "push" ? await refreshGit() : s.gitStatus;
  if (!st?.is_repo || getState().projectRoot !== root || getState().gitBusy || getState().pushDialog.open) return;
  const branch = st.branch ?? "";
  const remote = st.remote_name ?? "origin";
  const targetBranch = st.upstream && st.upstream.includes("/") ? st.upstream.split("/").slice(1).join("/") : branch;

  if (mode === "commit-push") {
    const message = s.commitMessage.trim();
    const files = st.files ?? [];
    if (!message) {
      getState().toast("请输入 Commit Message", "info");
      return;
    }
    const selected = files.filter((f) => !s.gitUnselected[f.path]);
    if (files.length === 0) {
      getState().toast("没有可提交的变更", "info");
      return;
    }
    if (selected.length === 0) {
      getState().toast("请先勾选要提交的文件", "info");
      return;
    }
    const commitFiles: CommitFile[] = selected.map((f) => ({
      status: f.conflicted ? "M" : f.status === "?" ? "A" : f.status,
      path: f.path,
      old_path: f.orig_path,
    }));
    getState().patch({
      pushDialog: {
        ...closedPushDialog,
        open: true,
        mode,
        branch: branch || "HEAD",
        remote,
        targetBranch: branch || "HEAD",
        commits: [
          {
            hash: "",
            short_hash: "",
            parents: [],
            author: "",
            email: "",
            date: new Date().toISOString(),
            subject: message,
            refs: [],
          },
        ],
        files: commitFiles,
      },
    });
    return;
  }

  if (!branch || !st.head) {
    getState().toast("当前处于分离头指针状态或尚无提交，无法 Push", "info");
    return;
  }
  getState().patch({
    pushDialog: {
      ...closedPushDialog,
      open: true,
      mode: "push",
      loading: true,
      branch,
      remote,
      targetBranch,
      commits: [],
      files: [],
    },
  });
  try {
    // Pin both ends to the refreshed status, including when the branch is behind.
    const range = st.upstream_sha ? `${st.upstream_sha}..${st.head}` : st.head;
    const commits = await api.gitLog(root, { branch: range, limit: 20 });
    const details = await Promise.all(
      commits.slice(0, 4).map((c) => api.gitShowCommit(root, c.hash).catch(() => null)),
    );
    if (getState().projectRoot !== root || !getState().pushDialog.open) return;
    const files: CommitFile[] = [];
    for (const d of details) {
      if (!d) continue;
      for (const f of d.files) {
        if (!files.some((x) => x.path === f.path)) files.push(f);
      }
    }
    patchPushDialog({
      loading: false, commits, files,
      notice: !st.upstream_sha
        ? "尚未关联上游分支，以下为本地最近的提交。"
        : commits.length === 0
          ? st.head === st.upstream_sha ? "已与远程跟踪分支同步" : "当前分支落后于上游，没有待推送的提交"
          : null,
    });
  } catch (e) {
    if (getState().projectRoot !== root || !getState().pushDialog.open) return;
    patchPushDialog({ loading: false, error: String(e) });
  }
}

export async function confirmPushDialog(): Promise<void> {
  const d = getState().pushDialog;
  if (!d.open || d.loading || d.error || !d.commits.length || getState().gitBusy) return;
  const mode = d.mode;
  getState().patch({ pushDialog: { ...closedPushDialog } });
  if (mode === "commit-push") await doCommit(true);
  else await doPush();
}

// ---------- Discard / branches ----------

function snapshotOf(st: GitStatus): RepoSnapshot {
  return {
    head: st.head,
    upstream: st.upstream,
    operation: st.operation,
    conflicted: st.conflicted,
  };
}

export async function doDiscard(target: GitFile[] | "all"): Promise<void> {
  const { projectRoot: root, gitBusy } = getState();
  if (!root || gitBusy || !target.length) return;
  const all = target === "all";
  let files: GitFile[];
  let expected: RepoSnapshot | null = null;
  let token = "";
  try {
    if (all) {
      [files, token] = await api.gitPreviewDiscardAll(root);
    } else {
      files = target;
      expected = snapshotOf(await api.gitStatus(root));
    }
  } catch (e) {
    getState().toast(`无法确认回滚范围：${e}`, "error");
    return;
  }
  if (getState().projectRoot !== root || getState().gitBusy) return;
  if (!files.length) {
    await refreshGit();
    return;
  }
  const removed = files.filter((f) => f.untracked || f.index === "A" || f.worktree === "A" || f.index === "C");
  const names = [...new Set([...removed, ...files].map((f) => f.path))];
  const list = names.slice(0, 8).join("\n") + (names.length > 8 ? "\n…" : "");
  const ok = await getState().confirmAction({
    title: all ? `回滚全部 ${names.length} 个文件？` : "撤销更改？",
    message: [
      all ? "将撤销暂存区和工作区的全部更改，包括未勾选的文件。" : "将撤销以下文件的更改。",
      removed.length ? `其中 ${removed.length} 个新增或未跟踪文件会从磁盘删除。` : "",
      "未提交的内容可能无法恢复，请先备份需要保留的内容。",
      list,
    ].filter(Boolean).join("\n"),
    confirmLabel: all ? "全部回滚" : "撤销更改",
    danger: true,
  });
  if (!ok || getState().projectRoot !== root || getState().gitBusy) return;
  getState().patch({ gitBusy: "discard" });
  try {
    const res = all
      ? await api.gitDiscardAll(root, token)
      : await api.gitDiscard(
          root,
          files.map((f) => ({ path: f.path, origPath: f.orig_path, untracked: f.untracked })),
          expected,
        );
    setOutput("撤销更改", res);
    await refreshGit();
    void refreshLoadedDirs();
    await reloadOpenTabsFromDisk(false);
    void refreshPackages();
    if (getState().tsAuto) void runTscCheck();
    refreshLogIfLoaded();
    if (res.ok) {
      getState().toast(`已撤销 ${names.length} 个文件的更改`, "success");
    } else {
      showOutputTab();
      getState().toast(res.message || "撤销更改失败", "error");
    }
  } catch (e) {
    getState().toast(`撤销更改失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

export async function checkoutBranch(target: string, remote = false): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return;
  getState().patch({ gitBusy: "checkout", branchMenuOpen: false, branchMenuCreating: false });
  try {
    const res = await api.gitCheckout(root, target, remote);
    setOutput(remote ? `git checkout --track ${target}` : `git checkout ${target}`, res);
    const st = await refreshGit();
    void loadBranches();
    refreshLogIfLoaded();
    if (res.ok) {
      pushRecentBranch(st?.branch ?? target);
      await refreshLoadedDirs();
      await reloadOpenTabsFromDisk(true);
      void refreshPackages();
      if (getState().tsAuto) void runTscCheck();
      getState().toast(res.message || `已切换到 ${target}`, "success");
    } else {
      showOutputTab();
      getState().toast(res.message || "切换分支失败", "error");
    }
  } catch (e) {
    getState().toast(`切换分支失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

export async function createBranch(name: string): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  const trimmed = name.trim();
  if (!root || s.gitBusy || !trimmed) return;
  getState().patch({ gitBusy: "branch" });
  try {
    const res = await api.gitCreateBranch(root, trimmed, true);
    setOutput(`git checkout -b ${trimmed}`, res);
    const st = await refreshGit();
    void loadBranches();
    refreshLogIfLoaded();
    if (res.ok) {
      pushRecentBranch(st?.branch ?? trimmed);
      getState().patch({ branchMenuOpen: false, branchMenuCreating: false });
      getState().toast(res.message || `已创建分支 ${trimmed}`, "success");
    } else {
      showOutputTab();
      getState().toast(res.message || "创建分支失败", "error");
    }
  } catch (e) {
    getState().toast(`创建分支失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

export async function deleteBranch(name: string): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return;
  getState().patch({ branchMenuOpen: false });
  const ok = await getState().confirmAction({
    title: "删除本地分支？",
    message: `将执行 git branch -d ${name} 删除本地分支。若该分支尚未合并，Git 会拒绝删除并保留分支。`,
    confirmLabel: "删除分支",
    danger: true,
  });
  if (!ok) return;
  getState().patch({ gitBusy: "branch" });
  try {
    const res = await api.gitDeleteBranch(root, name, false);
    setOutput(`git branch -d ${name}`, res);
    void loadBranches();
    await refreshGit();
    if (res.ok) {
      getState().toast(res.message || `已删除分支 ${name}`, "success");
    } else {
      showOutputTab();
      getState().toast(res.message || "删除分支失败", "error");
    }
  } catch (e) {
    getState().toast(`删除分支失败: ${e}`, "error");
  } finally {
    getState().patch({ gitBusy: null });
  }
}

export async function checkoutRevision(target: string, label: string): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root || s.gitBusy) return;
  const ok = await getState().confirmAction({
    title: "签出修订？",
    message: `将签出 ${label}（${target.slice(0, 10)}）。签出历史提交会进入分离头指针（detached HEAD）状态，请确认。`,
    confirmLabel: "签出",
    danger: true,
  });
  if (!ok) return;
  await checkoutBranch(target, false);
}

// ---------- Conflict dialog ----------

export function patchConflict(partial: Partial<ConflictState>): void {
  getState().patch({ conflict: { ...getState().conflict, ...partial } });
}

export function openConflictDialog(partial: Partial<ConflictState> & Pick<ConflictState, "reason" | "message">): void {
  const st = getState().gitStatus;
  const snapshot =
    partial.snapshot !== undefined ? partial.snapshot : st ? snapshotOf(st) : null;
  const expectedRemoteSha =
    partial.expectedRemoteSha !== undefined ? partial.expectedRemoteSha : (st?.upstream_sha ?? null);
  getState().patch({
    conflict: { ...closedConflict, open: true, ...partial, snapshot, expectedRemoteSha },
  });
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
  const expected = s.conflict.snapshot;
  patchConflict({
    busy: true,
    busyLabel: "正在中止进行中的操作、Fetch 并重置本地分支…",
    resultOutput: null,
    resultOk: null,
  });
  try {
    const res = await api.gitResolveTakeRemote(root, expected);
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
      const st = await refreshGit();
      patchConflict({
        busy: false,
        resultOk: false,
        resultOutput: res.output || res.message || "操作失败",
        message: res.message || getState().conflict.message,
        snapshot: st ? snapshotOf(st) : expected,
        expectedRemoteSha: st ? st.upstream_sha : getState().conflict.expectedRemoteSha,
        files: st?.conflicted ?? getState().conflict.files,
      });
      showOutputTab();
      getState().toast(res.message || "用远程覆盖本地失败", "error");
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
  const expected = s.conflict.snapshot;
  const expectedRemoteSha = s.conflict.expectedRemoteSha;
  patchConflict({
    busy: true,
    busyLabel: "正在中止进行中的操作并执行 git push --force-with-lease…",
    resultOutput: null,
    resultOk: null,
  });
  try {
    const res = await api.gitResolveTakeLocal(root, expected, expectedRemoteSha);
    setOutput("用本地文件全盘覆盖远程", res);
    const st = await refreshGit();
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
        snapshot: st ? snapshotOf(st) : expected,
        expectedRemoteSha: st ? st.upstream_sha : expectedRemoteSha,
      });
      showOutputTab();
      getState().toast("--force-with-lease 被拒绝：请先 Fetch 核对远端差异", "error");
    } else {
      patchConflict({
        busy: false,
        resultOk: false,
        resultOutput: res.output || res.message || "操作失败",
        message: res.message || getState().conflict.message,
        snapshot: st ? snapshotOf(st) : expected,
        expectedRemoteSha: st ? st.upstream_sha : expectedRemoteSha,
        files: st?.conflicted ?? getState().conflict.files,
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
        snapshot: st ? snapshotOf(st) : getState().conflict.snapshot,
        expectedRemoteSha: st ? st.upstream_sha : null,
      });
      getState().toast("Fetch 完成，请核对后重新选择", "success");
    } else {
      patchConflict({
        busy: false,
        step: "lease-rejected",
        resultOk: false,
        resultOutput: res.output || res.message || "Fetch 失败",
        snapshot: st ? snapshotOf(st) : getState().conflict.snapshot,
        expectedRemoteSha: st ? st.upstream_sha : getState().conflict.expectedRemoteSha,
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
  const amend = s.amend;
  if (files.length === 0 && !amend) {
    getState().toast("没有可提交的变更", "info");
    return;
  }
  const selectedFiles = files.filter((f) => !s.gitUnselected[f.path]);
  if (files.length > 0 && selectedFiles.length === 0) {
    getState().toast("请先勾选要提交的文件", "info");
    return;
  }
  const stageAll = selectedFiles.length === files.length;
  // Include the old side of staged renames so partial commits keep the rename instead of
  // committing only the new file and leaving the deletion behind.
  const selected = selectedFiles.flatMap((f) =>
    f.orig_path && f.orig_path !== f.path ? [f.path, f.orig_path] : [f.path],
  );
  getState().patch({ gitBusy: andPush ? "commit-push" : "commit" });
  try {
    const res = andPush
      ? await api.gitCommitAndPush(root, message, stageAll ? null : selected, stageAll, amend)
      : await api.gitCommit(root, message, stageAll ? null : selected, stageAll, amend);
    setOutput(andPush ? "git commit && git push" : "git commit", res);
    if (res.ok || res.commit_hash) {
      getState().patch({ commitMessage: "", amend: false });
      refreshLogIfLoaded();
    }
    const st = await refreshGit();
    void refreshLoadedDirs();
    void refreshPackages();
    if (getState().tsAuto) void runTscCheck();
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
    openDiffTab(`仓库差异: ${basename(file.path)}`, diff, `working:${file.path}`);
  } catch (e) {
    getState().toast(`读取 Diff 失败: ${e}`, "error");
  }
}

export async function openCommitFileDiff(
  commit: CommitInfo,
  file: CommitFile,
  allFiles?: CommitFile[],
): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  try {
    const diff = await api.gitCommitDiff(root, commit.hash, file.path, file.old_path);
    const list = allFiles && allFiles.length > 0 ? allFiles : [file];
    const index = Math.max(
      0,
      list.findIndex((f) => f.path === file.path && f.status === file.status),
    );
    openDiffTab(`提交: ${basename(file.path)}`, diff, `commit:${commit.hash}`, {
      commit,
      files: list,
      index,
    });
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
  const prevDetailHash = reset ? s.logDetailHash : null;
  getState().patch({
    logRequestSeq: seq,
    logLoading: true,
    ...(reset ? { logHasMore: false } : {}),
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
    if (reset) {
      if (merged.length === 0) {
        getState().patch({ logDetail: null, logDetailHash: null });
      } else {
        const keep = prevDetailHash && merged.some((c) => c.hash === prevDetailHash);
        void loadLogDetail(keep ? prevDetailHash! : merged[0].hash);
      }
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

export function scheduleLogRefresh(delay = 450): void {
  const s = getState();
  if (!s.logTabOpen || !s.projectRoot) return;
  window.clearTimeout(logDebounce);
  logDebounce = window.setTimeout(() => {
    const cur = getState();
    if (!cur.logTabOpen || !cur.projectRoot) return;
    void loadBranches();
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
  if (s.logTabOpen) {
    void loadBranches();
    void loadLog(true);
  }
}

export async function openInExplorer(rel: string, isDir: boolean): Promise<void> {
  const root = getState().projectRoot;
  if (!root) return;
  try {
    await api.openInExplorer(root, rel, isDir);
    const label = rel ? basename(rel) : basename(root) || root;
    getState().toast(isDir ? `已在资源管理器中打开 ${label}` : `已在资源管理器中定位 ${label}`, "info");
  } catch (e) {
    getState().toast(String(e), "error");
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
    amend: false,
    commitPanelFocusSeq: 0,
    branchMenuOpen: false,
    branchMenuCreating: false,
    gitOutput: { title: "", ok: true, output: "", time: "" },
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
    conflict: { ...closedConflict },
  });
}

export function isPathSelected(path: string): boolean {
  return !getState().gitUnselected[path];
}

export { normalizePath };
