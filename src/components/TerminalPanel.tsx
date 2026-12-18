import { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Eraser,
  Loader2,
  Pencil,
  Plus,
  Search,
  Terminal as TerminalIcon,
  X,
} from "lucide-react";
import { getState, useApp } from "../lib/store";
import { terminalManager } from "../lib/terminals";

function TerminalHost({ id, active }: { id: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    terminalManager.mount(id, el);
    return () => terminalManager.unmount(id, el);
  }, [id]);
  return <div ref={ref} className="terminal-host" style={{ display: active ? "block" : "none" }} />;
}

export function TerminalPanel() {
  const terminals = useApp((s) => s.terminals);
  const activeId = useApp((s) => s.activeTerminalId);
  const shells = useApp((s) => s.shells);
  const selectedShell = useApp((s) => s.selectedShell);
  const setSelectedShell = useApp((s) => s.setSelectedShell);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomTab = useApp((s) => s.bottomTab);
  const projectRoot = useApp((s) => s.projectRoot);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [webglIds, setWebglIds] = useState<Set<string>>(new Set());
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findCase, setFindCase] = useState(false);
  const [findMiss, setFindMiss] = useState(false);
  const findInputRef = useRef<HTMLInputElement>(null);
  const justClosedRef = useRef(false);

  const visible = bottomVisible && bottomTab === "terminal";

  useEffect(() => {
    justClosedRef.current = false;
  }, [projectRoot]);

  useEffect(() => {
    if (!visible) {
      setFindOpen(false);
      return;
    }
    const onFind = () => {
      if (getState().activeTerminalId) setFindOpen(true);
    };
    window.addEventListener("balsa:terminal-find", onFind);
    return () => window.removeEventListener("balsa:terminal-find", onFind);
  }, [visible]);

  useEffect(() => {
    if (!findOpen) return;
    const t = window.setTimeout(() => {
      findInputRef.current?.focus();
      findInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(t);
  }, [findOpen]);

  const runFind = (q: string, cs: boolean, dir: "next" | "prev") => {
    if (!activeId) return;
    const found =
      dir === "next"
        ? terminalManager.findNext(activeId, q, cs)
        : terminalManager.findPrevious(activeId, q, cs);
    setFindMiss(q.length > 0 && !found);
  };

  const closeFind = () => {
    setFindOpen(false);
    setFindQuery("");
    setFindMiss(false);
    if (activeId) {
      terminalManager.clearSearch(activeId);
      terminalManager.focus(activeId);
    }
  };

  useEffect(() => {
    if (!visible || !projectRoot || justClosedRef.current) return;
    if (getState().terminals.length > 0) return;
    void terminalManager.createDefault(selectedShell ?? null);
  }, [visible, projectRoot, terminals.length, selectedShell]);

  const active = terminals.find((t) => t.id === activeId) ?? null;

  const startRename = (id: string, title: string) => {
    setRenamingId(id);
    setRenameValue(title);
  };
  const commitRename = () => {
    if (renamingId) terminalManager.rename(renamingId, renameValue);
    setRenamingId(null);
  };

  const newTerminal = () => {
    justClosedRef.current = false;
    void terminalManager.createDefault(selectedShell ?? null);
  };

  const closeTerminal = (id: string) => {
    if (terminals.length <= 1) justClosedRef.current = true;
    terminalManager.disposeSession(id);
  };

  const toggleWebgl = async () => {
    if (!activeId) return;
    const on = await terminalManager.toggleWebgl(activeId);
    setWebglIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(activeId);
      else next.delete(activeId);
      return next;
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-1 border-b border-border bg-panel px-1.5 select-none">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {terminals.map((t) => {
            const isActive = t.id === activeId;
            return (
              <div
                key={t.id}
                className={`group flex h-6 shrink-0 items-center gap-1 rounded-md pl-2 pr-1 text-[11.5px] cursor-pointer ${
                  isActive ? "bg-active text-primary" : "text-muted hover:bg-hover hover:text-secondary"
                }`}
                onClick={() => terminalManager.activate(t.id)}
                onDoubleClick={() => startRename(t.id, t.title)}
                title={`${t.title}${t.shellLabel ? ` · ${t.shellLabel}` : ""}\n${t.cwd}${
                  t.exited
                    ? `\n进程已退出${t.exitCode != null ? `（退出码 ${t.exitCode}）` : ""}`
                    : ""
                }`}
              >
                <TerminalIcon size={11} className={t.exited ? "shrink-0 text-muted" : "shrink-0 text-ok"} />
                {renamingId === t.id ? (
                  <input
                    className="h-5 w-[110px] rounded border border-accent bg-input px-1 text-[11.5px] text-primary outline-none"
                    value={renameValue}
                    autoFocus
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename();
                      else if (e.key === "Escape") setRenamingId(null);
                      e.stopPropagation();
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className={`max-w-[140px] truncate ${t.exited ? "opacity-60" : ""}`}>{t.title}</span>
                )}
                {t.exited && renamingId !== t.id && (
                  <span
                    className={`text-[10px] ${
                      t.exitCode != null && t.exitCode !== 0 ? "font-medium text-danger" : "text-muted"
                    }`}
                  >
                    {t.exitCode != null ? `退出码 ${t.exitCode}` : "已退出"}
                  </span>
                )}
                <button
                  className="icon-btn h-4 w-4 rounded"
                  title="关闭终端（结束进程树）"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTerminal(t.id);
                  }}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <select
            className="h-6 max-w-[130px] cursor-pointer rounded-md border border-border bg-elev px-1.5 text-[11px] text-secondary outline-none"
            value={selectedShell ?? ""}
            onChange={(e) => setSelectedShell(e.target.value || null)}
            title="新建终端时使用的 Shell"
          >
            <option value="">默认 Shell</option>
            {shells.map((sh) => (
              <option key={sh.path} value={sh.path}>
                {sh.label}
              </option>
            ))}
          </select>
          <button className="icon-btn h-6 w-6" title="新建终端" onClick={newTerminal}>
            <Plus size={14} />
          </button>
          <button
            className="icon-btn h-6 w-6"
            title="重命名当前终端（或双击标签）"
            disabled={!active}
            onClick={() => active && startRename(active.id, active.title)}
          >
            <Pencil size={12} />
          </button>
          <button
            className={`icon-btn h-6 w-6 ${findOpen ? "bg-accent-bg text-accent" : ""}`}
            title="在终端中查找 (Ctrl+F)"
            disabled={!active}
            onClick={() => (findOpen ? closeFind() : setFindOpen(true))}
          >
            <Search size={13} />
          </button>
          <button
            className="icon-btn h-6 w-6"
            title="清空当前终端屏幕"
            disabled={!active}
            onClick={() => active && terminalManager.clear(active.id)}
          >
            <Eraser size={13} />
          </button>
          <button
            className={`icon-btn h-6 w-6 ${activeId && webglIds.has(activeId) ? "bg-accent-bg text-accent" : ""}`}
            title="切换 WebGL 渲染（实验性，失败时回退 DOM 渲染）"
            disabled={!active}
            onClick={() => void toggleWebgl()}
          >
            <span className="text-[9px] font-bold leading-none">GL</span>
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden bg-editor">
        {terminals.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-[12.5px] text-muted">
            {justClosedRef.current ? (
              <>
                <span>没有打开的终端</span>
                <button className="btn btn-sm" onClick={newTerminal}>
                  <Plus size={12} />
                  新建终端
                </button>
              </>
            ) : (
              <span className="flex items-center gap-2">
                <Loader2 size={13} className="spin" />
                正在启动终端…
              </span>
            )}
          </div>
        ) : (
          terminals.map((t) => <TerminalHost key={t.id} id={t.id} active={t.id === activeId} />)
        )}
        {findOpen && active && (
          <div className="popover fade-in absolute right-3 top-2 z-20 flex items-center gap-1 px-1.5 py-1">
            <input
              ref={findInputRef}
              className={`field h-6 w-[190px] px-2 font-mono text-[12px] ${
                findMiss ? "border-danger" : ""
              }`}
              placeholder={findMiss ? "无匹配" : "在终端中查找…"}
              value={findQuery}
              spellCheck={false}
              onChange={(e) => {
                const v = e.target.value;
                setFindQuery(v);
                if (v) runFind(v, findCase, "next");
                else {
                  setFindMiss(false);
                  if (activeId) terminalManager.clearSearch(activeId);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  runFind(findQuery, findCase, e.shiftKey ? "prev" : "next");
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  closeFind();
                }
              }}
            />
            <button
              className={`icon-btn h-5 w-5 text-[10px] font-semibold ${
                findCase ? "bg-accent-bg text-accent" : ""
              }`}
              title="区分大小写"
              onClick={() => {
                const next = !findCase;
                setFindCase(next);
                if (findQuery) runFind(findQuery, next, "next");
              }}
            >
              Aa
            </button>
            <button
              className="icon-btn h-5 w-5"
              title="上一个 (Shift+Enter)"
              disabled={!findQuery}
              onClick={() => runFind(findQuery, findCase, "prev")}
            >
              <ChevronUp size={13} />
            </button>
            <button
              className="icon-btn h-5 w-5"
              title="下一个 (Enter)"
              disabled={!findQuery}
              onClick={() => runFind(findQuery, findCase, "next")}
            >
              <ChevronDown size={13} />
            </button>
            <button className="icon-btn h-5 w-5" title="关闭 (Esc)" onClick={closeFind}>
              <X size={12} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
