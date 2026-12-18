import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Download,
  ExternalLink,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Loader2,
  Moon,
  RefreshCw,
  Sun,
  Terminal,
  Upload,
  X,
} from "lucide-react";
import { basename } from "../lib/fileActions";
import {
  doFetch,
  doPull,
  doPush,
  openConflictFromStatus,
  openInWebStorm,
} from "../lib/gitActions";
import { closeProject, openProject } from "../lib/projectActions";
import { useApp, type PullMode } from "../lib/store";
import { pickProjectFolder } from "./Welcome";

function OperationBadge({ operation }: { operation: string | null }) {
  if (!operation) return null;
  const label =
    operation === "merge"
      ? "合并中"
      : operation === "rebase"
        ? "变基中"
        : operation === "cherry-pick"
          ? "Cherry-pick 中"
          : operation === "revert"
            ? "Revert 中"
            : operation;
  return <span className="badge badge-danger">{label}</span>;
}

export function TopBar() {
  const projectRoot = useApp((s) => s.projectRoot);
  const projectName = useApp((s) => s.projectName);
  const recent = useApp((s) => s.recentProjects);
  const gitStatus = useApp((s) => s.gitStatus);
  const gitBusy = useApp((s) => s.gitBusy);
  const pullMode = useApp((s) => s.pullMode);
  const setPullMode = useApp((s) => s.setPullMode);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomTab = useApp((s) => s.bottomTab);
  const tabs = useApp((s) => s.tabs);
  const terminals = useApp((s) => s.terminals);
  const confirmAction = useApp((s) => s.confirmAction);
  const patch = useApp((s) => s.patch);
  const [menuOpen, setMenuOpen] = useState(false);

  const busy = !!gitBusy;

  const handleCloseProject = async () => {
    const dirty = tabs.some((t) => t.kind === "file" && t.content !== t.savedContent);
    if (dirty || terminals.length > 0) {
      const ok = await confirmAction({
        title: "关闭当前项目？",
        message: dirty
          ? "仍有未保存的文件修改，关闭项目将丢失这些修改，并结束所有终端会话。"
          : "关闭项目将结束所有内嵌终端会话。",
        confirmLabel: "关闭项目",
        danger: true,
      });
      if (!ok) return;
    }
    closeProject();
  };

  const st = gitStatus;
  const isRepo = !!st?.is_repo;

  return (
    <header className="relative z-20 flex h-[42px] shrink-0 items-center gap-2 border-b border-border bg-panel px-2">
      {/* Project switcher */}
      <div className="relative flex items-center">
        <button
          className="btn btn-ghost btn-sm h-7 max-w-[230px] px-2"
          onClick={() => setMenuOpen((v) => !v)}
          title={projectRoot ?? ""}
        >
          <FolderGit2 size={14} className="shrink-0 text-accent" />
          <span className="truncate font-medium">{projectName}</span>
          <ChevronDown size={13} className="shrink-0 text-muted" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
            <div
              className="fade-in absolute left-0 top-full z-40 mt-1 w-[320px] rounded-lg border border-border bg-elev py-1"
              style={{ boxShadow: "var(--shadow)" }}
            >
              {recent.length > 0 && (
                <>
                  <div className="px-3 pb-1 pt-1.5 text-[11px] text-muted">最近项目</div>
                  {recent.slice(0, 8).map((p) => (
                    <button
                      key={p}
                      className={`flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover ${
                        p === projectRoot ? "text-accent" : "text-primary"
                      }`}
                      title={p}
                      onClick={() => {
                        setMenuOpen(false);
                        if (p !== projectRoot) void openProject(p);
                      }}
                    >
                      <FolderGit2 size={13} className="shrink-0 text-muted" />
                      <span className="shrink-0 text-[12.5px]">{basename(p)}</span>
                      <span className="ml-auto min-w-0 truncate font-mono text-[10.5px] text-muted">
                        {p}
                      </span>
                    </button>
                  ))}
                  <div className="my-1 border-t border-border" />
                </>
              )}
              <button
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-primary hover:bg-hover"
                onClick={() => {
                  setMenuOpen(false);
                  void pickProjectFolder();
                }}
              >
                <FolderOpen size={13} />
                打开其他文件夹…
              </button>
              <button
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-primary hover:bg-hover"
                onClick={() => {
                  setMenuOpen(false);
                  void openInWebStorm();
                }}
              >
                <ExternalLink size={13} />
                在 WebStorm 中打开
              </button>
              <div className="my-1 border-t border-border" />
              <button
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12.5px] text-danger hover:bg-hover"
                onClick={() => {
                  setMenuOpen(false);
                  void handleCloseProject();
                }}
              >
                <X size={13} />
                关闭项目
              </button>
            </div>
          </>
        )}
      </div>

      {/* Git controls */}
      {isRepo && st ? (
        <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
          <div className="flex min-w-0 items-center gap-1.5 rounded-md border border-border bg-elev px-2 py-[3px] text-[12px]">
            <GitBranch size={13} className="shrink-0 text-accent" />
            <span className="max-w-[180px] truncate font-medium" title={st.branch ?? ""}>
              {st.detached ? "游离 HEAD" : (st.branch ?? "—")}
            </span>
            {st.upstream && (
              <span className="hidden max-w-[170px] truncate text-[11.5px] text-muted lg:inline" title={st.upstream}>
                → {st.upstream}
              </span>
            )}
            {st.ahead > 0 && (
              <span className="badge badge-ok" title={`领先远端 ${st.ahead} 个提交`}>
                <ArrowUp size={10} />
                {st.ahead}
              </span>
            )}
            {st.behind > 0 && (
              <span className="badge badge-warn" title={`落后远端 ${st.behind} 个提交`}>
                <ArrowDown size={10} />
                {st.behind}
              </span>
            )}
          </div>
          <OperationBadge operation={st.operation} />
          {st.conflicted.length > 0 && (
            <button
              className="btn btn-xs border-danger text-danger hover:bg-danger-bg"
              onClick={openConflictFromStatus}
              title="存在冲突文件，点击选择覆盖策略"
            >
              <CircleAlert size={12} />
              冲突 {st.conflicted.length} · 处理
            </button>
          )}
          <div className="flex items-center gap-1">
            <button className="btn btn-sm" onClick={() => void doFetch()} disabled={busy} title="git fetch --all --prune">
              {gitBusy === "fetch" ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
              Fetch
            </button>
            <div className="flex h-6 items-center overflow-hidden rounded-md border border-border bg-elev">
              <button
                className="flex h-full items-center gap-1 px-2 text-[11.5px] text-primary hover:bg-hover disabled:opacity-45"
                onClick={() => void doPull()}
                disabled={busy}
                title={pullMode === "rebase" ? "git pull --rebase" : "git pull --no-rebase --no-edit"}
              >
                {gitBusy === "pull" ? <Loader2 size={12} className="spin" /> : <Download size={12} />}
                Pull
              </button>
              <select
                className="h-full cursor-pointer border-l border-border bg-elev px-1 text-[11px] text-secondary outline-none"
                value={pullMode}
                onChange={(e) => setPullMode(e.target.value as PullMode)}
                disabled={busy}
                title="Pull 方式"
              >
                <option value="merge">merge</option>
                <option value="rebase">rebase</option>
              </select>
            </div>
            <button className="btn btn-sm btn-primary" onClick={() => void doPush()} disabled={busy} title="git push">
              {gitBusy === "push" ? <Loader2 size={12} className="spin" /> : <Upload size={12} />}
              Push
            </button>
          </div>
        </div>
      ) : (
        <div className="flex-1 text-center text-[12px] text-muted">
          {gitStatus && !gitStatus.is_repo ? "当前目录不是 Git 仓库" : ""}
        </div>
      )}

      {/* Right actions */}
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          className={`icon-btn ${bottomVisible && bottomTab === "terminal" ? "bg-accent-bg text-accent" : ""}`}
          title="切换底部终端面板"
          onClick={() => {
            if (bottomVisible && bottomTab === "terminal") patch({ bottomVisible: false });
            else patch({ bottomVisible: true, bottomTab: "terminal" });
          }}
        >
          <Terminal size={15} />
        </button>
        <button
          className="icon-btn"
          title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        >
          {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>
    </header>
  );
}
