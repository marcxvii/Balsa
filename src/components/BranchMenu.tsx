import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  GitBranch,
  GitCommitVertical,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
  Upload,
} from "lucide-react";
import { api } from "../lib/api";
import { absoluteTime } from "../lib/format";
import {
  checkoutBranch,
  checkoutRevision,
  closeBranchMenu,
  createBranch,
  deleteBranch,
  doFetch,
  doPull,
  loadBranches,
  loadRecentBranches,
  openCommitPanel,
  openPushDialog,
} from "../lib/gitActions";
import { useApp } from "../lib/store";
import type { BranchInfo, CommitInfo } from "../types";

type Mode = "list" | "new-branch" | "checkout-rev";

function BranchRow({
  branch,
  current,
  onCheckout,
  onDelete,
}: {
  branch: BranchInfo;
  current: boolean;
  onCheckout: () => void;
  onDelete?: () => void;
}) {
  return (
    <div
      className={`group flex h-[26px] w-full items-center gap-1.5 rounded px-1.5 text-left text-[12px] ${
        current ? "text-accent" : "text-primary hover:bg-hover"
      }`}
    >
      <button className="flex min-w-0 flex-1 items-center gap-1.5" onClick={onCheckout} title={branch.name}>
        <GitBranch size={13} className={`shrink-0 ${current ? "text-accent" : "text-info"} opacity-80`} />
        <span className={`truncate ${current ? "font-medium" : ""}`}>{branch.name}</span>
        {branch.upstream && !branch.remote && (
          <span className="ml-1 shrink-0 truncate text-[10.5px] text-muted">{branch.upstream}</span>
        )}
      </button>
      {current ? (
        <Check size={13} className="shrink-0 text-accent" />
      ) : (
        <>
          {onDelete && (
            <button
              className="icon-btn h-5 w-5 opacity-0 group-hover:opacity-100"
              title={`删除本地分支 ${branch.name}…`}
              onClick={(e) => {
                e.stopPropagation();
                onDelete();
              }}
            >
              <Trash2 size={12} />
            </button>
          )}
          <ArrowRight size={12} className="shrink-0 text-muted opacity-70" />
        </>
      )}
    </div>
  );
}

export function BranchMenu() {
  const open = useApp((s) => s.branchMenuOpen);
  const creating = useApp((s) => s.branchMenuCreating);
  const gitStatus = useApp((s) => s.gitStatus);
  const gitBusy = useApp((s) => s.gitBusy);
  const branches = useApp((s) => s.logBranches);
  const projectRoot = useApp((s) => s.projectRoot);
  const pullMode = useApp((s) => s.pullMode);
  const setPullMode = useApp((s) => s.setPullMode);
  const patch = useApp((s) => s.patch);

  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<Mode>("list");
  const [newName, setNewName] = useState("");
  const [revisions, setRevisions] = useState<CommitInfo[]>([]);
  const [revLoading, setRevLoading] = useState(false);
  const [revError, setRevError] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<{ local: boolean; remote: boolean; recent: boolean }>({
    local: false,
    remote: false,
    recent: false,
  });
  const inputRef = useRef<HTMLInputElement>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setRevError(null);
    setNewName("");
    setMode(creating ? "new-branch" : "list");
    loadRecentBranches();
    if (branches.branches.length === 0) void loadBranches();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, creating]);

  useEffect(() => {
    if (open && mode === "new-branch") {
      const t = window.setTimeout(() => newNameRef.current?.focus(), 30);
      return () => window.clearTimeout(t);
    }
  }, [open, mode]);

  useEffect(() => {
    if (!open || mode !== "checkout-rev" || !projectRoot || revisions.length > 0) return;
    setRevLoading(true);
    setRevError(null);
    api
      .gitLog(projectRoot, { limit: 40 })
      .then((list) => setRevisions(list))
      .catch((e) => setRevError(String(e)))
      .finally(() => setRevLoading(false));
  }, [open, mode, projectRoot, revisions.length]);

  const local = useMemo(() => branches.branches.filter((b) => !b.remote), [branches]);
  const remote = useMemo(() => branches.branches.filter((b) => b.remote), [branches]);
  const recentNames = useMemo(() => loadRecentBranches(), [open, branches]);
  const recent = useMemo(
    () =>
      recentNames
        .map((name) => local.find((b) => b.name === name))
        .filter((b): b is BranchInfo => !!b),
    [recentNames, local],
  );

  const q = search.trim().toLowerCase();
  const match = (b: BranchInfo) =>
    !q || b.name.toLowerCase().includes(q) || (b.upstream ?? "").toLowerCase().includes(q);
  const localFiltered = local.filter(match);
  const remoteFiltered = remote.filter(match);
  const recentFiltered = recent.filter((b) => !q || b.name.toLowerCase().includes(q));
  const actions = [
    {
      key: "update",
      label: "更新项目…",
      shortcut: "Ctrl+T",
      icon: Download,
      run: () => {
        closeBranchMenu();
        void doPull();
      },
    },
    {
      key: "commit",
      label: "提交…",
      shortcut: "Ctrl+K",
      icon: GitCommitVertical,
      run: () => {
        closeBranchMenu();
        openCommitPanel();
      },
    },
    {
      key: "push",
      label: "推送…",
      shortcut: "Ctrl+Shift+K",
      icon: Upload,
      run: () => {
        closeBranchMenu();
        void openPushDialog("push");
      },
    },
    {
      key: "fetch",
      label: "获取所有远端…",
      shortcut: "",
      icon: RefreshCw,
      run: () => {
        closeBranchMenu();
        void doFetch();
      },
    },
    {
      key: "new",
      label: "新建分支…",
      shortcut: "Ctrl+Alt+N",
      icon: Plus,
      run: () => setMode("new-branch"),
    },
    {
      key: "rev",
      label: "签出标记或修订…",
      shortcut: "",
      icon: Tag,
      run: () => setMode("checkout-rev"),
    },
    {
      key: "pullmode",
      label: `更新项目方式：${pullMode === "merge" ? "Merge" : "Rebase"}`,
      shortcut: "",
      icon: RefreshCw,
      run: () => setPullMode(pullMode === "merge" ? "rebase" : "merge"),
    },
  ].filter((a) => !q || a.label.toLowerCase().includes(q) || a.key.includes(q));

  if (!open) return null;

  const revFiltered = revisions.filter(
    (c) =>
      !q ||
      c.subject.toLowerCase().includes(q) ||
      c.author.toLowerCase().includes(q) ||
      c.short_hash.toLowerCase().includes(q),
  );

  const submitNewBranch = () => {
    const name = newName.trim();
    if (!name || gitBusy) return;
    void createBranch(name);
  };

  return (
    <div
      className="fade-in absolute left-0 top-full z-50 mt-1 w-[400px] overflow-hidden rounded-lg border border-border bg-elev"
      style={{ boxShadow: "var(--shadow)" }}
      role="menu"
    >
      {mode === "list" && (
        <>
          <div className="p-2 pb-1.5">
            <div className="relative">
              <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input
                ref={inputRef}
                className="field h-7 pl-8 text-[12px]"
                placeholder="搜索分支和操作"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    closeBranchMenu();
                  }
                }}
                spellCheck={false}
                autoFocus
              />
            </div>
          </div>

          {actions.length > 0 && (
            <div className="px-1.5 pb-1">
              {actions.map((a) => {
                const Icon = a.icon;
                return (
                  <button
                    key={a.key}
                    className="flex h-[27px] w-full items-center gap-2 rounded px-2 text-left text-[12px] text-primary hover:bg-hover disabled:opacity-45"
                    onClick={a.run}
                    disabled={!!gitBusy && (a.key === "push" || a.key === "update" || a.key === "fetch")}
                  >
                    <Icon size={14} className="shrink-0 text-secondary" />
                    <span className="flex-1 truncate">{a.label}</span>
                    {a.shortcut && <span className="shrink-0 text-[11px] text-muted">{a.shortcut}</span>}
                  </button>
                );
              })}
            </div>
          )}

          <div className="max-h-[420px] overflow-auto border-t border-border px-1.5 pb-2 pt-1">
            {q === "" && recentFiltered.length > 0 && (
              <div className="mb-1">
                <button
                  className="flex h-[24px] w-full items-center gap-1.5 px-1 text-left text-[11.5px] font-medium text-secondary"
                  onClick={() => setCollapsed((c) => ({ ...c, recent: !c.recent }))}
                >
                  {collapsed.recent ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  <Clock size={12} className="text-muted" />
                  最近
                </button>
                {!collapsed.recent &&
                  recentFiltered.map((b) => (
                    <BranchRow
                      key={`recent:${b.name}`}
                      branch={b}
                      current={!!b.current}
                      onCheckout={() => {
                        if (b.current) closeBranchMenu();
                        else void checkoutBranch(b.name, false);
                      }}
                    />
                  ))}
              </div>
            )}

            {localFiltered.length > 0 && (
              <div className="mb-1">
                <div className="flex h-[24px] items-center gap-1.5 px-1 text-[11.5px] font-medium text-secondary">
                  <button
                    className="flex flex-1 items-center gap-1.5 text-left"
                    onClick={() => setCollapsed((c) => ({ ...c, local: !c.local }))}
                  >
                    {collapsed.local ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                    本地
                  </button>
                  <button
                    className="icon-btn h-5 w-5"
                    title="新建分支…"
                    onClick={() => setMode("new-branch")}
                  >
                    <Plus size={12} />
                  </button>
                </div>
                {!collapsed.local &&
                  localFiltered.map((b) => (
                    <BranchRow
                      key={`local:${b.name}`}
                      branch={b}
                      current={!!b.current}
                      onCheckout={() => {
                        if (b.current) closeBranchMenu();
                        else void checkoutBranch(b.name, false);
                      }}
                      onDelete={b.current ? undefined : () => void deleteBranch(b.name)}
                    />
                  ))}
              </div>
            )}

            {remoteFiltered.length > 0 && (
              <div>
                <button
                  className="flex h-[24px] w-full items-center gap-1.5 px-1 text-left text-[11.5px] font-medium text-secondary"
                  onClick={() => setCollapsed((c) => ({ ...c, remote: !c.remote }))}
                >
                  {collapsed.remote ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                  远程
                </button>
                {!collapsed.remote &&
                  remoteFiltered.map((b) => {
                    const localName = b.name.includes("/") ? b.name.split("/").slice(1).join("/") : b.name;
                    const localBranch = local.find((x) => x.name === localName);
                    return (
                      <BranchRow
                        key={`remote:${b.name}`}
                        branch={{ ...b, upstream: null }}
                        current={!!localBranch?.current}
                        onCheckout={() => {
                          if (localBranch?.current) closeBranchMenu();
                          else void checkoutBranch(b.name, true);
                        }}
                      />
                    );
                  })}
              </div>
            )}

            {localFiltered.length === 0 && remoteFiltered.length === 0 && actions.length === 0 && (
              <div className="px-2 py-5 text-center text-[12px] text-muted">没有匹配的分支或操作</div>
            )}
          </div>
        </>
      )}

      {mode === "new-branch" && (
        <div className="p-3">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-medium text-primary">
            <button
              className="icon-btn h-6 w-6"
              title="返回"
              onClick={() => {
                setMode("list");
                patch({ branchMenuCreating: false });
              }}
            >
              <ArrowLeft size={13} />
            </button>
            新建分支
          </div>
          <div className="mb-2 text-[11.5px] text-muted">
            将基于当前分支 {gitStatus?.branch ? `「${gitStatus.branch}」` : ""} 创建并签出新分支。
          </div>
          <div className="flex gap-1.5">
            <input
              ref={newNameRef}
              className="field h-7 flex-1 font-mono text-[12px]"
              placeholder="输入新分支名称，例如 feature/new-ui"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitNewBranch();
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  closeBranchMenu();
                }
              }}
              spellCheck={false}
            />
            <button
              className="btn btn-primary btn-sm"
              disabled={!newName.trim() || !!gitBusy}
              onClick={submitNewBranch}
            >
              {gitBusy === "branch" && <Loader2 size={12} className="spin" />}
              创建
            </button>
          </div>
          {(gitBusy === "branch" || gitBusy === "checkout") && (
            <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-muted">
              <Loader2 size={12} className="spin" />
              正在创建分支…
            </div>
          )}
        </div>
      )}

      {mode === "checkout-rev" && (
        <div className="p-2">
          <div className="mb-2 flex items-center gap-2 text-[12.5px] font-medium text-primary">
            <button className="icon-btn h-6 w-6" title="返回" onClick={() => setMode("list")}>
              <ArrowLeft size={13} />
            </button>
            签出修订
          </div>
          <div className="relative mb-1.5">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
            <input
              className="field h-7 pl-8 text-[12px]"
              placeholder="搜索提交信息、作者或哈希"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              spellCheck={false}
              autoFocus
            />
          </div>
          <div className="max-h-[320px] overflow-auto">
            {revLoading ? (
              <div className="flex items-center justify-center gap-2 py-5 text-[12px] text-muted">
                <Loader2 size={13} className="spin" />
                正在读取提交…
              </div>
            ) : revError ? (
              <div className="px-2 py-4 text-[12px] text-danger">{revError}</div>
            ) : revFiltered.length === 0 ? (
              <div className="px-2 py-5 text-center text-[12px] text-muted">没有匹配的提交记录</div>
            ) : (
              revFiltered.map((c) => (
                <button
                  key={c.hash}
                  className="flex w-full items-start gap-2 rounded px-2 py-1.5 text-left hover:bg-hover"
                  onClick={() => {
                    closeBranchMenu();
                    void checkoutRevision(c.hash, c.subject);
                  }}
                  title={`${c.subject}\n${c.author} · ${absoluteTime(c.date)}\n${c.hash}`}
                >
                  <GitBranch size={13} className="mt-0.5 shrink-0 text-muted" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] text-primary">{c.subject}</span>
                    <span className="block truncate text-[10.5px] text-muted">
                      {c.author} · {absoluteTime(c.date)} · <span className="font-mono">{c.short_hash}</span>
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
