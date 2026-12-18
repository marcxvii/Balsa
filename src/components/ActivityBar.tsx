import { FolderTree, GitBranch, History, Play, Search, Terminal } from "lucide-react";
import { useApp, type SidebarView } from "../lib/store";

interface Item {
  view: SidebarView;
  label: string;
  icon: typeof FolderTree;
}

const ITEMS: Item[] = [
  { view: "files", label: "资源管理器", icon: FolderTree },
  { view: "search", label: "全局搜索", icon: Search },
  { view: "git", label: "Git 变更", icon: GitBranch },
  { view: "scripts", label: "脚本运行", icon: Play },
];

export function ActivityBar() {
  const sidebarView = useApp((s) => s.sidebarView);
  const sidebarHidden = useApp((s) => s.sidebarHidden);
  const mainView = useApp((s) => s.mainView);
  const patch = useApp((s) => s.patch);
  const gitStatus = useApp((s) => s.gitStatus);
  const tsResult = useApp((s) => s.tsResult);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomTab = useApp((s) => s.bottomTab);

  const changeCount = gitStatus?.files.length ?? 0;
  const conflictCount = gitStatus?.conflicted.length ?? 0;
  const tsErrors = tsResult?.diagnostics.filter((d) => d.severity === "error").length ?? 0;

  const openSidebarView = (view: SidebarView) => {
    if (mainView !== "editor") {
      patch({ mainView: "editor", sidebarHidden: false, sidebarView: view });
      return;
    }
    if (sidebarHidden || sidebarView !== view) {
      patch({ sidebarHidden: false, sidebarView: view });
    } else {
      patch({ sidebarHidden: true });
    }
  };

  const openLog = () => {
    patch({ mainView: "log", sidebarHidden: true });
  };

  const toggleTerminal = () => {
    if (bottomVisible && bottomTab === "terminal") patch({ bottomVisible: false });
    else patch({ bottomVisible: true, bottomTab: "terminal" });
  };

  return (
    <nav className="flex w-[46px] shrink-0 flex-col items-center gap-1 border-r border-border bg-panel py-2">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const active = mainView === "editor" && !sidebarHidden && sidebarView === item.view;
        let badge: { text: string; danger?: boolean } | null = null;
        if (item.view === "files" && tsErrors > 0) badge = { text: String(tsErrors), danger: true };
        if (item.view === "git" && changeCount > 0) {
          badge = { text: conflictCount > 0 ? `${conflictCount}!` : String(changeCount), danger: conflictCount > 0 };
        }
        return (
          <button
            key={item.view}
            className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
              active
                ? "bg-accent-bg text-accent"
                : "text-muted hover:bg-hover hover:text-primary"
            }`}
            title={item.label}
            onClick={() => openSidebarView(item.view)}
          >
            <Icon size={18} />
            {badge && (
              <span
                className={`absolute -right-0.5 -top-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none text-white ${
                  badge.danger ? "bg-danger" : "bg-accent"
                }`}
              >
                {badge.text}
              </span>
            )}
          </button>
        );
      })}

      <button
        className={`relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
          mainView === "log" ? "bg-accent-bg text-accent" : "text-muted hover:bg-hover hover:text-primary"
        }`}
        title="Git 日志（分支图）"
        onClick={openLog}
      >
        <History size={18} />
      </button>

      <button
        className={`relative mt-auto flex h-9 w-9 items-center justify-center rounded-lg transition-colors ${
          bottomVisible && bottomTab === "terminal"
            ? "bg-accent-bg text-accent"
            : "text-muted hover:bg-hover hover:text-primary"
        }`}
        title="终端面板"
        onClick={toggleTerminal}
      >
        <Terminal size={18} />
      </button>
    </nav>
  );
}
