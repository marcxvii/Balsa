import { useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  GitCommitVertical,
  Loader2,
  Plus,
  Settings,
  Star,
  Terminal,
  Upload,
  X,
} from "lucide-react";
import { basename } from "../lib/fileActions";
import {
  closeBranchMenu,
  doPull,
  openBranchMenu,
  openCommitPanel,
  openConflictFromStatus,
  openInWebStorm,
  openPushDialog,
} from "../lib/gitActions";
import { closeProject, openFavoriteProject } from "../lib/projectActions";
import logo from "../assets/logo.png";
import { normalizeFavoritePath, useApp } from "../lib/store";
import { BranchMenu } from "./BranchMenu";
import { ThemeMenu } from "./ThemeMenu";
import { pickFavoriteFolder, pickProjectFolder } from "./Welcome";

const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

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
  return <span className="badge badge-danger h-[18px] px-1.5 text-[10px]">{label}</span>;
}

export function TopBar() {
  const projectRoot = useApp((s) => s.projectRoot);
  const projectName = useApp((s) => s.projectName);
  const favorites = useApp((s) => s.favoriteProjects);
  const addFavorite = useApp((s) => s.addFavorite);
  const removeFavorite = useApp((s) => s.removeFavorite);
  const toast = useApp((s) => s.toast);
  const gitStatus = useApp((s) => s.gitStatus);
  const gitBusy = useApp((s) => s.gitBusy);
  const branchMenuOpen = useApp((s) => s.branchMenuOpen);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomTab = useApp((s) => s.bottomTab);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const terminals = useApp((s) => s.terminals);
  const confirmAction = useApp((s) => s.confirmAction);
  const patch = useApp((s) => s.patch);
  const [menuOpen, setMenuOpen] = useState(false);

  const busy = !!gitBusy;
  const st = gitStatus;
  const isRepo = !!st?.is_repo;

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  let centerTitle = "";
  if (activeTab) {
    if (activeTab.kind === "file" && projectRoot) {
      const sep = isWindows ? "\\" : "/";
      const abs = `${projectRoot.replace(/[\\/]+$/, "")}${sep}${activeTab.path.replace(/\//g, sep)}`;
      centerTitle = `${activeTab.title} [${abs}]`;
    } else {
      centerTitle = activeTab.title;
    }
  }

  const handleCloseProject = async () => {
    const dirty = tabs.some((t) => t.kind === "file" && t.dirty);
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

  return (
    <header className="chrome-surface relative z-30 flex h-[40px] shrink-0 items-center gap-1.5 border-b border-border bg-panel px-2">
      {/* Project switcher */}
      <div className="relative flex items-center">
        <img
          src={logo}
          alt="Balsa"
          className="mr-0.5 h-[22px] w-[22px] shrink-0 select-none object-contain"
          draggable={false}
        />
        <button
          className="btn btn-ghost btn-sm h-7 max-w-[210px] px-1.5"
          onClick={() => {
            closeBranchMenu();
            setMenuOpen((v) => !v);
          }}
          title={projectRoot ?? ""}
        >
          <span className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-[4px] bg-accent/15 text-[10px] font-bold text-accent">
            {projectName ? projectName.slice(0, 1).toUpperCase() : "B"}
          </span>
          <span className="truncate font-medium">{projectName}</span>
          <ChevronDown size={13} className="shrink-0 text-muted" />
        </button>
        {menuOpen && (
          <>
            <div className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
            <div
              className="fade-in absolute left-0 top-full z-40 mt-1 w-[330px] rounded-lg border border-border bg-elev py-1"
              style={{ boxShadow: "var(--shadow)" }}
            >
              <div className="flex items-center justify-between px-3 pb-1 pt-1.5">
                <span className="text-[11px] font-medium text-muted">常用项目</span>
                <button
                  className="flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
                  title="添加常用项目"
                  onClick={() => {
                    setMenuOpen(false);
                    void pickFavoriteFolder();
                  }}
                >
                  <Plus size={11} />
                  添加
                </button>
              </div>
              {favorites.length === 0 ? (
                <div className="px-3 pb-1.5 text-[11.5px] text-muted">还没有常用项目</div>
              ) : (
                favorites.map((p) => (
                  <div
                    key={p}
                    className={`group flex items-center gap-1 px-1.5 ${
                      normalizeFavoritePath(p) === normalizeFavoritePath(projectRoot ?? "")
                        ? "text-accent"
                        : "text-primary"
                    } hover:bg-hover`}
                    title={p}
                  >
                    <button
                      className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1.5 text-left"
                      onClick={() => {
                        setMenuOpen(false);
                        void openFavoriteProject(p);
                      }}
                    >
                      <span className="flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[4px] bg-accent/15 text-[10px] font-bold text-accent">
                        {(basename(p) || "P").slice(0, 1).toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px]">{basename(p)}</span>
                        <span className="block truncate font-mono text-[10.5px] text-muted">{p}</span>
                      </span>
                    </button>
                    <button
                      className="icon-btn h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100"
                      title="从常用项目移除"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFavorite(p);
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))
              )}
              {projectRoot &&
                !favorites.some((p) => normalizeFavoritePath(p) === normalizeFavoritePath(projectRoot)) && (
                  <button
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-secondary hover:bg-hover hover:text-primary"
                    onClick={() => {
                      addFavorite(projectRoot);
                      toast(`已添加到常用项目: ${projectName}`, "success");
                    }}
                  >
                    <Star size={13} />
                    将当前项目添加到常用项目
                  </button>
                )}
              <div className="my-1 border-t border-border" />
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

      {/* Branch widget + VCS actions */}
      {isRepo && st && (
        <div className="relative flex items-center gap-0.5">
          <button
            className={`btn btn-ghost btn-sm h-7 max-w-[220px] gap-1.5 px-1.5 ${
              branchMenuOpen ? "bg-hover text-primary" : ""
            }`}
            title={
              st.upstream
                ? `当前分支：${st.branch ?? "游离 HEAD"}\n上游分支：${st.upstream}`
                : `当前分支：${st.branch ?? "游离 HEAD"}（未设置上游分支）`
            }
            onClick={() => {
              setMenuOpen(false);
              if (branchMenuOpen) closeBranchMenu();
              else openBranchMenu(false);
            }}
          >
            <GitBranch size={14} className="shrink-0 text-accent" />
            <span className="truncate font-medium">{st.detached ? "游离 HEAD" : (st.branch ?? "—")}</span>
            {st.ahead > 0 && (
              <span className="flex shrink-0 items-center text-[11px] text-ok" title={`领先远端 ${st.ahead} 个提交`}>
                <ArrowUp size={10} />
                {st.ahead}
              </span>
            )}
            {st.behind > 0 && (
              <span className="flex shrink-0 items-center text-[11px] text-warn" title={`落后远端 ${st.behind} 个提交`}>
                <ArrowDown size={10} />
                {st.behind}
              </span>
            )}
            <ChevronDown size={13} className="shrink-0 text-muted" />
          </button>
          {branchMenuOpen && <div className="fixed inset-0 z-40" onClick={() => closeBranchMenu()} />}
          <BranchMenu />
        </div>
      )}

      {isRepo && st && (
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            className="icon-btn h-7 w-7"
            onClick={() => void doPull()}
            disabled={busy}
            title="更新项目 (Ctrl+T)"
          >
            {gitBusy === "pull" ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
          </button>
          <button
            className="icon-btn h-7 w-7"
            onClick={() => openCommitPanel()}
            disabled={busy}
            title="提交… (Ctrl+K)"
          >
            <GitCommitVertical size={16} />
          </button>
          <button
            className="icon-btn h-7 w-7"
            onClick={() => void openPushDialog("push")}
            disabled={busy}
            title="推送… (Ctrl+Shift+K)"
          >
            {gitBusy === "push" ? <Loader2 size={15} className="spin" /> : <Upload size={15} />}
          </button>
          <OperationBadge operation={st.operation} />
          {st.conflicted.length > 0 && (
            <button
              className="btn btn-xs ml-0.5 border-danger text-danger hover:bg-danger-bg"
              onClick={openConflictFromStatus}
              title="存在冲突文件，点击选择覆盖策略"
            >
              <CircleAlert size={12} />
              冲突 {st.conflicted.length}
            </button>
          )}
        </div>
      )}

      {/* Center title (active editor / diff tab) */}
      <div className="min-w-0 flex-1 px-2 text-center">
        <span className="inline-block max-w-full truncate text-[12.5px] text-secondary" title={centerTitle}>
          {centerTitle}
        </span>
      </div>

      {/* Right actions */}
      <div className="flex shrink-0 items-center gap-0.5">
        <button
          className={`icon-btn ${bottomVisible && bottomTab === "terminal" ? "bg-accent-bg text-accent" : ""}`}
          title="终端工具窗口"
          onClick={() => {
            if (bottomVisible && bottomTab === "terminal") patch({ bottomVisible: false });
            else patch({ bottomVisible: true, bottomTab: "terminal" });
          }}
        >
          <Terminal size={15} />
        </button>
        <button
          className="icon-btn"
          title="设置 (Ctrl+,)"
          onClick={() => patch({ settingsOpen: true })}
        >
          <Settings size={15} />
        </button>
        <ThemeMenu />
      </div>
    </header>
  );
}
