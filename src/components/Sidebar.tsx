import { useApp, type SidebarView } from "../lib/store";
import { DragHandle } from "./DragHandle";
import { FileTree } from "./FileTree";
import { GitPanel } from "./GitPanel";
import { ScriptsPanel } from "./ScriptsPanel";
import { SearchPanel } from "./SearchPanel";

const TITLES: Record<SidebarView, string> = {
  files: "资源管理器",
  search: "搜索",
  git: "Git 变更",
  scripts: "脚本",
};

export function Sidebar() {
  const view = useApp((s) => s.sidebarView);
  const width = useApp((s) => s.sidebarWidth);
  const patch = useApp((s) => s.patch);
  const persistLayout = useApp((s) => s.persistLayout);

  return (
    <>
      <aside
        className="chrome-surface flex min-w-0 shrink-0 flex-col border-r border-border bg-panel select-none"
        style={{ width }}
      >
        {view !== "git" && view !== "files" && (
          <div className="flex h-8 shrink-0 items-center justify-between border-b border-border px-3 text-[11px] font-semibold uppercase tracking-wider text-muted">
            <span>{TITLES[view]}</span>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-hidden">
          {view === "files" && <FileTree />}
          {view === "search" && <SearchPanel />}
          {view === "git" && <GitPanel />}
          {view === "scripts" && <ScriptsPanel />}
        </div>
      </aside>
      <DragHandle
        direction="x"
        value={width}
        min={200}
        max={620}
        onChange={(v) => patch({ sidebarWidth: Math.round(v) })}
        onCommit={persistLayout}
      />
    </>
  );
}
