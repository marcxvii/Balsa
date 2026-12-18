import { FolderTree, GitCommitVertical, History, Play, Search, Terminal } from "lucide-react";
import { openLogTab } from "../lib/gitActions";
import { useApp, type SidebarView } from "../lib/store";

interface Item {
  view: SidebarView;
  label: string;
  shortcut: string;
  icon: typeof FolderTree;
}

const ITEMS: Item[] = [
  { view: "files", label: "项目", shortcut: "Alt+1", icon: FolderTree },
  { view: "git", label: "提交", shortcut: "Alt+2", icon: GitCommitVertical },
  { view: "search", label: "全局搜索", shortcut: "Alt+3", icon: Search },
];

export function ActivityBar() {
  const sidebarView = useApp((s) => s.sidebarView);
  const sidebarHidden = useApp((s) => s.sidebarHidden);
  const patch = useApp((s) => s.patch);
  const gitStatus = useApp((s) => s.gitStatus);
  const tsResult = useApp((s) => s.tsResult);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomTab = useApp((s) => s.bottomTab);

  const changeCount = gitStatus?.files.length ?? 0;
  const conflictCount = gitStatus?.conflicted.length ?? 0;
  const tsErrors = tsResult?.diagnostics.filter((d) => d.severity === "error").length ?? 0;

  const openSidebarView = (view: SidebarView) => {
    if (sidebarHidden || sidebarView !== view) {
      patch({ sidebarHidden: false, sidebarView: view });
    } else {
      patch({ sidebarHidden: true });
    }
  };

  const toggleLog = () => {
    if (bottomVisible && bottomTab === "log") patch({ bottomVisible: false });
    else openLogTab();
  };

  const toggleTerminal = () => {
    if (bottomVisible && bottomTab === "terminal") patch({ bottomVisible: false });
    else patch({ bottomVisible: true, bottomTab: "terminal" });
  };

  return (
    <nav className="chrome-surface flex w-[42px] shrink-0 flex-col items-center gap-0.5 border-r border-border bg-panel py-1.5">
      {ITEMS.map((item) => {
        const Icon = item.icon;
        const active = !sidebarHidden && sidebarView === item.view;
        let badge: { text: string; danger?: boolean } | null = null;
        if (item.view === "files" && tsErrors > 0) badge = { text: String(tsErrors), danger: true };
        if (item.view === "git" && changeCount > 0) {
          badge = { text: conflictCount > 0 ? `${conflictCount}!` : String(changeCount), danger: conflictCount > 0 };
        }
        return (
          <button
            key={item.view}
            className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-md transition-colors ${
              active ? "bg-accent-bg text-accent" : "text-muted hover:bg-hover hover:text-primary"
            }`}
            title={`${item.label} (${item.shortcut})`}
            onClick={() => openSidebarView(item.view)}
          >
            <Icon size={18} strokeWidth={1.8} />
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
        className={`relative mt-auto flex h-[34px] w-[34px] items-center justify-center rounded-md transition-colors ${
          !sidebarHidden && sidebarView === "scripts"
            ? "bg-accent-bg text-accent"
            : "text-muted hover:bg-hover hover:text-primary"
        }`}
        title="脚本运行 (Alt+4)"
        onClick={() => openSidebarView("scripts")}
      >
        <Play size={18} strokeWidth={1.8} />
      </button>

      <button
        className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-md transition-colors ${
          bottomVisible && bottomTab === "terminal"
            ? "bg-accent-bg text-accent"
            : "text-muted hover:bg-hover hover:text-primary"
        }`}
        title="终端工具窗口"
        onClick={toggleTerminal}
      >
        <Terminal size={18} strokeWidth={1.8} />
      </button>

      <button
        className={`relative flex h-[34px] w-[34px] items-center justify-center rounded-md transition-colors ${
          bottomVisible && bottomTab === "log"
            ? "bg-accent-bg text-accent"
            : "text-muted hover:bg-hover hover:text-primary"
        }`}
        title="Git 日志（底部工具窗口）"
        onClick={toggleLog}
      >
        <History size={18} strokeWidth={1.8} />
      </button>
    </nav>
  );
}
