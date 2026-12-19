import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { openSearchPanel } from "@codemirror/search";
import { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Eye, FileCode2, Hash, Loader2, Pencil, Save, Search, TriangleAlert, WrapText } from "lucide-react";
import {
  buildScriptGutter,
  createFileState,
  detectIndentation,
  diagnosticsTransaction,
  flashLines,
  flushTab,
  getCachedEditorState,
  getTabScroll,
  markEditorTabDirty,
  readOnlyCompartment,
  readOnlyExtension,
  registerTabCallbacks,
  registerTabFlush,
  saveTabScroll,
  scriptGutterCompartment,
  setActiveEditorTab,
  setCachedEditorState,
  wrapCompartment,
  wrapExtension,
  type EditorCallbacks,
} from "../lib/cm";
import {
  acceptExternalVersion,
  basename,
  dismissExternalChange,
  isMarkdownPath,
  normalizePath,
  reloadTabFromDisk,
  saveTab,
  scheduleAutoSave,
  toggleEditMode,
} from "../lib/fileActions";
import { getState, useApp, type EditorTab } from "../lib/store";
import { terminalManager } from "../lib/terminals";
import type { PackageInfo } from "../types";

const MarkdownPreview = lazy(() => import("./MarkdownPreview").then((m) => ({ default: m.MarkdownPreview })));

function jumpTo(view: EditorView, lineNo: number, column: number | null) {
  const line = Math.min(view.state.doc.lines, Math.max(1, lineNo));
  const info = view.state.doc.line(line);
  const col = Math.min(info.length, Math.max(0, (column ?? 1) - 1));
  const pos = info.from + col;
  view.dispatch({
    selection: { anchor: pos },
    effects: EditorView.scrollIntoView(pos, { y: "center" }),
  });
  flashLines(view, line);
  view.focus();
}

const CURSOR_SYNC_MS = 60;

export function FileEditor({ tab, detached }: { tab: EditorTab | null; detached: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const currentTabIdRef = useRef<string | null>(null);
  const activeTabRef = useRef<EditorTab | null>(tab);
  activeTabRef.current = tab;
  const revRef = useRef(0);
  const suppressRef = useRef(false);
  const readerCleanupRef = useRef<(() => void) | null>(null);
  const callbacksCleanupRef = useRef<(() => void) | null>(null);
  const cursorTimerRef = useRef<number | null>(null);
  const pendingCursorRef = useRef<{ line: number; column: number } | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const restoreRafRef = useRef<number | null>(null);
  const scrollHandlerRef = useRef<(() => void) | null>(null);
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoValue, setGotoValue] = useState("");
  const readonlyHintAtRef = useRef(0);

  const tsResult = useApp((s) => s.tsResult);
  const packages = useApp((s) => s.packages);
  const wordWrap = useApp((s) => s.wordWrap);
  const setWordWrap = useApp((s) => s.setWordWrap);
  const tabId = tab?.id ?? null;
  const path = tab?.path ?? "";
  const isMd = tab ? isMarkdownPath(tab.path) : false;
  const preview = isMd && !!tab?.preview && !tab.loading && !tab.error;
  const indentLabel = useMemo(
    () => detectIndentation(tab?.savedContent || tab?.content || "").label,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tab?.path, tab?.savedContent],
  );

  const pushCursor = (line: number, column: number, immediate = false) => {
    pendingCursorRef.current = { line, column };
    if (immediate) {
      if (cursorTimerRef.current != null) {
        window.clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
      const s = getState();
      if (s.cursor.line !== line || s.cursor.column !== column) {
        s.patch({ cursor: { line, column } });
      }
      pendingCursorRef.current = null;
      return;
    }
    if (cursorTimerRef.current != null) return;
    cursorTimerRef.current = window.setTimeout(() => {
      cursorTimerRef.current = null;
      const p = pendingCursorRef.current;
      pendingCursorRef.current = null;
      if (!p) return;
      const s = getState();
      if (s.cursor.line !== p.line || s.cursor.column !== p.column) s.patch({ cursor: p });
    }, CURSOR_SYNC_MS);
  };

  const callbacksRef = useRef<EditorCallbacks | null>(null);
  if (!callbacksRef.current) {
    callbacksRef.current = {
      onDocChange: () => {
        if (suppressRef.current) return;
        const id = currentTabIdRef.current;
        if (!id) return;
        markEditorTabDirty(id, true);
        const s = getState();
        const cur = s.tabs.find((t) => t.id === id);
        if (cur && !cur.dirty) s.patchTab(id, { dirty: true });
        if (cur && cur.editMode && !cur.externalChange) scheduleAutoSave(id);
      },
      onUpdate: (state) => {
        const id = currentTabIdRef.current;
        if (!id) return;
        setCachedEditorState(id, state, revRef.current);
      },
      onCursor: (line, column) => pushCursor(line, column),
    };
  }

  const cancelScrollRaf = () => {
    if (scrollRafRef.current != null) {
      window.cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  };

  const cancelRestoreRaf = () => {
    if (restoreRafRef.current != null) {
      window.cancelAnimationFrame(restoreRafRef.current);
      restoreRafRef.current = null;
    }
  };

  const saveCurrentScroll = () => {
    const id = currentTabIdRef.current;
    const view = viewRef.current;
    if (!id || !view) return;
    saveTabScroll(id, view.scrollDOM.scrollTop, view.scrollDOM.scrollLeft);
  };

  const restoreScroll = (id: string, resetIfMissing: boolean) => {
    const view = viewRef.current;
    if (!view) return;
    const apply = () => {
      if (viewRef.current !== view || currentTabIdRef.current !== id) return;
      const pos = getTabScroll(id);
      if (pos) {
        view.scrollDOM.scrollTop = pos.top;
        view.scrollDOM.scrollLeft = pos.left;
      } else if (resetIfMissing) {
        view.scrollDOM.scrollTop = 0;
        view.scrollDOM.scrollLeft = 0;
      }
    };
    apply();
    cancelRestoreRaf();
    restoreRafRef.current = window.requestAnimationFrame(() => {
      restoreRafRef.current = null;
      apply();
    });
  };

  const detachCurrent = () => {
    cancelScrollRaf();
    cancelRestoreRaf();
    if (cursorTimerRef.current != null) {
      window.clearTimeout(cursorTimerRef.current);
      cursorTimerRef.current = null;
    }
    pendingCursorRef.current = null;
    readerCleanupRef.current?.();
    readerCleanupRef.current = null;
    callbacksCleanupRef.current?.();
    callbacksCleanupRef.current = null;
    setActiveEditorTab(null);
    currentTabIdRef.current = null;
    revRef.current = 0;
  };

  const openGotoLine = () => {
    const cur = activeTabRef.current;
    if (!cur || cur.loading || cur.error) return;
    setGotoValue("");
    setGotoOpen(true);
  };

  const closeGotoLine = () => {
    setGotoOpen(false);
    viewRef.current?.focus();
  };

  const submitGotoLine = (e: FormEvent) => {
    e.preventDefault();
    const view = viewRef.current;
    const match = gotoValue.trim().match(/^(\d+)(?:[:,\s]+(\d+))?$/);
    if (!view || !match) return;
    jumpTo(view, Number(match[1]), match[2] ? Number(match[2]) : null);
    setGotoOpen(false);
  };

  // Keep a single EditorView alive and swap EditorState per tab.
  useLayoutEffect(() => {
    if (detached) {
      detachCurrent();
      return;
    }
    if (!tab) {
      const oldId = currentTabIdRef.current;
      if (oldId && !getState().tabs.some((t) => t.id === oldId)) {
        detachCurrent();
      } else if (oldId) {
        saveCurrentScroll();
      }
      return;
    }
    if (tab.loading || tab.error) return;
    const cur = getState().tabs.find((t) => t.id === tab.id);
    if (!cur || cur.loading || cur.error) return;
    if (currentTabIdRef.current === cur.id) return;

    const oldId = currentTabIdRef.current;
    if (oldId && oldId !== cur.id) {
      if (getState().tabs.some((t) => t.id === oldId)) saveCurrentScroll();
      cancelScrollRaf();
      cancelRestoreRaf();
      readerCleanupRef.current?.();
      readerCleanupRef.current = null;
      callbacksCleanupRef.current?.();
      callbacksCleanupRef.current = null;
    }

    revRef.current = cur.rev;
    currentTabIdRef.current = cur.id;
    setActiveEditorTab(cur.id);
    callbacksCleanupRef.current = registerTabCallbacks(cur.id, callbacksRef.current!);

    const currentWrap = getState().wordWrap;
    const cached = getCachedEditorState(cur.id, cur.rev);
    const state = cached
      ? cached.update({
          effects: [
            wrapCompartment.reconfigure(wrapExtension(currentWrap)),
            readOnlyCompartment.reconfigure(readOnlyExtension(cur.editMode)),
          ],
        }).state
      : createFileState({
          tabId: cur.id,
          doc: cur.content,
          path: cur.path,
          editMode: cur.editMode,
          wordWrap: currentWrap,
          callbacks: callbacksRef.current!,
        });

    let view = viewRef.current;
    if (view) {
      view.setState(state);
    } else {
      const host = hostRef.current;
      if (!host) return;
      view = new EditorView({ state, parent: host });
      viewRef.current = view;
      const onScroll = () => {
        if (scrollRafRef.current != null) return;
        const id = currentTabIdRef.current;
        if (!id) return;
        scrollRafRef.current = window.requestAnimationFrame(() => {
          scrollRafRef.current = null;
          if (currentTabIdRef.current !== id) return;
          const v = viewRef.current;
          if (!v) return;
          saveTabScroll(id, v.scrollDOM.scrollTop, v.scrollDOM.scrollLeft);
        });
      };
      scrollHandlerRef.current = onScroll;
      view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    }

    setCachedEditorState(cur.id, view.state, cur.rev);
    markEditorTabDirty(cur.id, cur.dirty);
    readerCleanupRef.current = registerTabFlush(
      cur.id,
      () => viewRef.current?.state.doc.toString() ?? "",
    );
    restoreScroll(cur.id, true);
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    pushCursor(line.number, head - line.from + 1, true);
    if (!cur.preview) view.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, tab?.loading, tab?.error, detached]);

  // Restore scroll when returning from preview/loading to the editor surface.
  useLayoutEffect(() => {
    if (!tab || tab.loading || tab.error || preview) return;
    if (currentTabIdRef.current !== tab.id) return;
    restoreScroll(tab.id, false);
    viewRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, tab?.preview, tab?.loading, tab?.error]);

  // Unmount: save scroll and tear down the persistent view.
  useEffect(() => {
    return () => {
      saveCurrentScroll();
      cancelScrollRaf();
      cancelRestoreRaf();
      if (cursorTimerRef.current != null) {
        window.clearTimeout(cursorTimerRef.current);
        cursorTimerRef.current = null;
      }
      readerCleanupRef.current?.();
      readerCleanupRef.current = null;
      callbacksCleanupRef.current?.();
      callbacksCleanupRef.current = null;
      setActiveEditorTab(null);
      currentTabIdRef.current = null;
      const view = viewRef.current;
      if (view) {
        if (scrollHandlerRef.current) {
          view.scrollDOM.removeEventListener("scroll", scrollHandlerRef.current);
          scrollHandlerRef.current = null;
        }
        view.destroy();
      }
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Status bar cursor position opens the go-to-line dialog.
  useEffect(() => {
    const onGoto = () => openGotoLine();
    window.addEventListener("balsa:goto-line", onGoto);
    return () => window.removeEventListener("balsa:goto-line", onGoto);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Apply content revisions coming from outside the editor (reload / discard).
  useEffect(() => {
    if (!tab) return;
    const view = viewRef.current;
    if (!view || currentTabIdRef.current !== tab.id) return;
    const cur = getState().tabs.find((t) => t.id === tab.id);
    if (!cur || cur.loading || cur.error) return;
    if (revRef.current === cur.rev) return;
    revRef.current = cur.rev;
    if (view.state.doc.toString() !== cur.content) {
      suppressRef.current = true;
      try {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: cur.content },
          annotations: Transaction.addToHistory.of(false),
        });
      } finally {
        suppressRef.current = false;
      }
    }
    markEditorTabDirty(cur.id, cur.dirty);
    setCachedEditorState(cur.id, view.state, cur.rev);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.rev, tabId]);

  // Read-only / editable compartment.
  useEffect(() => {
    if (!tab) return;
    const view = viewRef.current;
    if (!view || currentTabIdRef.current !== tab.id) return;
    view.dispatch({
      effects: readOnlyCompartment.reconfigure(readOnlyExtension(tab.editMode)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.editMode, tabId]);

  // Word wrap toggle.
  useEffect(() => {
    if (!tab) return;
    const view = viewRef.current;
    if (!view || currentTabIdRef.current !== tab.id) return;
    view.dispatch({ effects: wrapCompartment.reconfigure(wrapExtension(wordWrap)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wordWrap, tabId]);

  // TypeScript diagnostics for this file.
  useEffect(() => {
    if (!tab) return;
    const view = viewRef.current;
    if (!view || currentTabIdRef.current !== tab.id) return;
    const normPath = normalizePath(path);
    const diags = (tsResult?.diagnostics ?? []).filter((d) => normalizePath(d.file) === normPath);
    view.dispatch(diagnosticsTransaction(view.state, diags));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tsResult, path, tab?.rev, tab?.loading, tabId]);

  // Script run gutter for package.json.
  const pkg = (() => {
    if (!tab || basename(path).toLowerCase() !== "package.json") return undefined;
    const norm = normalizePath(path);
    return packages.find(
      (p: PackageInfo) =>
        normalizePath(p.dir ? `${p.dir}/package.json` : "package.json") === norm,
    );
  })();
  const pkgRef = useRef<PackageInfo | undefined>(pkg);
  pkgRef.current = pkg;
  useEffect(() => {
    if (!tab) return;
    const view = viewRef.current;
    if (!view || currentTabIdRef.current !== tab.id) return;
    const current = pkgRef.current;
    if (basename(path).toLowerCase() !== "package.json" || !current) {
      view.dispatch({ effects: scriptGutterCompartment.reconfigure([]) });
      return;
    }
    const ext = buildScriptGutter(current.scripts, (name) => {
      const p = pkgRef.current;
      if (p) void terminalManager.runScriptFromPackage(p, name);
    });
    view.dispatch({ effects: scriptGutterCompartment.reconfigure(ext) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pkg, path, tab?.loading, tabId]);

  // Jump to a requested line/column.
  useEffect(() => {
    if (!tab || tab.loading || tab.jumpLine == null) return;
    if (tab.preview) {
      getState().patchTab(tab.id, { preview: false });
      return;
    }
    const view = viewRef.current;
    if (!view || currentTabIdRef.current !== tab.id) return;
    jumpTo(view, tab.jumpLine, tab.jumpColumn);
    getState().patchTab(tab.id, { jumpLine: null, jumpColumn: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab?.jumpSeq, tab?.jumpLine, tab?.jumpColumn, tab?.loading, tabId, tab?.preview]);

  const exitEditMode = async (id: string) => {
    const cur = getState().tabs.find((t) => t.id === id);
    if (!cur) return;
    const latest = flushTab(id) ?? cur.content;
    if (latest !== cur.savedContent) {
      const ok = await getState().confirmAction({
        title: "退出编辑模式？",
        message: "当前有未保存的修改，退出编辑模式将丢弃这些修改。",
        confirmLabel: "丢弃并退出",
        danger: true,
      });
      if (!ok) return;
      const still = getState().tabs.find((t) => t.id === id);
      if (!still) return;
      getState().patchTab(id, {
        editMode: false,
        content: still.savedContent,
        dirty: false,
        rev: still.rev + 1,
        externalChange: false,
        externalContent: null,
        externalEol: null,
        externalBom: null,
        externalMtime: null,
      });
      markEditorTabDirty(id, false);
    } else {
      getState().patchTab(id, { editMode: false, dirty: false, content: latest });
      markEditorTabDirty(id, false);
    }
  };

  const toggleEdit = () => {
    if (!tab) return;
    if (tab.editMode) void exitEditMode(tab.id);
    else toggleEditMode(tab.id);
  };

  const togglePreview = () => {
    if (!tab) return;
    const cur = getState().tabs.find((t) => t.id === tab.id);
    if (!cur || cur.loading || cur.error) return;
    if (!cur.preview) {
      const latest = flushTab(cur.id) ?? cur.content;
      setGotoOpen(false);
      getState().patchTab(
        cur.id,
        latest !== cur.content ? { content: latest, preview: true } : { preview: true },
      );
    } else {
      getState().patchTab(cur.id, { preview: false });
    }
  };

  const enterEdit = (id: string) => {
    const cur = getState().tabs.find((t) => t.id === id);
    if (!cur || cur.loading || cur.error) return;
    if (cur.preview) getState().patchTab(id, { preview: false });
    if (!cur.editMode) toggleEditMode(id);
  };

  useEffect(() => {
    const onToggle = () => {
      const active = activeTabRef.current;
      if (!active) return;
      const cur = getState().tabs.find((t) => t.id === active.id);
      if (!cur || cur.kind !== "file" || cur.loading || cur.error) return;
      if (cur.editMode) void exitEditMode(cur.id);
      else enterEdit(cur.id);
    };
    window.addEventListener("balsa:toggle-edit", onToggle);
    return () => window.removeEventListener("balsa:toggle-edit", onToggle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const showEditor = !!tab && !tab.error && !preview;

  return (
    <div
      className={tab ? "flex h-full min-h-0 flex-1 flex-col bg-editor" : "hidden"}
      onKeyDownCapture={(e) => {
        if (!tab) return;
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === "g") {
            e.preventDefault();
            e.stopPropagation();
            openGotoLine();
          } else if (key === "f") {
            if (preview) {
              e.preventDefault();
              e.stopPropagation();
              window.dispatchEvent(new Event("balsa:md-find-open"));
              return;
            }
            const view = viewRef.current;
            if (!view) return;
            e.preventDefault();
            e.stopPropagation();
            openSearchPanel(view);
          } else if (key === "r") {
            if (preview) {
              e.preventDefault();
              e.stopPropagation();
              window.dispatchEvent(new Event("balsa:md-find-open"));
              return;
            }
            const view = viewRef.current;
            if (!view) return;
            e.preventDefault();
            e.stopPropagation();
            openSearchPanel(view);
            window.requestAnimationFrame(() => {
              const input = view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]");
              input?.focus();
              input?.select();
            });
          }
        }
        if (
          !tab.editMode &&
          e.key.length === 1 &&
          !e.ctrlKey &&
          !e.metaKey &&
          !e.altKey
        ) {
          const now = Date.now();
          if (now - readonlyHintAtRef.current > 2500) {
            readonlyHintAtRef.current = now;
            getState().toast("当前为只读模式，点击右下角「编辑」或按 Ctrl+E 进入编辑", "info");
          }
        }
      }}
    >
      {tab?.externalChange && tabId && (
        <div className="flex shrink-0 items-center gap-2 border-b border-warn/40 bg-warn-bg px-3 py-1.5 text-[12px] text-warn select-none">
          <TriangleAlert size={14} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">该文件已在磁盘上被修改，而当前标签有未保存的编辑。</span>
          <button
            className="btn btn-xs"
            onClick={() => acceptExternalVersion(tabId)}
            title="用磁盘上的新内容覆盖当前编辑器内容"
          >
            载入磁盘版本
          </button>
          <button
            className="btn btn-xs btn-primary"
            onClick={() => void saveTab(tabId, true)}
            title="用当前编辑器内容覆盖磁盘上的外部修改"
          >
            强制覆盖保存
          </button>
          <button
            className="btn btn-xs btn-ghost"
            onClick={() => void reloadTabFromDisk(tabId, true)}
            title="重新读取磁盘内容并放弃当前编辑"
          >
            重新加载
          </button>
          <button className="btn btn-xs btn-ghost" onClick={() => dismissExternalChange(tabId)}>
            保留我的编辑
          </button>
        </div>
      )}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div className={showEditor ? "relative min-h-0 flex-1 overflow-hidden" : "hidden"}>
          <div ref={hostRef} className="absolute inset-0 overflow-hidden" />
          {tab && gotoOpen && (
            <form
              className="popover fade-in absolute right-3 top-2 z-20 flex items-center gap-1.5 px-2 py-1.5"
              onSubmit={submitGotoLine}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  closeGotoLine();
                }
              }}
            >
              <span className="whitespace-nowrap text-[11.5px] text-secondary">跳转到行</span>
              <input
                autoFocus
                aria-label="行号"
                className="field h-6 w-24 px-1.5 font-mono text-[12px]"
                placeholder={`1 – ${viewRef.current?.state.doc.lines ?? 1}`}
                value={gotoValue}
                onChange={(e) => setGotoValue(e.target.value)}
              />
            </form>
          )}
          {tab?.loading && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-editor text-[12.5px] text-muted">
              <Loader2 size={14} className="spin" />
              正在读取文件…
            </div>
          )}
        </div>
        {tab?.error && (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
            <div className="w-full max-w-[540px] rounded-xl border border-danger/30 bg-danger-bg px-5 py-4 text-[12.5px] leading-relaxed text-danger selectable">
              <div className="mb-1.5 flex items-center gap-2 text-[13px] font-semibold">
                <TriangleAlert size={15} className="shrink-0" />
                无法以文本方式打开文件
              </div>
              <div className="whitespace-pre-wrap">{tab.error}</div>
              <div className="mt-2.5 text-[11.5px] text-secondary">
                该标签处于只读保护状态，Balsa 不会改写磁盘上的原文件。
              </div>
            </div>
          </div>
        )}
        {tab && preview && (
          <Suspense
            fallback={
              <div className="flex flex-1 items-center justify-center text-[12px] text-muted">正在加载 Markdown 预览…</div>
            }
          >
            <MarkdownPreview path={path} content={tab.content} />
          </Suspense>
        )}
      </div>
      {tab && (
        <div className="flex h-7 shrink-0 items-center gap-2 border-t border-border bg-panel px-2.5 text-[11.5px] text-muted select-none">
          <span className="min-w-0 truncate font-mono" title={tab.path}>
            {tab.path}
          </span>
          {tab.editMode ? (
            <button
              className="badge badge-warn shrink-0 cursor-pointer"
              onClick={toggleEdit}
              disabled={tab.loading || !!tab.error}
              title="点击退出编辑模式 (Ctrl+E)"
            >
              编辑模式
            </button>
          ) : (
            <button
              className="badge badge-muted shrink-0 cursor-pointer hover:text-primary"
              onClick={toggleEdit}
              disabled={tab.loading || !!tab.error}
              title="点击进入编辑模式 (Ctrl+E)"
            >
              只读
            </button>
          )}
          {tab.dirty && <span className="shrink-0 text-warn">● 未保存</span>}
          {!tab.loading && !tab.error && (
            <>
              <span className="shrink-0 text-[11px]" title="缩进（按文件内容自动检测）">
                {indentLabel}
              </span>
              <span
                className="shrink-0 font-mono text-[10.5px]"
                title={`换行符：${tab.eol === "crlf" ? "CRLF" : "LF"}（保存时保持原样）`}
              >
                {tab.eol === "crlf" ? "CRLF" : "LF"}
              </span>
            </>
          )}
          <span className="ml-auto flex shrink-0 items-center gap-1.5">
            {isMd && !tab.loading && !tab.error && (
              <button
                className={`btn btn-xs ${preview ? "text-accent" : ""}`}
                onClick={togglePreview}
                aria-pressed={preview}
                title={preview ? "返回 Markdown 源码" : "预览渲染后的 Markdown"}
              >
                {preview ? <FileCode2 size={11} /> : <Eye size={11} />}
                {preview ? "源码" : "预览"}
              </button>
            )}
            <button
              className={`icon-btn h-5 w-5 ${wordWrap ? "text-accent" : ""}`}
              onClick={() => setWordWrap(!wordWrap)}
              disabled={tab.loading || !!tab.error || preview}
              aria-pressed={wordWrap}
              title={`自动换行 (Alt+Z)：${wordWrap ? "已开启" : "已关闭"}`}
            >
              <WrapText size={12} />
            </button>
            <button
              className="icon-btn h-5 w-5"
              onClick={() => {
                if (preview) {
                  window.dispatchEvent(new Event("balsa:md-find-open"));
                  return;
                }
                const view = viewRef.current;
                if (view) openSearchPanel(view);
              }}
              disabled={tab.loading || !!tab.error}
              title={preview ? "在预览中查找 (Ctrl+F)" : "查找 / 替换 (Ctrl+F)"}
            >
              <Search size={12} />
            </button>
            <button
              className="icon-btn h-5 w-5"
              onClick={openGotoLine}
              disabled={tab.loading || !!tab.error || preview}
              title="跳转到行 (Ctrl+G)"
            >
              <Hash size={12} />
            </button>
            {!tab.editMode ? (
              <button
                className="btn btn-xs"
                onClick={() => enterEdit(tab.id)}
                disabled={tab.loading || !!tab.error}
                title="切换到编辑模式 (Ctrl+E)"
              >
                <Pencil size={11} />
                编辑
              </button>
            ) : (
              <>
                <button
                  className="btn btn-xs"
                  onClick={() => void exitEditMode(tab.id)}
                  title="退出编辑模式"
                >
                  退出编辑
                </button>
                <button
                  className="btn btn-xs btn-primary"
                  disabled={!tab.dirty || tab.loading}
                  onClick={() => void saveTab(tab.id)}
                  title="保存 (Ctrl / Cmd + S)"
                >
                  <Save size={11} />
                  保存
                </button>
              </>
            )}
          </span>
        </div>
      )}
    </div>
  );
}
