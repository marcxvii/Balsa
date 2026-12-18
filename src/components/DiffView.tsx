import { useEffect, useRef, useState } from "react";
import {
  AlignJustify,
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Columns2,
  GitBranch,
  Lock,
  MoreHorizontal,
} from "lucide-react";
import { createDiffController, type DiffViewMode } from "../lib/cm";
import { basename } from "../lib/fileActions";
import { openCommitFileDiff } from "../lib/gitActions";
import { useApp, type EditorTab } from "../lib/store";
import { FileIcon } from "./FileIcon";

function initialMode(): DiffViewMode {
  try {
    return localStorage.getItem("balsa.diffMode") === "unified" ? "unified" : "split";
  } catch {
    return "split";
  }
}

function displayNewLabel(label: string): string {
  if (label.startsWith("工作区:")) return `当前版本:${label.slice("工作区:".length)}`;
  return label;
}

export function DiffView({ tab }: { tab: EditorTab }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const ctrlRef = useRef<ReturnType<typeof createDiffController> | null>(null);
  const diff = tab.diff;
  const nav = tab.diffNav ?? null;
  const toast = useApp((s) => s.toast);
  const [mode, setMode] = useState<DiffViewMode>(initialMode);
  const [chunkCount, setChunkCount] = useState(0);
  const [chunkIdx, setChunkIdx] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!diff || !host || diff.binary) {
      setChunkCount(0);
      return;
    }
    host.innerHTML = "";
    let ctrl: ReturnType<typeof createDiffController> | null = null;
    try {
      ctrl = createDiffController(host, diff, mode);
      ctrlRef.current = ctrl;
      setChunkCount(ctrl.chunkCount());
      setChunkIdx(-1);
    } catch (e) {
      host.textContent = `渲染 Diff 失败: ${String(e)}`;
      setChunkCount(0);
    }
    return () => {
      ctrlRef.current = null;
      try {
        ctrl?.destroy();
      } catch {
        // ignore
      }
      host.innerHTML = "";
    };
  }, [diff, mode]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = () => setMenuOpen(false);
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menuOpen]);

  const switchMode = (next: DiffViewMode) => {
    if (next === mode) return;
    setMode(next);
    try {
      localStorage.setItem("balsa.diffMode", next);
    } catch {
      // ignore
    }
  };

  const stepChunk = (delta: number) => {
    const ctrl = ctrlRef.current;
    const total = ctrl ? ctrl.chunkCount() : chunkCount;
    if (!ctrl || total === 0) return;
    const current = chunkIdx < 0 ? (delta > 0 ? -1 : 0) : chunkIdx;
    const next = ((current + delta) % total + total) % total;
    setChunkIdx(next);
    ctrl.gotoChunk(next);
  };

  const stepFile = (delta: number) => {
    if (!nav || nav.files.length <= 1) return;
    const next = ((nav.index + delta) % nav.files.length + nav.files.length) % nav.files.length;
    void openCommitFileDiff(nav.commit, nav.files[next], nav.files);
  };

  if (!diff) {
    return (
      <div className="flex h-full items-center justify-center text-[12.5px] text-muted">
        没有可显示的 Diff 内容
      </div>
    );
  }

  const oldLabel = diff.old_label;
  const newLabel = displayNewLabel(diff.new_label);
  const chunkText = chunkCount === 1 ? "1 个差异" : `${chunkCount} 个差异`;

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      <div className="flex h-[34px] shrink-0 items-center gap-1 border-b border-border bg-panel px-2 text-[11.5px] select-none">
        <button
          className="icon-btn h-6 w-6"
          onClick={() => stepChunk(-1)}
          disabled={chunkCount === 0}
          title="上一个差异 (Difference)"
        >
          <ArrowUp size={14} />
        </button>
        <button
          className="icon-btn h-6 w-6"
          onClick={() => stepChunk(1)}
          disabled={chunkCount === 0}
          title="下一个差异 (Difference)"
        >
          <ArrowDown size={14} />
        </button>
        <span className="mx-1 h-4 w-px bg-border" />
        <FileIcon name={basename(diff.path)} size={14} />
        <span className="min-w-0 truncate font-medium text-primary" title={diff.path}>
          {basename(diff.path)}
        </span>
        {diff.old_path && diff.old_path !== diff.path && (
          <span className="min-w-0 truncate text-muted" title={`原路径: ${diff.old_path}`}>
            ← {diff.old_path}
          </span>
        )}
        {nav && nav.files.length > 0 && (
          <>
            <span className="mx-1 h-4 w-px bg-border" />
            <GitBranch size={12} className="shrink-0 text-muted" />
            <button
              className="icon-btn h-6 w-5"
              onClick={() => stepFile(-1)}
              disabled={nav.files.length <= 1}
              title="上一个文件"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="shrink-0 text-secondary" title={nav.files[nav.index]?.path ?? ""}>
              {nav.index + 1}/{nav.files.length} 个文件
            </span>
            <button
              className="icon-btn h-6 w-5"
              onClick={() => stepFile(1)}
              disabled={nav.files.length <= 1}
              title="下一个文件"
            >
              <ChevronRight size={13} />
            </button>
          </>
        )}
        <span className="mx-1 h-4 w-px bg-border" />
        <span className="shrink-0 text-secondary">{chunkText}</span>

        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          <button
            className={`icon-btn h-6 w-6 ${mode === "split" ? "bg-active text-accent" : ""}`}
            onClick={() => switchMode("split")}
            title="并排显示差异"
          >
            <Columns2 size={14} />
          </button>
          <button
            className={`icon-btn h-6 w-6 ${mode === "unified" ? "bg-active text-accent" : ""}`}
            onClick={() => switchMode("unified")}
            title="统一视图显示差异"
          >
            <AlignJustify size={14} />
          </button>
          <span className="mx-0.5 h-4 w-px bg-border" />
          <div className="relative">
            <button
              className="icon-btn h-6 w-6"
              onClick={(e) => {
                e.stopPropagation();
                setMenuOpen((v) => !v);
              }}
              title="更多操作"
            >
              <MoreHorizontal size={14} />
            </button>
            {menuOpen && (
              <div
                className="popover absolute right-0 top-[28px] z-50 w-[168px] p-1 text-[12px]"
                onMouseDown={(e) => e.stopPropagation()}
              >
                <button
                  className="menu-item"
                  onClick={() => {
                    switchMode("split");
                    setMenuOpen(false);
                  }}
                >
                  <Columns2 size={13} /> 并排显示
                  {mode === "split" && <span className="ml-auto text-accent">✓</span>}
                </button>
                <button
                  className="menu-item"
                  onClick={() => {
                    switchMode("unified");
                    setMenuOpen(false);
                  }}
                >
                  <AlignJustify size={13} /> 统一视图
                  {mode === "unified" && <span className="ml-auto text-accent">✓</span>}
                </button>
                <div className="my-1 h-px bg-border" />
                <button
                  className="menu-item"
                  onClick={() => {
                    void navigator.clipboard?.writeText(diff.path).then(
                      () => toast("已复制文件路径", "success"),
                      () => toast("复制失败", "error"),
                    );
                    setMenuOpen(false);
                  }}
                >
                  复制文件路径
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {diff.binary ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-muted">
          二进制文件，无法显示文本差异
        </div>
      ) : (
        <>
          {mode === "split" ? (
            <div className="grid h-[26px] shrink-0 grid-cols-2 border-b border-border bg-panel text-[11px] text-secondary select-none">
              <div
                className="flex min-w-0 items-center gap-1.5 truncate border-r border-border px-2.5"
                title={oldLabel}
              >
                <Lock size={11} className="shrink-0 text-muted" />
                <span className="truncate">{oldLabel}</span>
              </div>
              <div className="flex min-w-0 items-center gap-1.5 truncate px-2.5" title={diff.new_label}>
                <Lock size={11} className="shrink-0 text-muted" />
                <span className="truncate text-primary">{newLabel}</span>
              </div>
            </div>
          ) : (
            <div className="flex h-[26px] shrink-0 items-center gap-1.5 border-b border-border bg-panel px-2.5 text-[11px] text-secondary select-none">
              <Lock size={11} className="shrink-0 text-muted" />
              <span className="min-w-0 truncate" title={oldLabel}>
                {oldLabel}
              </span>
              <span className="text-muted">→</span>
              <span className="min-w-0 truncate text-primary" title={diff.new_label}>
                {newLabel}
              </span>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            <div ref={hostRef} className="diff-host absolute inset-0" />
          </div>
        </>
      )}
    </div>
  );
}
