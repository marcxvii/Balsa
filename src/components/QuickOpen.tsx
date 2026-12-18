import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, Search } from "lucide-react";
import { ensureFileList, openFile } from "../lib/fileActions";
import { getState, useApp } from "../lib/store";
import { FileIcon } from "./FileIcon";

interface Match {
  path: string;
  score: number;
  positions: number[];
}

function fuzzyMatch(query: string, target: string): { score: number; positions: number[] } | null {
  const q = query.toLowerCase().replace(/\s+/g, "");
  const lower = target.toLowerCase();
  if (!q) return { score: 0, positions: [] };
  const positions: number[] = [];
  const baseStart = lower.lastIndexOf("/") + 1;
  let ti = 0;
  let score = 0;
  let prev = -2;
  for (let i = 0; i < q.length; i++) {
    const ch = q[i];
    let found = -1;
    for (let j = ti; j < lower.length; j++) {
      if (lower[j] === ch) {
        found = j;
        break;
      }
    }
    if (found === -1) return null;
    let s = 1;
    if (found === prev + 1) s += 5;
    else if (found > prev + 1) s -= 1;
    const prevCh = found > 0 ? target[found - 1] : "/";
    if (prevCh === "/" || prevCh === "." || prevCh === "-" || prevCh === "_" || target[found] !== lower[found]) {
      s += 4;
    }
    if (found >= baseStart) s += 2;
    score += s;
    positions.push(found);
    prev = found;
    ti = found + 1;
  }
  if (baseStart > 0 && positions.length > 0 && positions[0] >= baseStart) score += 3;
  score -= target.length * 0.02;
  return { score, positions };
}

function PathLabel({ path, positions }: { path: string; positions: number[] }) {
  if (positions.length === 0) {
    const baseStart = path.lastIndexOf("/") + 1;
    return (
      <>
        <span className="text-muted">{path.slice(0, baseStart)}</span>
        <span className="text-primary">{path.slice(baseStart)}</span>
      </>
    );
  }
  const set = new Set(positions);
  const baseStart = path.lastIndexOf("/") + 1;
  const nodes: ReactNode[] = [];
  for (let i = 0; i < path.length; i++) {
    const ch = path[i];
    if (set.has(i)) {
      nodes.push(
        <span key={i} className="rounded-sm bg-accent-bg font-semibold text-accent">
          {ch}
        </span>,
      );
    } else {
      nodes.push(
        <span key={i} className={i >= baseStart ? "text-primary" : "text-muted"}>
          {ch}
        </span>,
      );
    }
  }
  return <>{nodes}</>;
}

export function QuickOpen() {
  const open = useApp((s) => s.quickOpen);
  const fileList = useApp((s) => s.fileList);
  const fileListLoaded = useApp((s) => s.fileListLoaded);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelected(0);
    void ensureFileList();
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
  }, [open]);

  const results = useMemo<Match[]>(() => {
    if (!open) return [];
    const q = query.trim();
    if (!q) return fileList.slice(0, 100).map((path) => ({ path, score: 0, positions: [] }));
    const out: Match[] = [];
    for (const p of fileList) {
      const m = fuzzyMatch(q, p);
      if (m) out.push({ path: p, score: m.score, positions: m.positions });
    }
    out.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
    return out.slice(0, 100);
  }, [open, query, fileList]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${selected}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [selected, open, results]);

  if (!open) return null;

  const choose = (idx: number) => {
    const m = results[idx];
    if (!m) return;
    getState().patch({ quickOpen: false });
    void openFile(m.path);
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/45 px-4 pt-[9vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) getState().patch({ quickOpen: false });
      }}
    >
      <div
        className="fade-in w-[640px] max-w-[92vw] overflow-hidden rounded-xl border border-border bg-elev"
        style={{ boxShadow: "var(--shadow)" }}
        role="dialog"
        aria-modal="true"
        aria-label="快速打开文件"
      >
        <div className="flex h-12 items-center gap-2.5 border-b border-border px-4">
          <Search size={16} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-primary outline-none"
            placeholder="输入文件名或路径进行模糊匹配…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelected((i) => Math.min(Math.max(0, results.length - 1), i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelected((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(selected);
              } else if (e.key === "Escape") {
                e.preventDefault();
                getState().patch({ quickOpen: false });
              }
            }}
          />
          {!fileListLoaded && fileList.length === 0 && (
            <span className="flex shrink-0 items-center gap-1.5 text-[11.5px] text-muted">
              <Loader2 size={13} className="spin" />
              扫描文件…
            </span>
          )}
        </div>
        <div ref={listRef} className="max-h-[58vh] overflow-auto py-1 select-none">
          {results.length === 0 ? (
            <div className="px-4 py-6 text-center text-[12.5px] text-muted">
              {!fileListLoaded && fileList.length === 0
                ? "正在扫描项目文件…"
                : query.trim()
                  ? `没有匹配 「${query.trim()}」 的文件`
                  : "项目中没有可打开的文件"}
            </div>
          ) : (
            results.map((m, i) => (
              <button
                key={m.path}
                data-idx={i}
                className={`flex w-full items-center gap-2.5 px-4 py-1.5 text-left font-mono text-[12.5px] ${
                  i === selected ? "bg-accent-bg" : "hover:bg-hover"
                }`}
                onMouseMove={() => {
                  if (selected !== i) setSelected(i);
                }}
                onClick={() => choose(i)}
                title={m.path}
              >
                <FileIcon name={m.path.split("/").pop() ?? m.path} size={14} />
                <span className="min-w-0 flex-1 truncate">
                  <PathLabel path={m.path} positions={m.positions} />
                </span>
              </button>
            ))
          )}
        </div>
        <div className="flex h-7 items-center gap-3 border-t border-border bg-panel px-4 text-[10.5px] text-muted select-none">
          <span className="kbd">↑↓</span>
          <span>选择</span>
          <span className="kbd">Enter</span>
          <span>打开</span>
          <span className="kbd">Esc</span>
          <span>关闭</span>
          <span className="ml-auto">
            {results.length}
            {fileList.length > results.length ? ` / ${fileList.length}` : ""} 个文件
          </span>
        </div>
      </div>
    </div>
  );
}
