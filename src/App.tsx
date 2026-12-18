import { useEffect } from "react";
import { ActivityBar } from "./components/ActivityBar";
import { BottomPanel } from "./components/BottomPanel";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ConflictDialog } from "./components/ConflictDialog";
import { DragHandle } from "./components/DragHandle";
import { EditorArea } from "./components/EditorArea";
import { LogView } from "./components/LogView";
import { QuickOpen } from "./components/QuickOpen";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { Welcome } from "./components/Welcome";
import { ensureFileList, saveTab } from "./lib/fileActions";
import { getState, useApp } from "./lib/store";
import { terminalManager } from "./lib/terminals";

function ProjectLayout() {
  const sidebarHidden = useApp((s) => s.sidebarHidden);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomHeight = useApp((s) => s.bottomHeight);
  const mainView = useApp((s) => s.mainView);
  const patch = useApp((s) => s.patch);
  const persistLayout = useApp((s) => s.persistLayout);

  return (
    <div className="flex h-full w-full select-none flex-col overflow-hidden bg-app text-primary">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <ActivityBar />
        {!sidebarHidden && <Sidebar />}
        <main className="flex min-w-0 flex-1 flex-col">
          <div className="relative min-h-0 flex-1">
            <div
              className="absolute inset-0 flex-col"
              style={{ display: mainView === "editor" ? "flex" : "none" }}
            >
              <EditorArea />
            </div>
            {mainView === "log" && (
              <div className="absolute inset-0 flex flex-col">
                <LogView />
              </div>
            )}
          </div>
          {bottomVisible && (
            <DragHandle
              direction="y"
              value={bottomHeight}
              min={120}
              max={Math.max(200, Math.round(window.innerHeight * 0.72))}
              invert
              onChange={(v) => patch({ bottomHeight: Math.round(v) })}
              onCommit={persistLayout}
            />
          )}
          <BottomPanel />
          <StatusBar />
        </main>
      </div>
    </div>
  );
}

export default function App() {
  const projectRoot = useApp((s) => s.projectRoot);
  const theme = useApp((s) => s.theme);
  const bottomVisible = useApp((s) => s.bottomVisible);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    terminalManager.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      const s = getState();
      const target = e.target as HTMLElement | null;
      const inTerminal = !!target?.closest?.(".xterm");
      const inInput = !!target?.closest?.("input, textarea, [contenteditable='true']");

      if (mod && !e.shiftKey && !e.altKey && key === "p") {
        e.preventDefault();
        e.stopPropagation();
        if (!s.projectRoot) return;
        s.patch({ quickOpen: !s.quickOpen });
        if (!s.quickOpen) void ensureFileList();
        return;
      }
      if (mod && key === "s" && !inTerminal) {
        const tab = s.tabs.find((t) => t.id === s.activeTabId);
        if (tab && tab.kind === "file" && tab.editMode) {
          e.preventDefault();
          e.stopPropagation();
          void saveTab(tab.id);
        }
        return;
      }
      if (e.key === "Escape" && s.quickOpen) {
        e.preventDefault();
        e.stopPropagation();
        s.patch({ quickOpen: false });
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "b" && !inInput && !inTerminal) {
        if (!s.projectRoot) return;
        e.preventDefault();
        e.stopPropagation();
        s.patch({ sidebarHidden: !s.sidebarHidden });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!bottomVisible) return;
    const t1 = window.setTimeout(() => terminalManager.refitAll(), 60);
    const t2 = window.setTimeout(() => terminalManager.refitAll(), 220);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [bottomVisible]);

  return (
    <>
      {projectRoot ? <ProjectLayout /> : <Welcome />}
      <QuickOpen />
      <ConflictDialog />
      <ConfirmDialog />
      <Toasts />
    </>
  );
}
