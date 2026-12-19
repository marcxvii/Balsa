import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, ClipboardPaste, Copy, ExternalLink, FilePlus, FolderPlus, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import {
  copyTreePath,
  createTreeEntry,
  deleteTreePath,
  dirname,
  getTreeClipboard,
  hasSystemClipboardFiles,
  normalizePath,
  openFile,
  pasteFromSystemClipboard,
  refreshTree,
  renameTreePath,
} from "../lib/fileActions";
import { openInExplorer } from "../lib/gitActions";
import { getState, useApp } from "../lib/store";
import type { DirEntryInfo, GitFile } from "../types";
import { FileIcon } from "./FileIcon";

interface GitSummary {
  count: number;
  conflict: boolean;
}

interface TreeCtx {
  gitFileMap: Map<string, GitFile>;
  gitDirMap: Map<string, GitSummary>;
  tsFileCounts: Map<string, number>;
  tsDirCounts: Map<string, number>;
}

interface InlineState {
  kind: "new-file" | "new-dir" | "rename";
  parentDir: string;
  target?: DirEntryInfo;
}

interface TreeUi {
  inline: InlineState | null;
  selectedPath: string | null;
  commitInline: (name: string) => void;
  cancelInline: () => void;
  openMenu: (e: React.MouseEvent, entry: DirEntryInfo | null) => void;
  selectPath: (path: string, isDir?: boolean) => void;
}

function gitBadge(f: GitFile): { letter: string; cls: string; title: string } {
  if (f.conflicted) return { letter: "C", cls: "text-danger", title: "存在冲突" };
  if (f.untracked) return { letter: "U", cls: "text-ok", title: "未跟踪" };
  const letter = f.status === "?" ? "U" : f.status;
  const title =
    letter === "A" ? "新增" : letter === "D" ? "已删除" : letter === "R" ? "重命名" : f.staged ? "已暂存修改" : "已修改";
  const cls =
    letter === "A" ? "text-ok" : letter === "D" ? "text-danger" : letter === "R" ? "text-accent" : "text-warn";
  return { letter, cls, title };
}

async function toggleDir(rel: string): Promise<void> {
  const s = getState();
  const root = s.projectRoot;
  if (!root) return;
  if (s.expandedDirs[rel]) {
    s.patch({ expandedDirs: { ...s.expandedDirs, [rel]: false } });
    return;
  }
  s.patch({ expandedDirs: { ...s.expandedDirs, [rel]: true } });
  if (!s.dirCache[rel]) {
    try {
      const entries = await api.listDir(root, rel);
      if (getState().projectRoot !== root) return;
      getState().patch({ dirCache: { ...getState().dirCache, [rel]: entries } });
    } catch (e) {
      getState().toast(`读取目录失败: ${e}`, "error");
      getState().patch({ expandedDirs: { ...getState().expandedDirs, [rel]: false } });
    }
  }
}

function TsDot({ count, title }: { count: number; title: string }) {
  if (count <= 0) return null;
  return (
    <span
      className="ml-auto inline-flex shrink-0 items-center gap-1 text-[10px] font-semibold text-danger"
      title={title}
    >
      <span className="h-[7px] w-[7px] rounded-full bg-danger" />
      {count > 99 ? "99+" : count}
    </span>
  );
}

function InlineInput({
  pad,
  kind,
  initial = "",
  onSubmit,
  onCancel,
}: {
  pad: number;
  kind: "file" | "dir";
  initial?: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const doneRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const finish = (commit: boolean) => {
    if (doneRef.current) return;
    const v = value.trim();
    if (commit && v) {
      if (/[\\/]/.test(v)) {
        getState().toast("名称不能包含 / 或 \\", "error");
        return;
      }
      doneRef.current = true;
      onSubmit(v);
    } else {
      doneRef.current = true;
      onCancel();
    }
  };
  return (
    <div className="flex h-[24px] items-center gap-1.5 pr-2" style={{ paddingLeft: pad }}>
      {kind === "dir" ? (
        <FileIcon name={value || "dir"} isDir size={14} />
      ) : (
        <FileIcon name={value || "file"} size={14} />
      )}
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={kind === "dir" ? "文件夹名称" : "文件名称"}
        spellCheck={false}
        className="h-[20px] min-w-0 flex-1 rounded-[3px] border border-accent bg-input px-1.5 text-[12.5px] text-primary outline-none placeholder:text-muted"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            finish(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            finish(false);
          }
        }}
        onBlur={() => finish(true)}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      />
    </div>
  );
}

function TreeRow({
  entry,
  depth,
  ctx,
  ui,
}: {
  entry: DirEntryInfo;
  depth: number;
  ctx: TreeCtx;
  ui: TreeUi;
}) {
  const rel = entry.path.replace(/\\/g, "/");
  const norm = normalizePath(rel);
  const isExpanded = useApp((s) => !!s.expandedDirs[rel]);
  const children = useApp((s) => s.dirCache[rel]);
  const pad = 8 + depth * 12;
  const selected = normalizePath(ui.selectedPath ?? "") === norm && ui.selectedPath !== null;
  const renaming = ui.inline?.kind === "rename" && ui.inline.target?.path === entry.path;

  if (entry.is_dir) {
    const gitDir = ctx.gitDirMap.get(norm);
    const tsCount = ctx.tsDirCounts.get(rel) ?? 0;
    const showNewHere = !!ui.inline && ui.inline.kind !== "rename" && ui.inline.parentDir === rel;
    return (
      <div>
        {renaming ? (
          <InlineInput
            key={`rename:${entry.path}`}
            pad={pad}
            kind="dir"
            initial={entry.name}
            onSubmit={ui.commitInline}
            onCancel={ui.cancelInline}
          />
        ) : (
          <button
            className={`flex h-[24px] w-full items-center gap-1 pr-2 text-left text-[12.5px] text-primary ${
              selected ? "bg-active" : "hover:bg-hover"
            }`}
            style={{ paddingLeft: pad }}
            onClick={() => {
              ui.selectPath(rel, true);
              void toggleDir(rel);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              ui.openMenu(e, entry);
            }}
            title={rel}
          >
            {isExpanded ? (
              <ChevronDown size={13} className="shrink-0 text-muted" />
            ) : (
              <ChevronRight size={13} className="shrink-0 text-muted" />
            )}
            <FileIcon name={entry.name} isDir open={isExpanded} size={15} />
            <span className="truncate">{entry.name}</span>
            {gitDir && (
              <span
                className="ml-auto flex shrink-0 items-center gap-0.5 text-[10px] font-semibold"
                title={gitDir.conflict ? "目录内存在冲突文件" : "目录内有 Git 变更"}
              >
                <span
                  className={`h-[7px] w-[7px] rounded-full ${gitDir.conflict ? "bg-danger" : "bg-warn"}`}
                />
                <span className={gitDir.conflict ? "text-danger" : "text-warn"}>{gitDir.count}</span>
              </span>
            )}
            <span className={gitDir ? "" : "ml-auto"}>
              <TsDot count={tsCount} title={`目录内有 ${tsCount} 个 TypeScript 错误`} />
            </span>
          </button>
        )}
        {isExpanded &&
          (children ? (
            <>
              {showNewHere && (
                <InlineInput
                  pad={pad + 13}
                  kind={ui.inline?.kind === "new-dir" ? "dir" : "file"}
                  onSubmit={ui.commitInline}
                  onCancel={ui.cancelInline}
                />
              )}
              {children.length === 0 ? (
                showNewHere ? null : (
                  <div className="py-1 text-[11.5px] text-muted" style={{ paddingLeft: pad + 20 }}>
                    空目录
                  </div>
                )
              ) : (
                children.map((child) => (
                  <TreeRow key={child.path} entry={child} depth={depth + 1} ctx={ctx} ui={ui} />
                ))
              )}
            </>
          ) : (
            <div className="py-1 text-[11.5px] text-muted" style={{ paddingLeft: pad + 20 }}>
              加载中…
            </div>
          ))}
      </div>
    );
  }

  if (renaming) {
    return (
      <InlineInput
        key={`rename:${entry.path}`}
        pad={pad + 13}
        kind="file"
        initial={entry.name}
        onSubmit={ui.commitInline}
        onCancel={ui.cancelInline}
      />
    );
  }

  const gf = ctx.gitFileMap.get(norm);
  const badge = gf ? gitBadge(gf) : null;
  const tsCount = ctx.tsFileCounts.get(norm) ?? 0;
  return (
    <button
      className={`flex h-[24px] w-full items-center gap-1.5 pr-2 text-left text-[12.5px] text-primary ${
        selected ? "bg-active" : "hover:bg-hover"
      }`}
      style={{ paddingLeft: pad + 13 }}
      onClick={() => {
        ui.selectPath(rel, false);
        void openFile(rel);
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        ui.openMenu(e, entry);
      }}
      title={rel}
    >
      <FileIcon name={entry.name} size={14} />
      <span className="truncate">{entry.name}</span>
      {badge && (
        <span className={`ml-auto shrink-0 font-mono text-[10.5px] font-bold ${badge.cls}`} title={badge.title}>
          {badge.letter}
        </span>
      )}
      <span className={badge ? "" : "ml-auto"}>
        <TsDot count={tsCount} title={`${tsCount} 个 TypeScript 错误`} />
      </span>
    </button>
  );
}

export function FileTree() {
  const dirCache = useApp((s) => s.dirCache);
  const gitStatus = useApp((s) => s.gitStatus);
  const tsResult = useApp((s) => s.tsResult);
  const [inline, setInline] = useState<InlineState | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; entry: DirEntryInfo | null } | null>(null);
  const [selected, setSelected] = useState<{ path: string; isDir: boolean } | null>(null);
  const [systemClipboard, setSystemClipboard] = useState(false);
  const refreshClipboardState = async () => {
    const has = await hasSystemClipboardFiles();
    setSystemClipboard(has);
  };
  const selectedPath = selected?.path ?? null;
  const selectPath = (path: string, isDir = false) => setSelected({ path, isDir });

  const ctx = useMemo<TreeCtx>(() => {
    const gitFileMap = new Map<string, GitFile>();
    const gitDirMap = new Map<string, GitSummary>();
    const addDir = (dir: string, conflicted: boolean) => {
      let cur = dir;
      const guard = new Set<string>();
      for (;;) {
        if (guard.has(cur)) break;
        guard.add(cur);
        const key = normalizePath(cur);
        const sum = gitDirMap.get(key) ?? { count: 0, conflict: false };
        sum.count += 1;
        if (conflicted) sum.conflict = true;
        gitDirMap.set(key, sum);
        if (!cur) break;
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    };
    for (const f of gitStatus?.files ?? []) {
      gitFileMap.set(normalizePath(f.path), f);
      addDir(dirname(f.path.replace(/\\/g, "/")), f.conflicted);
    }
    for (const p of gitStatus?.conflicted ?? []) {
      if (!gitStatus?.files.some((f) => f.path === p)) {
        addDir(dirname(p.replace(/\\/g, "/")), true);
      }
    }

    const tsFileCounts = new Map<string, number>();
    const tsDirCounts = new Map<string, number>();
    for (const d of tsResult?.diagnostics ?? []) {
      if (d.severity !== "error") continue;
      const norm = normalizePath(d.file);
      tsFileCounts.set(norm, (tsFileCounts.get(norm) ?? 0) + 1);
      let cur = dirname(d.file.replace(/\\/g, "/"));
      const guard = new Set<string>();
      for (;;) {
        if (guard.has(cur)) break;
        guard.add(cur);
        tsDirCounts.set(cur, (tsDirCounts.get(cur) ?? 0) + 1);
        if (!cur) break;
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
      }
    }
    return { gitFileMap, gitDirMap, tsFileCounts, tsDirCounts };
  }, [gitStatus, tsResult]);

  const startCreate = async (kind: "new-file" | "new-dir", parentDir: string) => {
    const s = getState();
    const root = s.projectRoot;
    if (!root) return;
    if (parentDir) {
      if (!getState().expandedDirs[parentDir]) {
        getState().patch({ expandedDirs: { ...getState().expandedDirs, [parentDir]: true } });
      }
      if (!getState().dirCache[parentDir]) {
        try {
          const entries = await api.listDir(root, parentDir);
          if (getState().projectRoot !== root) return;
          getState().patch({ dirCache: { ...getState().dirCache, [parentDir]: entries } });
        } catch (e) {
          getState().toast(`读取目录失败: ${e}`, "error");
          return;
        }
      }
    }
    setCtxMenu(null);
    setInline({ kind, parentDir });
  };

  const commitInline = (name: string) => {
    const cur = inline;
    setInline(null);
    if (!cur) return;
    if (cur.kind === "rename" && cur.target) {
      void renameTreePath(cur.target.path, name);
    } else if (cur.kind === "new-file") {
      void createTreeEntry(cur.parentDir, name, "file");
    } else if (cur.kind === "new-dir") {
      void createTreeEntry(cur.parentDir, name, "dir");
    }
  };

  const ui: TreeUi = {
    inline,
    selectedPath,
    commitInline,
    cancelInline: () => setInline(null),
    openMenu: (e, entry) => {
      setCtxMenu({ x: e.clientX, y: e.clientY, entry });
      if (entry) selectPath(entry.path, entry.is_dir);
      void refreshClipboardState();
    },
    selectPath,
  };

  const rootEntries = dirCache[""];
  const rootInline = inline && inline.kind !== "rename" && inline.parentDir === "" ? inline : null;
  const menuEntry = ctxMenu?.entry ?? null;
  const menuDir = menuEntry ? (menuEntry.is_dir ? menuEntry.path : dirname(menuEntry.path)) : "";
  const canPaste = !!getTreeClipboard() || systemClipboard;

  const pasteInto = async (parentDir: string) => {
    setCtxMenu(null);
    const s = getState();
    const root = s.projectRoot;
    if (!root) return;
    if (parentDir && !s.expandedDirs[parentDir]) {
      getState().patch({ expandedDirs: { ...s.expandedDirs, [parentDir]: true } });
      try {
        const entries = await api.listDir(root, parentDir);
        if (getState().projectRoot === root) {
          getState().patch({ dirCache: { ...getState().dirCache, [parentDir]: entries } });
        }
      } catch {
        // paste will surface a clearer error if the target is gone
      }
    }
    await pasteFromSystemClipboard(parentDir);
  };

  const selectedRef = useRef<{ path: string; isDir: boolean } | null>(null);
  selectedRef.current = selected;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.shiftKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']:not(.cm-content), .xterm")) return;
      const editorEl = target?.closest(".cm-content") as HTMLElement | null;
      const inEditableEditor = !!editorEl && editorEl.isContentEditable;
      const key = e.key.toLowerCase();
      const sel = selectedRef.current;
      if (key === "c" && sel) {
        if (inEditableEditor && (window.getSelection()?.toString() ?? "").length > 0) return;
        e.preventDefault();
        e.stopPropagation();
        void copyTreePath(sel.path, sel.isDir);
      } else if (key === "v") {
        if (inEditableEditor) return;
        e.preventDefault();
        e.stopPropagation();
        const parent = sel ? (sel.isDir ? sel.path : dirname(sel.path)) : "";
        void pasteInto(parent);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border pl-3 pr-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
        <span>资源管理器</span>
        <div className="flex items-center gap-0.5">
          <button
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-muted hover:bg-hover hover:text-primary"
            title="新建文件"
            onClick={() => void startCreate("new-file", "")}
          >
            <FilePlus size={13} />
          </button>
          <button
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-muted hover:bg-hover hover:text-primary"
            title="新建文件夹"
            onClick={() => void startCreate("new-dir", "")}
          >
            <FolderPlus size={13} />
          </button>
          <button
            className="flex h-6 w-6 items-center justify-center rounded-[4px] text-muted hover:bg-hover hover:text-primary"
            title="刷新文件树"
            onClick={() => void refreshTree()}
          >
            <RefreshCw size={12} />
          </button>
        </div>
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto py-1 select-none"
        onContextMenu={(e) => {
          e.preventDefault();
          ui.openMenu(e, null);
        }}
      >
        {rootInline && (
          <InlineInput
            pad={8}
            kind={rootInline.kind === "new-dir" ? "dir" : "file"}
            onSubmit={commitInline}
            onCancel={() => setInline(null)}
          />
        )}
        {!rootEntries ? (
          <div className="px-3 py-2 text-[12px] text-muted">加载中…</div>
        ) : rootEntries.length === 0 ? (
          rootInline ? null : <div className="px-3 py-2 text-[12px] text-muted">目录为空</div>
        ) : (
          rootEntries.map((entry) => <TreeRow key={entry.path} entry={entry} depth={0} ctx={ctx} ui={ui} />)
        )}
      </div>
      {ctxMenu && (
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={() => setCtxMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setCtxMenu(null);
            }}
          />
          <div
            className="fade-in fixed z-50 w-[176px] rounded-lg border border-border bg-elev py-1 text-[12px]"
            style={{
              left: Math.min(ctxMenu.x, window.innerWidth - 190),
              top: Math.min(ctxMenu.y, window.innerHeight - (menuEntry ? 210 : 140)),
              boxShadow: "var(--shadow)",
            }}
          >
            {menuEntry ? (
              <>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    const entry = menuEntry;
                    setCtxMenu(null);
                    void openInExplorer(entry.path, entry.is_dir);
                  }}
                >
                  <ExternalLink size={13} />
                  从资源管理器打开
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    const entry = menuEntry;
                    setCtxMenu(null);
                    void copyTreePath(entry.path, entry.is_dir);
                  }}
                >
                  <Copy size={13} />
                  复制
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
                  disabled={!canPaste}
                  onClick={() => void pasteInto(menuEntry.is_dir ? menuEntry.path : dirname(menuEntry.path))}
                >
                  <ClipboardPaste size={13} />
                  粘贴
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => void startCreate("new-file", menuDir)}
                >
                  <FilePlus size={13} />
                  新建文件
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => void startCreate("new-dir", menuDir)}
                >
                  <FolderPlus size={13} />
                  新建文件夹
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    setCtxMenu(null);
                    setInline({ kind: "rename", parentDir: dirname(menuEntry.path), target: menuEntry });
                  }}
                >
                  <Pencil size={13} />
                  重命名
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-danger hover:bg-hover"
                  onClick={() => {
                    const entry = menuEntry;
                    setCtxMenu(null);
                    void deleteTreePath(entry.path, entry.is_dir);
                  }}
                >
                  <Trash2 size={13} />
                  删除
                </button>
              </>
            ) : (
              <>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    setCtxMenu(null);
                    void openInExplorer("", true);
                  }}
                >
                  <ExternalLink size={13} />
                  从资源管理器打开
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:cursor-not-allowed disabled:opacity-45"
                  disabled={!canPaste}
                  onClick={() => void pasteInto("")}
                >
                  <ClipboardPaste size={13} />
                  粘贴
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => void startCreate("new-file", menuDir)}
                >
                  <FilePlus size={13} />
                  新建文件
                </button>
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => void startCreate("new-dir", menuDir)}
                >
                  <FolderPlus size={13} />
                  新建文件夹
                </button>
                <div className="my-1 border-t border-border" />
                <button
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-primary hover:bg-hover"
                  onClick={() => {
                    setCtxMenu(null);
                    void refreshTree();
                  }}
                >
                  <RefreshCw size={13} />
                  刷新
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
