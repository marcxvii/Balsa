import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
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
  getCachedEditorState,
  readOnlyCompartment,
  readOnlyExtension,
  registerTabCallbacks,
  registerTabFlush,
  scriptGutterCompartment,
  setCachedEditorState,
  wrapCompartment,
  wrapExtension,
  type EditorCallbacks,
} from "../lib/cm";
import {
  acceptExternalVersion,
  basename,
  dismissExternalChange,
  normalizePath,
  reloadTabFromDisk,
  saveTab,
  toggleEditMode,
} from "../lib/fileActions";
import { getState, useApp, type EditorTab } from "../lib/store";
import { terminalManager } from "../lib/terminals";
import type { PackageInfo } from "../types";
import { isMarkdownPath, MarkdownPreview } from "./MarkdownPreview";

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

const SYNC_DELAY_MS = 140;

export function FileEditor({ tab }: { tab: EditorTab }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const revRef = useRef(tab.rev);
  const savedContentRef = useRef(tab.savedContent);
  savedContentRef.current = tab.savedContent;
  const suppressRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);
  const pendingSyncRef = useRef(false);
  const [dirty, setDirty] = useState(
    !tab.loading && !tab.error && tab.content !== tab.savedContent,
  );
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoValue, setGotoValue] = useState("");
  const readonlyHintAtRef = useRef(0);

  const tsResult = useApp((s) => s.tsResult);
  const packages = useApp((s) => s.packages);
  const wordWrap = useApp((s) => s.wordWrap);
  const setWordWrap = useApp((s) => s.setWordWrap);
  const tabId = tab.id;
  const path = tab.path;
  const isMd = isMarkdownPath(path);
  const preview = isMd && tab.preview;
  const indentLabel = useMemo(
    () => detectIndentation(tab.savedContent || tab.content).label,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tab.path, tab.savedContent],
  );

  const flushContent = () => {
    if (syncTimerRef.current != null) {
      window.clearTimeout(syncTimerRef.current);
      syncTimerRef.current = null;
    }
    const view = viewRef.current;
    if (!view || !pendingSyncRef.current) return;
    pendingSyncRef.current = false;
    const doc = view.state.doc.toString();
    getState().patchTab(tabId, { content: doc });
    setDirty(doc !== savedContentRef.current);
  };

  const openGotoLine = () => {
    if (tab.loading || tab.error) return;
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

  // Mount / unmount the CodeMirror view (once content is loaded).
  useEffect(() => {
    if (tab.loading || tab.error || tab.preview) return;
    const host = hostRef.current;
    if (!host || viewRef.current) return;
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur || cur.loading || cur.error) return;

    revRef.current = cur.rev;
    const callbacks: EditorCallbacks = {
      onDocChange: () => {
        if (suppressRef.current) return;
        pendingSyncRef.current = true;
        setDirty(true);
        if (syncTimerRef.current != null) window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = window.setTimeout(flushContent, SYNC_DELAY_MS);
      },
      onCursor: (line, column) => {
        getState().patch({ cursor: { line, column } });
      },
      onUpdate: (state) => {
        setCachedEditorState(tabId, state, revRef.current);
      },
    };
    const cached = getCachedEditorState(tabId, cur.rev);
    const currentWrap = getState().wordWrap;
    const unregisterCallbacks = registerTabCallbacks(tabId, callbacks);
    const state =
      cached?.update({ effects: wrapCompartment.reconfigure(wrapExtension(currentWrap)) }).state ??
      createFileState({
        tabId,
        doc: cur.content,
        path: cur.path,
        editMode: cur.editMode,
        wordWrap: currentWrap,
        callbacks,
      });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    const unregisterFlush = registerTabFlush(tabId, flushContent);
    view.focus();

    return () => {
      flushContent();
      unregisterFlush();
      unregisterCallbacks();
      setCachedEditorState(tabId, view.state, revRef.current);
      view.destroy();
      viewRef.current = null;
    };
    // Only recreate the view when loading/error/preview state flips for this tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, tab.loading, tab.error, tab.preview]);

  // Sync the dirty flag after saves / reloads replace savedContent.
  useEffect(() => {
    if (tab.loading || tab.error) return;
    const view = viewRef.current;
    if (!view) {
      if (tab.preview) setDirty(tab.content !== tab.savedContent);
      return;
    }
    if (!pendingSyncRef.current) {
      setDirty(view.state.doc.toString() !== tab.savedContent);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.savedContent, tab.content, tab.preview, tab.loading, tab.error]);

  // Status bar cursor position opens the go-to-line dialog.
  useEffect(() => {
    const onGoto = () => openGotoLine();
    window.addEventListener("balsa:goto-line", onGoto);
    return () => window.removeEventListener("balsa:goto-line", onGoto);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.loading, tab.error]);

  // Apply content revisions coming from outside the editor (reload / discard).
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur) return;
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
    pendingSyncRef.current = false;
    setDirty(false);
    setCachedEditorState(tabId, view.state, cur.rev);
  }, [tab.rev, tabId]);

  // Read-only / editable compartment.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartment.reconfigure(readOnlyExtension(tab.editMode)),
    });
  }, [tab.editMode]);

  // Word wrap toggle.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: wrapCompartment.reconfigure(wrapExtension(wordWrap)) });
  }, [wordWrap]);

  // TypeScript diagnostics for this file.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const normPath = normalizePath(path);
    const diags = (tsResult?.diagnostics ?? []).filter((d) => normalizePath(d.file) === normPath);
    view.dispatch(diagnosticsTransaction(view.state, diags));
  }, [tsResult, path, tab.rev, tab.loading]);

  // Script run gutter for package.json.
  const pkg = (() => {
    if (basename(path).toLowerCase() !== "package.json") return undefined;
    const norm = normalizePath(path);
    return packages.find(
      (p: PackageInfo) =>
        normalizePath(p.dir ? `${p.dir}/package.json` : "package.json") === norm,
    );
  })();
  const pkgRef = useRef<PackageInfo | undefined>(pkg);
  pkgRef.current = pkg;
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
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
  }, [pkg, path, tab.loading]);

  // Jump to a requested line/column.
  useEffect(() => {
    if (tab.loading || tab.jumpLine == null) return;
    if (tab.preview) {
      getState().patchTab(tabId, { preview: false });
      return;
    }
    const view = viewRef.current;
    if (!view) return;
    jumpTo(view, tab.jumpLine, tab.jumpColumn);
    getState().patchTab(tabId, { jumpLine: null, jumpColumn: null });
  }, [tab.jumpSeq, tab.jumpLine, tab.jumpColumn, tab.loading, tabId, tab.preview]);

  const exitEditMode = async () => {
    flushContent();
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur) return;
    if (cur.content !== cur.savedContent) {
      const ok = await getState().confirmAction({
        title: "退出编辑模式？",
        message: "当前有未保存的修改，退出编辑模式将丢弃这些修改。",
        confirmLabel: "丢弃并退出",
        danger: true,
      });
      if (!ok) return;
      getState().patchTab(tabId, {
        editMode: false,
        content: cur.savedContent,
        rev: cur.rev + 1,
        externalChange: false,
        externalContent: null,
        externalEol: null,
        externalBom: null,
        externalMtime: null,
      });
    } else {
      getState().patchTab(tabId, { editMode: false });
    }
  };

  const toggleEdit = () => {
    if (tab.editMode) void exitEditMode();
    else toggleEditMode(tabId);
  };

  const togglePreview = () => {
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur || cur.loading || cur.error) return;
    if (!cur.preview) {
      flushContent();
      setGotoOpen(false);
      getState().patchTab(tabId, { preview: true });
    } else {
      getState().patchTab(tabId, { preview: false });
    }
  };

  const enterEdit = () => {
    const cur = getState().tabs.find((t) => t.id === tabId);
    if (!cur || cur.loading || cur.error) return;
    if (cur.preview) getState().patchTab(tabId, { preview: false });
    if (!cur.editMode) toggleEditMode(tabId);
  };

  useEffect(() => {
    const onToggle = () => {
      const cur = getState().tabs.find((t) => t.id === tabId);
      if (!cur || cur.kind !== "file" || cur.loading || cur.error) return;
      if (cur.editMode) void exitEditMode();
      else enterEdit();
    };
    window.addEventListener("balsa:toggle-edit", onToggle);
    return () => window.removeEventListener("balsa:toggle-edit", onToggle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId]);

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-editor"
      onKeyDownCapture={(e) => {
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
          const key = e.key.toLowerCase();
          if (key === "g") {
            e.preventDefault();
            e.stopPropagation();
            openGotoLine();
          } else if (key === "f") {
            const view = viewRef.current;
            if (!view) return;
            e.preventDefault();
            e.stopPropagation();
            openSearchPanel(view);
          } else if (key === "r") {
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
      {tab.externalChange && (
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
      {tab.error ? (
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
      ) : preview ? (
        <MarkdownPreview path={path} content={tab.content} />
      ) : (
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div ref={hostRef} className="absolute inset-0 overflow-hidden" />
          {gotoOpen && (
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
          {tab.loading && (
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-editor text-[12.5px] text-muted">
              <Loader2 size={14} className="spin" />
              正在读取文件…
            </div>
          )}
        </div>
      )}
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
        {dirty && <span className="shrink-0 text-warn">● 未保存</span>}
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
              const view = viewRef.current;
              if (view) openSearchPanel(view);
            }}
            disabled={tab.loading || !!tab.error || preview}
            title="查找 / 替换 (Ctrl+F)"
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
              onClick={enterEdit}
              disabled={tab.loading || !!tab.error}
              title="切换到编辑模式 (Ctrl+E)"
            >
              <Pencil size={11} />
              编辑
            </button>
          ) : (
            <>
              <button className="btn btn-xs" onClick={() => void exitEditMode()} title="退出编辑模式">
                退出编辑
              </button>
              <button
                className="btn btn-xs btn-primary"
                disabled={!dirty || tab.loading}
                onClick={() => void saveTab(tabId)}
                title="保存 (Ctrl / Cmd + S)"
              >
                <Save size={11} />
                保存
              </button>
            </>
          )}
        </span>
      </div>
    </div>
  );
}
