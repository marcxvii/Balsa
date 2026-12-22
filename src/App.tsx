import { useEffect } from "react";
import { ActivityBar } from "./components/ActivityBar";
import { BottomPanel } from "./components/BottomPanel";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { ConflictDialog } from "./components/ConflictDialog";
import { DragHandle } from "./components/DragHandle";
import { EditorArea } from "./components/EditorArea";
import { GlobalSearchDialog } from "./components/GlobalSearchDialog";
import { PushDialog } from "./components/PushDialog";
import { QuickOpen } from "./components/QuickOpen";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { StatusBar } from "./components/StatusBar";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { Welcome } from "./components/Welcome";
import { closeTab, ensureFileList, saveTab } from "./lib/fileActions";
import { api } from "./lib/api";
import { doPull, openBranchMenu, openCommitPanel, openPushDialog } from "./lib/gitActions";
import { initLaunchHandling } from "./lib/launchActions";
import { openPendingWindowProject } from "./lib/projectActions";
import { getState, refreshJumpList, useApp } from "./lib/store";
import { terminalManager } from "./lib/terminals";

function ProjectLayout() {
  const sidebarHidden = useApp((s) => s.sidebarHidden);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomHeight = useApp((s) => s.bottomHeight);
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
            <EditorArea />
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
  const projectName = useApp((s) => s.projectName);
  const theme = useApp((s) => s.theme);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const editorFontSize = useApp((s) => s.editorFontSize);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    terminalManager.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    const title = projectRoot ? projectName || projectRoot : "Balsa";
    document.title = title;
    if ("__TAURI_INTERNALS__" in window) void api.setWindowTitle(title).catch(() => undefined);
  }, [projectRoot, projectName]);

  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-size", `${editorFontSize}px`);
  }, [editorFontSize]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void (async () => {
      await openPendingWindowProject();
      if (disposed) return;
      const fn = await initLaunchHandling();
      if (disposed) fn();
      else unlisten = fn;
    })();
    refreshJumpList();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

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
      if (mod && e.shiftKey && !e.altKey && key === "n") {
        e.preventDefault();
        e.stopPropagation();
        if (!s.projectRoot) return;
        s.patch({ quickOpen: !s.quickOpen });
        if (!s.quickOpen) void ensureFileList();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && key === "f") {
        if (!s.projectRoot) return;
        e.preventDefault();
        e.stopPropagation();
        s.patch({ searchPopup: { open: true, replace: false } });
        return;
      }
      if (mod && e.shiftKey && !e.altKey && key === "r") {
        if (!s.projectRoot) return;
        e.preventDefault();
        e.stopPropagation();
        s.patch({ searchPopup: { open: true, replace: true } });
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "k" && !inTerminal) {
        if (!s.projectRoot) return;
        e.preventDefault();
        e.stopPropagation();
        openCommitPanel();
        return;
      }
      if (mod && e.shiftKey && !e.altKey && key === "k" && !inTerminal) {
        if (!s.projectRoot) return;
        e.preventDefault();
        e.stopPropagation();
        void openPushDialog("push");
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "t" && !inTerminal) {
        if (!s.projectRoot || !s.gitStatus?.is_repo) return;
        e.preventDefault();
        e.stopPropagation();
        void doPull();
        return;
      }
      if (mod && e.altKey && !e.shiftKey && key === "n" && !inTerminal) {
        if (!s.projectRoot || !s.gitStatus?.is_repo) return;
        e.preventDefault();
        e.stopPropagation();
        openBranchMenu(true);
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
      if (mod && !e.shiftKey && !e.altKey && key === "e" && !inTerminal && !target?.closest?.("input, textarea, select")) {
        const tab = s.tabs.find((t) => t.id === s.activeTabId);
        if (tab && tab.kind === "file") {
          e.preventDefault();
          e.stopPropagation();
          window.dispatchEvent(new Event("balsa:toggle-edit"));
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
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "," && !inTerminal) {
        e.preventDefault();
        e.stopPropagation();
        s.patch({ settingsOpen: !s.settingsOpen });
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "j" && !inInput && !inTerminal) {
        if (!s.projectRoot) return;
        e.preventDefault();
        e.stopPropagation();
        s.patch({ bottomVisible: !s.bottomVisible });
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && key === "w" && !inInput && !inTerminal) {
        if (!s.projectRoot || !s.activeTabId) return;
        e.preventDefault();
        e.stopPropagation();
        const id = s.activeTabId;
        void closeTab(id);
        return;
      }
      if (mod && !e.altKey && !inTerminal && (key === "=" || key === "+" || key === "-" || key === "0")) {
        e.preventDefault();
        e.stopPropagation();
        if (key === "0") s.setEditorFontSize(13);
        else if (key === "-") s.setEditorFontSize(s.editorFontSize - 1);
        else s.setEditorFontSize(s.editorFontSize + 1);
        return;
      }
      if (e.altKey && !mod && !e.shiftKey && key === "z") {
        if (!s.projectRoot || inTerminal || inInput) return;
        e.preventDefault();
        e.stopPropagation();
        s.setWordWrap(!s.wordWrap);
        return;
      }
      if (e.altKey && !mod && !e.shiftKey && /^[1-4]$/.test(key)) {
        if (!s.projectRoot) return;
        const views = ["files", "git", "search", "scripts"] as const;
        e.preventDefault();
        e.stopPropagation();
        s.patch({ sidebarHidden: false, sidebarView: views[Number(key) - 1] });
        return;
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
      <GlobalSearchDialog />
      <ConflictDialog />
      <PushDialog />
      <ConfirmDialog />
      <SettingsDialog />
      <Toasts />
    </>
  );
}
