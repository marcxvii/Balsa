import { lazy, Suspense } from "react";
import { FileDiff, X } from "lucide-react";
import { closeTab } from "../lib/fileActions";
import { useApp, type EditorTab } from "../lib/store";
import { FileEditor } from "./FileEditor";
import { FileIcon } from "./FileIcon";

const DiffView = lazy(() => import("./DiffView").then((m) => ({ default: m.DiffView })));

function TabItem({ tab, active }: { tab: EditorTab; active: boolean }) {
  const activateTab = useApp((s) => s.activateTab);
  const dirty = tab.kind === "file" && !tab.loading && !tab.error && tab.dirty;
  return (
    <div
      className={`group relative flex h-full shrink-0 cursor-pointer items-center gap-1.5 border-r border-border pl-3 pr-1.5 text-[12.5px] ${
        active ? "bg-editor text-primary" : "bg-panel text-muted hover:bg-hover hover:text-secondary"
      }`}
      onClick={() => activateTab(tab.id)}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          void closeTab(tab.id);
        }
      }}
      title={tab.path}
    >
      {active && <span className="absolute inset-x-0 top-0 h-[2px] bg-accent" />}
      {tab.kind === "diff" ? (
        <FileDiff size={13} className="shrink-0 text-accent" />
      ) : (
        <FileIcon name={tab.title} size={13} />
      )}
      <span className="max-w-[180px] truncate">{tab.title}</span>
      {tab.kind === "diff" && <span className="badge badge-muted h-[15px] px-1 text-[9.5px]">Diff</span>}
      {tab.externalChange && <span className="h-1.5 w-1.5 rounded-full bg-warn" title="磁盘上有更新" />}
      {dirty && <span className="h-1.5 w-1.5 rounded-full bg-accent" title="未保存" />}
      <button
        className={`icon-btn h-5 w-5 shrink-0 ${active ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
        title="关闭标签页"
        onClick={(e) => {
          e.stopPropagation();
          void closeTab(tab.id);
        }}
      >
        <X size={12} />
      </button>
    </div>
  );
}

function EmptyEditor() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-editor text-muted select-none">
      <div
        className="flex h-14 w-14 items-center justify-center rounded-2xl text-[26px] font-bold text-white opacity-90"
        style={{ background: "linear-gradient(135deg, var(--accent) 0%, var(--accent-hover) 100%)" }}
      >
        B
      </div>
      <div className="text-[13px] text-secondary">从左侧打开文件开始工作</div>
      <div className="flex items-center gap-2 text-[11.5px]">
        <span className="kbd">Ctrl / Cmd + P</span>
        <span>快速打开文件</span>
        <span className="text-border-strong">·</span>
        <span className="kbd">Ctrl / Cmd + S</span>
        <span>保存当前文件</span>
      </div>
    </div>
  );
}

export function EditorArea() {
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const active = tabs.find((t) => t.id === activeTabId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      {tabs.length > 0 && (
        <div className="flex h-[35px] shrink-0 items-stretch overflow-x-auto overflow-y-hidden border-b border-border bg-panel select-none">
          {tabs.map((t) => (
            <TabItem key={t.id} tab={t} active={t.id === activeTabId} />
          ))}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        {!active && <EmptyEditor />}
        {active?.kind === "diff" && (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center text-[12px] text-muted">正在加载差异视图…</div>
            }
          >
            <DiffView key={active.id} tab={active} />
          </Suspense>
        )}
        <FileEditor
          tab={active?.kind === "file" ? active : null}
          detached={tabs.length === 0}
        />
      </div>
    </div>
  );
}
