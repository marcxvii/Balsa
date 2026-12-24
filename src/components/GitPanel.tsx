import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  FileDiff,
  Folder,
  FolderTree,
  History,
  Loader2,
  Minus,
  MoreHorizontal,
  RefreshCw,
  Settings,
  Undo2,
} from "lucide-react";
import { api } from "../lib/api";
import { basename, dirname } from "../lib/fileActions";
import {
  doCommit,
  doDiscard,
  openConflictFromStatus,
  openInExplorer,
  openLogTab,
  openPushDialog,
  openWorkingDiff,
  refreshGit,
} from "../lib/gitActions";
import { useApp } from "../lib/store";
import type { CommitInfo, GitFile } from "../types";
import { FileIcon } from "./FileIcon";

type ChangeGroup = "changes" | "unversioned";

function groupOf(f: GitFile): ChangeGroup {
  return f.untracked ? "unversioned" : "changes";
}

function isDeleted(f: GitFile): boolean {
  return f.index === "D" || f.worktree === "D" || f.status === "D";
}

function TriCheckbox({
  checked,
  indeterminate,
  onChange,
  title,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      title={title}
      className={`flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-[3px] border transition-colors ${
        checked || indeterminate
          ? "border-accent bg-accent text-white"
          : "border-border-strong bg-input hover:border-accent"
      }`}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      {indeterminate ? <Minus size={10} strokeWidth={3} /> : checked ? <Check size={10} strokeWidth={3} /> : null}
    </button>
  );
}

interface DirNode {
  name: string;
  path: string;
  dirs: DirNode[];
  files: GitFile[];
}

function buildTree(files: GitFile[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], files: [] };
  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/");
    let node = root;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      let child = node.dirs.find((d) => d.name === part);
      if (!child) {
        child = { name: part, path: acc, dirs: [], files: [] };
        node.dirs.push(child);
      }
      node = child;
    }
    node.files.push(f);
  }
  const sortNode = (n: DirNode) => {
    n.dirs.sort((a, b) => a.name.localeCompare(b.name));
    n.files.sort((a, b) => basename(a.path).localeCompare(basename(b.path)));
    n.dirs.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

function collectFiles(node: DirNode, out: GitFile[] = []): GitFile[] {
  out.push(...node.files);
  for (const d of node.dirs) collectFiles(d, out);
  return out;
}

function relativeDir(p: string): string {
  const d = dirname(p);
  return d ? d.replace(/\//g, "\\") : "";
}

export function GitPanel() {
  const gitStatus = useApp((s) => s.gitStatus);
  const gitLoading = useApp((s) => s.gitLoading);
  const gitBusy = useApp((s) => s.gitBusy);
  const gitUnselected = useApp((s) => s.gitUnselected);
  const commitMessage = useApp((s) => s.commitMessage);
  const amend = useApp((s) => s.amend);
  const focusSeq = useApp((s) => s.commitPanelFocusSeq);
  const projectRoot = useApp((s) => s.projectRoot);
  const patch = useApp((s) => s.patch);
  const toggleGitUnselected = useApp((s) => s.toggleGitUnselected);
  const setGitUnselectedMany = useApp((s) => s.setGitUnselectedMany);
  const setAllGitUnselected = useApp((s) => s.setAllGitUnselected);

  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [collapsedDirs, setCollapsedDirs] = useState<Record<string, boolean>>({});
  const [groupByDir, setGroupByDir] = useState<boolean>(() => {
    try {
      return localStorage.getItem("balsa.gitGroupByDir") === "1";
    } catch {
      return false;
    }
  });
  const [focusedPath, setFocusedPath] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<
    | { x: number; y: number; kind: "file"; file: GitFile }
    | { x: number; y: number; kind: "dir"; path: string }
    | { x: number; y: number; kind: "blank" }
    | null
  >(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [amendMenuOpen, setAmendMenuOpen] = useState(false);
  const [headCommits, setHeadCommits] = useState<CommitInfo[]>([]);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (focusSeq > 0) textareaRef.current?.focus();
  }, [focusSeq]);

  useEffect(() => {
    setFocusedPath((prev) => (prev && gitStatus?.files.some((f) => f.path === prev) ? prev : null));
  }, [gitStatus]);

  const toggleGroupByDir = () => {
    setGroupByDir((v) => {
      const next = !v;
      try {
        localStorage.setItem("balsa.gitGroupByDir", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  };

  const grouped = useMemo(() => {
    const buckets: Record<ChangeGroup, GitFile[]> = { changes: [], unversioned: [] };
    for (const f of gitStatus?.files ?? []) buckets[groupOf(f)].push(f);
    buckets.changes.sort((a, b) => a.path.localeCompare(b.path));
    buckets.unversioned.sort((a, b) => a.path.localeCompare(b.path));
    return [
      {
        key: "changes" as ChangeGroup,
        label: (n: number) => `更改 ${n} 个文件`,
        files: buckets.changes,
        tree: buildTree(buckets.changes),
      },
      {
        key: "unversioned" as ChangeGroup,
        label: (n: number) => `未进行版本管理的文件 ${n} 个文件`,
        files: buckets.unversioned,
        tree: buildTree(buckets.unversioned),
      },
    ].filter((g) => g.files.length > 0);
  }, [gitStatus]);

  const st = gitStatus;
  const files = st?.files ?? [];
  const selectedCount = files.filter((f) => !gitUnselected[f.path]).length;
  const allSelected = files.length > 0 && selectedCount === files.length;
  const busy = !!gitBusy;
  const isRepo = !!st?.is_repo;
  const canCommit =
    isRepo && !busy && commitMessage.trim().length > 0 && (selectedCount > 0 || (amend && files.length === 0));
  const focusedFile = focusedPath ? files.find((f) => f.path === focusedPath) ?? null : null;

  const openAmendMenu = async () => {
    setAmendMenuOpen((v) => !v);
    if (headCommits.length > 0 || !projectRoot) return;
    try {
      const commits = await api.gitLog(projectRoot, { limit: 8 });
      setHeadCommits(commits);
    } catch {
      // non-critical
    }
  };

  const toggleAmend = async (checked: boolean) => {
    patch({ amend: checked });
    if (checked && !commitMessage.trim() && projectRoot) {
      try {
        const commits = await api.gitLog(projectRoot, { limit: 1 });
        if (commits[0] && useApp.getState().amend && !useApp.getState().commitMessage.trim()) {
          patch({ commitMessage: commits[0].subject });
        }
      } catch {
        // non-critical
      }
    }
  };

  const handleCommit = () => {
    if (!canCommit) return;
    void doCommit(false);
  };

  const handleCommitPush = () => {
    if (!canCommit) return;
    void openPushDialog("commit-push");
  };

  const handleRollback = async () => {
    const targets = focusedFile ? [focusedFile] : [];
    if (targets.length === 0) {
      useApp.getState().toast("请先选择一个要撤销更改的文件", "info");
      return;
    }
    await doDiscard(targets);
  };

  const renderFileRow = (f: GitFile, depth: number) => {
    const selected = !gitUnselected[f.path];
    const focused = focusedPath === f.path;
    const deleted = isDeleted(f);
    const relDir = relativeDir(f.path);
    return (
      <div
        key={`f:${f.path}`}
        className={`group flex cursor-pointer items-center gap-1.5 rounded-[3px] py-[3px] pr-2 ${
          focused ? "bg-active" : "hover:bg-hover"
        }`}
        style={{ paddingLeft: 26 + depth * 16 }}
        onClick={() => {
          setFocusedPath(f.path);
          void openWorkingDiff(f);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setFocusedPath(f.path);
          setCtxMenu({ x: e.clientX, y: e.clientY, kind: "file", file: f });
        }}
        title={`${f.path}\n点击查看仓库差异`}
      >
        <span className="h-4 w-4 shrink-0" aria-hidden />
        <TriCheckbox
          checked={selected}
          onChange={() => toggleGitUnselected(f.path)}
          title={selected ? "从提交中排除该文件" : "包含该文件"}
        />
        <FileIcon name={basename(f.path)} size={14} />
        <span
          className={`shrink-0 text-[12.5px] ${
            f.conflicted ? "text-danger font-medium" : deleted ? "text-muted line-through" : "text-primary"
          }`}
        >
          {f.orig_path && f.orig_path !== f.path ? (
            <>
              <span className="text-muted line-through">{basename(f.orig_path)}</span>
              {" → "}
            </>
          ) : null}
          {basename(f.path)}
        </span>
        {relDir && <span className="min-w-0 flex-1 truncate text-[11.5px] text-muted">{relDir}</span>}
        {f.conflicted && <span className="shrink-0 text-[10.5px] font-medium text-danger">冲突</span>}
      </div>
    );
  };

  const renderDirRow = (node: DirNode, depth: number, groupKey: ChangeGroup) => {
    const ck = `${groupKey}:${node.path}`;
    const isCollapsed = !!collapsedDirs[ck];
    const all = collectFiles(node);
    const sel = all.filter((f) => !gitUnselected[f.path]).length;
    const allChecked = all.length > 0 && sel === all.length;
    const some = sel > 0 && !allChecked;
    return (
      <div key={ck}>
        <div
          className="flex items-center gap-1.5 rounded-[3px] py-[3px] pr-2 hover:bg-hover"
          style={{ paddingLeft: 26 + depth * 16 }}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setCtxMenu({ x: e.clientX, y: e.clientY, kind: "dir", path: node.path });
          }}
        >
          <button
            className="flex h-4 w-4 shrink-0 items-center justify-center text-muted"
            onClick={() => setCollapsedDirs((c) => ({ ...c, [ck]: !c[ck] }))}
            title={isCollapsed ? "展开目录" : "折叠目录"}
          >
            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>
          <TriCheckbox
            checked={allChecked}
            indeterminate={some}
            onChange={(v) => setGitUnselectedMany(all.map((f) => f.path), !v)}
            title="选择/取消该目录下全部文件"
          />
          <Folder size={13} className="shrink-0 text-warn" />
          <span className="truncate text-[12px] text-primary" title={node.path}>
            {node.name}
          </span>
          <span className="ml-auto text-[10.5px] text-muted">{all.length}</span>
        </div>
        {!isCollapsed && (
          <>
            {node.dirs.map((d) => renderDirRow(d, depth + 1, groupKey))}
            {node.files.map((f) => renderFileRow(f, depth + 1))}
          </>
        )}
      </div>
    );
  };

  const busyLabel =
    gitBusy === "commit"
      ? "正在提交…"
      : gitBusy === "commit-push"
        ? "正在提交并推送…"
        : gitBusy === "push"
          ? "正在推送…"
          : gitBusy === "pull"
            ? "正在更新项目…"
            : gitBusy === "fetch"
              ? "正在获取远端…"
              : gitBusy === "discard"
                ? "正在撤销更改…"
                : gitBusy === "checkout"
                  ? "正在切换分支…"
                  : gitBusy === "branch"
                    ? "正在执行分支操作…"
                    : "正在处理…";

  return (
    <div className="flex h-full min-h-0 flex-col select-none bg-panel">
      {/* Tool window tab */}
      <div className="flex h-[32px] shrink-0 items-end gap-1 border-b border-border px-2">
        <div className="relative flex h-full items-center px-1.5 text-[12px] font-semibold text-primary">
          提交
          <span className="absolute inset-x-1.5 bottom-0 h-[2px] rounded-full bg-accent" />
        </div>
      </div>

      <>
          {/* Toolbar */}
          <div className="flex h-[32px] shrink-0 items-center gap-0.5 border-b border-border px-1.5">
            <button
              className="icon-btn h-6 w-6 text-ok"
              title="刷新 Git 状态"
              onClick={() => void refreshGit()}
              disabled={gitLoading}
            >
              {gitLoading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
            </button>
            <button
              className="icon-btn h-6 w-6"
              title={focusedFile ? `查看 ${basename(focusedFile.path)} 的差异` : "查看差异（请先选择文件）"}
              disabled={!focusedFile}
              onClick={() => focusedFile && void openWorkingDiff(focusedFile)}
            >
              <FileDiff size={14} />
            </button>
            <button
              className="icon-btn h-6 w-6"
              title={focusedFile ? `回滚 ${basename(focusedFile.path)} 的更改…` : "回滚更改（请先选择文件）"}
              disabled={!focusedFile || busy}
              onClick={() => void handleRollback()}
            >
              <Undo2 size={14} />
            </button>
            <button
              className={`icon-btn h-6 w-6 ${groupByDir ? "bg-accent-bg text-accent" : ""}`}
              title={groupByDir ? "按文件平铺显示" : "按目录分组显示"}
              onClick={toggleGroupByDir}
            >
              <FolderTree size={14} />
            </button>
            <button
              className="ml-1 shrink-0 rounded px-1.5 py-1 text-[12px] text-secondary hover:bg-hover hover:text-danger disabled:opacity-40"
              title="回滚所有文件的更改，包括未勾选的文件"
              disabled={!isRepo || busy || gitLoading || !files.length}
              onClick={() => void doDiscard("all")}
            >
              全部回滚
            </button>
            <div className="relative ml-auto">
              <button
                className="icon-btn h-6 w-6"
                title="更多操作"
                onClick={() => setMoreOpen((v) => !v)}
              >
                <MoreHorizontal size={15} />
              </button>
              {moreOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setMoreOpen(false)} />
                  <div
                    className="fade-in absolute right-0 top-full z-50 mt-0.5 w-[168px] rounded-lg border border-border bg-elev py-1 text-[12px]"
                    style={{ boxShadow: "var(--shadow)" }}
                  >
                    <button
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                      onClick={() => {
                        setAllGitUnselected(false);
                        setMoreOpen(false);
                      }}
                    >
                      全选文件
                    </button>
                    <button
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                      onClick={() => {
                        setAllGitUnselected(true);
                        setMoreOpen(false);
                      }}
                    >
                      取消全选
                    </button>
                    <button
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                      onClick={() => {
                        setCollapsedGroups({});
                        setCollapsedDirs({});
                        setMoreOpen(false);
                      }}
                    >
                      展开全部
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          <div
            className="min-h-0 flex-1 overflow-auto pb-2"
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu({ x: e.clientX, y: e.clientY, kind: "blank" });
            }}
          >
            {!st ? (
              <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
                {gitLoading && <Loader2 size={13} className="spin" />}
                正在读取 Git 状态…
              </div>
            ) : !isRepo ? (
              <div className="px-3 py-4 text-[12px] leading-relaxed text-muted">
                当前打开的项目目录不是 Git 仓库。初始化 Git 仓库后，这里会自动显示工作区变更、冲突处理与提交操作。
              </div>
            ) : (
              <>
                {(st.operation || st.conflicted.length > 0) && (
                  <div className="mx-2 mt-2 rounded-md border border-danger/50 bg-danger-bg px-2.5 py-2">
                    <div className="flex items-start gap-1.5 text-[12px] leading-snug text-danger">
                      <CircleAlert size={14} className="mt-0.5 shrink-0" />
                      <span>
                        {st.operation === "merge"
                          ? "仓库正处于合并（merge）中断状态。"
                          : st.operation === "rebase"
                            ? "仓库正处于变基（rebase）中断状态。"
                            : st.operation === "cherry-pick"
                              ? "仓库正处于 cherry-pick 中断状态。"
                              : st.operation === "revert"
                                ? "仓库正处于 revert 中断状态。"
                                : "工作区存在未解决的冲突。"}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] text-secondary" title={st.conflicted.join("\n")}>
                        {st.conflicted.length} 个冲突文件
                      </span>
                      <button
                        className="btn btn-xs border-danger text-danger hover:bg-danger-bg"
                        onClick={openConflictFromStatus}
                      >
                        处理冲突…
                      </button>
                    </div>
                  </div>
                )}

                {files.length === 0 ? (
                  <div className="px-3 py-7 text-center text-[12px] text-muted">
                    {amend ? "工作区干净，可直接修正上次提交的消息" : "没有待提交的更改"}
                  </div>
                ) : (
                  grouped.map((g) => {
                    const sel = g.files.filter((f) => !gitUnselected[f.path]).length;
                    const all = sel === g.files.length;
                    const some = sel > 0 && !all;
                    const isCollapsed = !!collapsedGroups[g.key];
                    return (
                      <div key={g.key} className="mt-1.5">
                        <div className="flex h-[26px] items-center gap-1.5 px-2 hover:bg-hover">
                          <button
                            className="flex h-4 w-4 shrink-0 items-center justify-center text-muted"
                            onClick={() => setCollapsedGroups((c) => ({ ...c, [g.key]: !c[g.key] }))}
                            title={isCollapsed ? "展开" : "折叠"}
                          >
                            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                          </button>
                          <TriCheckbox
                            checked={all}
                            indeterminate={some}
                            onChange={(v) => setGitUnselectedMany(g.files.map((f) => f.path), !v)}
                            title="全选/取消该分组"
                          />
                          <span className="text-[12px] font-medium text-primary">{g.label(g.files.length)}</span>
                        </div>
                        {!isCollapsed &&
                          (groupByDir ? (
                            <>
                              {g.tree.dirs.map((d) => renderDirRow(d, 0, g.key))}
                              {g.tree.files.map((f) => renderFileRow(f, 0))}
                            </>
                          ) : (
                            g.files.map((f) => renderFileRow(f, 0))
                          ))}
                      </div>
                    );
                  })
                )}
                {files.length > 0 && (
                  <div className="px-3 pt-2.5 text-[11px] text-muted">
                    已选 {selectedCount} / {files.length} 个文件
                    {!allSelected && (
                      <button
                        className="ml-2 text-accent hover:underline"
                        onClick={() => setAllGitUnselected(false)}
                      >
                        全选
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {isRepo && (
            <div className="shrink-0 border-t border-border bg-panel px-2.5 pb-2.5 pt-2">
              {/* Amend row */}
              <div className="relative mb-1.5 flex h-[26px] items-center gap-1.5">
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={amend}
                  className={`flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-[3px] border transition-colors ${
                    amend
                      ? "border-accent bg-accent text-white"
                      : "border-border-strong bg-input hover:border-accent"
                  }`}
                  onClick={() => void toggleAmend(!amend)}
                  title="修正上次提交（git commit --amend）"
                >
                  {amend && <Check size={10} strokeWidth={3} />}
                </button>
                <button
                  className="text-[12px] text-primary hover:text-accent"
                  onClick={() => void toggleAmend(!amend)}
                  title="修正上次提交（git commit --amend）"
                >
                  修正(M)
                </button>
                <button
                  className="ml-1 flex items-center gap-1 rounded px-1 py-0.5 text-[12px] text-primary hover:bg-hover"
                  onClick={() => void openAmendMenu()}
                  title="选择要修正的提交（默认上次提交）"
                >
                  上次提交
                  <ChevronDown size={12} className="text-muted" />
                </button>
                <button
                  className="icon-btn h-6 w-6 text-muted"
                  title="在 Git 日志中查看提交历史"
                  onClick={() => {
                    openLogTab();
                  }}
                >
                  <History size={13} />
                </button>
                {amendMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setAmendMenuOpen(false)} />
                    <div
                      className="fade-in absolute bottom-full left-0 z-50 mb-1 w-[300px] rounded-lg border border-border bg-elev py-1"
                      style={{ boxShadow: "var(--shadow)" }}
                    >
                      <div className="px-3 py-1 text-[10.5px] font-medium uppercase tracking-wide text-muted">
                        修正提交的消息
                      </div>
                      {headCommits.length === 0 ? (
                        <div className="px-3 py-1.5 text-[11.5px] text-muted">正在读取提交…</div>
                      ) : (
                        headCommits.map((c, i) => (
                          <button
                            key={c.hash}
                            className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-[11.5px] hover:bg-hover ${
                              i === 0 ? "text-primary" : "text-secondary"
                            }`}
                            onClick={() => {
                              setAmendMenuOpen(false);
                              if (i === 0) {
                                patch({ amend: true, commitMessage: c.subject });
                              } else {
                                useApp.getState().toast("仅支持修正 HEAD 上次提交", "info");
                              }
                            }}
                          >
                            <span className="shrink-0 font-mono text-[10.5px] text-muted">{c.short_hash}</span>
                            <span className="min-w-0 flex-1 truncate">{c.subject}</span>
                            {i === 0 && <span className="badge badge-accent h-[15px] px-1 text-[9px]">HEAD</span>}
                          </button>
                        ))
                      )}
                    </div>
                  </>
                )}
              </div>

              <textarea
                ref={textareaRef}
                className="field mb-2 block resize-none font-mono text-[12px] leading-[1.55]"
                rows={3}
                placeholder={amend ? "修正上次提交的消息…" : "提交消息"}
                value={commitMessage}
                onChange={(e) => patch({ commitMessage: e.target.value })}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    handleCommit();
                  }
                }}
                spellCheck={false}
              />

              <div className="flex items-center gap-1.5">
                <button
                  className="btn btn-sm flex-1"
                  disabled={!canCommit}
                  onClick={handleCommit}
                  title={
                    commitMessage.trim()
                      ? amend
                        ? "git commit --amend"
                        : "git commit（Ctrl+Enter）"
                      : "请先输入提交消息"
                  }
                >
                  {gitBusy === "commit" && <Loader2 size={12} className="spin" />}
                  提交 (I)
                </button>
                <button
                  className="btn btn-sm flex-1"
                  disabled={!canCommit || busy}
                  onClick={handleCommitPush}
                  title="git commit && git push"
                >
                  {gitBusy === "commit-push" ? <Loader2 size={12} className="spin" /> : null}
                  提交并推送 (P)…
                </button>
                <div className="relative">
                  <button
                    className="icon-btn h-6 w-6 text-muted"
                    title="提交选项"
                    onClick={() => setOptionsOpen((v) => !v)}
                  >
                    <Settings size={13} />
                  </button>
                  {optionsOpen && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setOptionsOpen(false)} />
                      <div
                        className="fade-in absolute bottom-full right-0 z-50 mb-1 w-[190px] rounded-lg border border-border bg-elev py-1 text-[12px]"
                        style={{ boxShadow: "var(--shadow)" }}
                      >
                        <button
                          className="flex w-full items-center px-3 py-1.5 text-left text-primary hover:bg-hover"
                          onClick={() => {
                            setAllGitUnselected(false);
                            setOptionsOpen(false);
                          }}
                        >
                          将全部更改加入提交
                        </button>
                        <button
                          className="flex w-full items-center px-3 py-1.5 text-left text-primary hover:bg-hover"
                          onClick={() => {
                            setAllGitUnselected(true);
                            setOptionsOpen(false);
                          }}
                        >
                          从提交中排除全部更改
                        </button>
                        <button
                          className="flex w-full items-center px-3 py-1.5 text-left text-primary hover:bg-hover"
                          onClick={() => {
                            toggleGroupByDir();
                            setOptionsOpen(false);
                          }}
                        >
                          {groupByDir ? "按文件平铺显示" : "按目录分组显示"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
              {gitBusy && (
                <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted">
                  <Loader2 size={11} className="spin" />
                  {busyLabel}
                </div>
              )}
            </div>
          )}
      </>

      {ctxMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setCtxMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu(null);
            }}
          />
          <div
            className="fade-in fixed z-50 w-[176px] rounded-lg border border-border bg-elev py-1 text-[12px]"
            style={{ left: Math.min(ctxMenu.x, window.innerWidth - 190), top: Math.min(ctxMenu.y, window.innerHeight - 210), boxShadow: "var(--shadow)" }}
          >
            {ctxMenu.kind === "file" && (
              <>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    const f = ctxMenu.file;
                    setCtxMenu(null);
                    void openWorkingDiff(f);
                  }}
                >
                  <FileDiff size={13} />
                  查看差异
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    const f = ctxMenu.file;
                    setCtxMenu(null);
                    toggleGitUnselected(f.path);
                  }}
                >
                  <Check size={13} />
                  {gitUnselected[ctxMenu.file.path] ? "包含到提交" : "从提交中排除"}
                </button>
              </>
            )}
            {ctxMenu.kind === "file" && (
              <button
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                onClick={() => {
                  const f = ctxMenu.file;
                  setCtxMenu(null);
                  if (isDeleted(f)) void openInExplorer(dirname(f.path), true);
                  else void openInExplorer(f.path, false);
                }}
              >
                <ExternalLink size={13} />
                从资源管理器打开
              </button>
            )}
            {(ctxMenu.kind === "dir" || ctxMenu.kind === "blank") && (
              <button
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                onClick={() => {
                  if (ctxMenu.kind === "dir") {
                    const p = ctxMenu.path;
                    setCtxMenu(null);
                    void openInExplorer(p, true);
                  } else {
                    setCtxMenu(null);
                    void openInExplorer("", true);
                  }
                }}
              >
                <ExternalLink size={13} />
                从资源管理器打开
              </button>
            )}
            {ctxMenu.kind === "file" && (
              <>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger hover:bg-hover"
                  onClick={() => {
                    const f = ctxMenu.file;
                    setCtxMenu(null);
                    void doDiscard([f]);
                  }}
                >
                  <Undo2 size={13} />
                  回滚更改…
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
