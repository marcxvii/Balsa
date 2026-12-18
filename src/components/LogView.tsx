import { useEffect, useMemo, useRef } from "react";
import {
  ChevronDown,
  CircleAlert,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  RefreshCw,
  Search,
} from "lucide-react";
import { absoluteTime, relativeTime } from "../lib/format";
import {
  loadBranches,
  loadLog,
  loadLogDetail,
  loadMoreLog,
  openCommitFileDiff,
} from "../lib/gitActions";
import { useApp } from "../lib/store";
import type { CommitFile, CommitInfo } from "../types";

const ROW_H = 46;
const CY = ROW_H / 2;
const LANE_GAP = 14;
const X0 = 12;
const PALETTE = ["#6b9bff", "#7fd88f", "#e0af68", "#f7768e", "#bb9af7", "#7dcfff", "#ff9e64", "#9ece6a"];

const xOf = (lane: number) => X0 + lane * LANE_GAP;

interface GraphEdge {
  x1: number;
  x2: number;
  color: string;
}

interface GraphRow {
  col: number;
  color: string;
  enter: { x: number; color: string } | null;
  top: { x: number; color: string }[];
  edges: GraphEdge[];
  merge: boolean;
}

function computeGraph(commits: CommitInfo[]): { rows: GraphRow[]; width: number } {
  const lanes: (string | null)[] = [];
  const colors: string[] = [];
  let colorSeq = 0;
  const fresh = () => PALETTE[colorSeq++ % PALETTE.length];
  const rows: GraphRow[] = [];
  let maxCols = 1;

  for (const c of commits) {
    let col = lanes.indexOf(c.hash);
    let fromTop = false;
    if (col === -1) {
      col = lanes.length;
      lanes.push(c.hash);
      colors.push(fresh());
    } else {
      fromTop = true;
    }
    const color = colors[col] || fresh();
    colors[col] = color;
    lanes[col] = null;

    const top: { x: number; color: string }[] = [];
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] == null) continue;
      if (fromTop && i === col) continue;
      top.push({ x: i, color: colors[i] || PALETTE[0] });
    }

    const edges: GraphEdge[] = [];
    const parents = c.parents ?? [];
    for (let pi = 0; pi < parents.length; pi++) {
      const p = parents[pi];
      const existing = lanes.indexOf(p);
      if (existing !== -1) {
        edges.push({ x1: col, x2: existing, color: colors[existing] || PALETTE[0] });
        continue;
      }
      let slot = -1;
      if (pi === 0 && lanes[col] == null) slot = col;
      if (slot === -1) {
        for (let j = 0; j < lanes.length; j++) {
          if (lanes[j] == null) {
            slot = j;
            break;
          }
        }
      }
      if (slot === -1) {
        slot = lanes.length;
        lanes.push(null);
        colors.push("");
      }
      const c2 = slot === col ? color : fresh();
      lanes[slot] = p;
      colors[slot] = c2;
      edges.push({ x1: col, x2: slot, color: c2 });
    }

    while (lanes.length > 0 && lanes[lanes.length - 1] == null) {
      lanes.pop();
      colors.pop();
    }
    maxCols = Math.max(maxCols, col + 1, lanes.length);
    rows.push({
      col,
      color,
      enter: fromTop ? { x: col, color } : null,
      top,
      edges,
      merge: parents.length > 1,
    });
  }
  return { rows, width: X0 * 2 + (Math.max(1, maxCols) - 1) * LANE_GAP };
}

function GraphCell({ row, width }: { row: GraphRow; width: number }) {
  return (
    <svg width={width} height={ROW_H} className="block shrink-0" aria-hidden="true">
      {row.top.map((t, i) => (
        <line
          key={`t${i}`}
          x1={xOf(t.x)}
          y1={0}
          x2={xOf(t.x)}
          y2={ROW_H}
          stroke={t.color}
          strokeWidth={1.6}
          opacity={0.72}
        />
      ))}
      {row.enter && (
        <line
          x1={xOf(row.enter.x)}
          y1={0}
          x2={xOf(row.enter.x)}
          y2={CY}
          stroke={row.enter.color}
          strokeWidth={1.8}
        />
      )}
      {row.edges.map((e, i) => (
        <path
          key={`e${i}`}
          d={`M ${xOf(e.x1)} ${CY} C ${xOf(e.x1)} ${CY + 12}, ${xOf(e.x2)} ${ROW_H - 12}, ${xOf(e.x2)} ${ROW_H}`}
          fill="none"
          stroke={e.color}
          strokeWidth={1.8}
        />
      ))}
      {row.merge && (
        <circle cx={xOf(row.col)} cy={CY} r={6.5} fill="none" stroke={row.color} strokeWidth={1.3} opacity={0.5} />
      )}
      <circle cx={xOf(row.col)} cy={CY} r={4.2} fill={row.color} stroke="var(--bg-editor)" strokeWidth={1.2} />
    </svg>
  );
}

function RefBadge({ name }: { name: string }) {
  if (name === "HEAD") {
    return <span className="badge badge-accent h-[17px] px-1.5 text-[10px] font-bold">HEAD</span>;
  }
  if (name.startsWith("tag: ")) {
    return (
      <span className="badge badge-warn h-[17px] px-1.5 text-[10px]" title={name}>
        {name.slice(5)}
      </span>
    );
  }
  const remote = name.includes("/");
  return (
    <span
      className={`badge h-[17px] max-w-[150px] truncate px-1.5 text-[10px] ${remote ? "badge-muted" : "badge-accent"}`}
      title={name}
    >
      {name}
    </span>
  );
}

function commitFileBadge(status: string): { letter: string; cls: string; label: string } {
  switch (status) {
    case "A":
      return { letter: "A", cls: "text-ok", label: "新增" };
    case "D":
      return { letter: "D", cls: "text-danger", label: "删除" };
    case "R":
      return { letter: "R", cls: "text-accent", label: "重命名" };
    case "C":
      return { letter: "C", cls: "text-accent", label: "复制" };
    default:
      return { letter: "M", cls: "text-warn", label: "修改" };
  }
}

function DetailPane() {
  const detail = useApp((s) => s.logDetail);
  const loading = useApp((s) => s.logDetailLoading);
  const detailHash = useApp((s) => s.logDetailHash);

  if (loading && (!detail || detail.info.hash !== detailHash)) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-[12px] text-muted">
        <Loader2 size={14} className="spin" />
        正在读取提交详情…
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-[12px] text-muted">
        选择左侧的一条提交记录查看完整说明与变更文件。
      </div>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-auto selectable">
        <div className="border-b border-border p-3.5">
          <div className="flex items-start gap-2">
            <GitCommitHorizontal size={15} className="mt-0.5 shrink-0 text-accent" />
            <h3 className="min-w-0 flex-1 text-[13.5px] font-semibold leading-snug text-primary">
              {detail.info.subject}
            </h3>
          </div>
          {detail.info.refs.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {detail.info.refs.map((r, i) => (
                <RefBadge key={`${r}:${i}`} name={r} />
              ))}
            </div>
          )}
          <div className="mt-3 space-y-1.5 text-[11.5px] text-secondary">
            <div className="flex gap-2">
              <span className="w-12 shrink-0 text-muted">提交</span>
              <span className="break-all font-mono text-primary">{detail.info.hash}</span>
            </div>
            <div className="flex gap-2">
              <span className="w-12 shrink-0 text-muted">作者</span>
              <span className="min-w-0 break-words text-primary">
                {detail.info.author}
                {detail.info.email ? <span className="text-muted"> &lt;{detail.info.email}&gt;</span> : null}
              </span>
            </div>
            <div className="flex gap-2">
              <span className="w-12 shrink-0 text-muted">时间</span>
              <span className="text-primary">{absoluteTime(detail.info.date)}</span>
            </div>
          </div>
          {detail.body.trim() && detail.body.trim() !== detail.info.subject.trim() && (
            <pre className="mt-3 max-h-[240px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-editor p-2.5 font-mono text-[11.5px] leading-relaxed text-secondary selectable">
              {detail.body.trim()}
            </pre>
          )}
        </div>
        <div className="px-3.5 pb-2 pt-3 text-[11px] font-semibold uppercase tracking-wider text-muted">
          变更文件（{detail.files.length}）
        </div>
        {detail.files.length === 0 ? (
          <div className="px-3.5 pb-3 text-[12px] text-muted">该提交没有变更文件（可能为空提交或合并提交）。</div>
        ) : (
          <div className="pb-2">
            {detail.files.map((f: CommitFile) => {
              const b = commitFileBadge(f.status);
              return (
                <button
                  key={`${f.path}:${f.status}`}
                  className="flex w-full items-center gap-2 px-3.5 py-[5px] text-left hover:bg-hover"
                  onClick={() => void openCommitFileDiff(detail.info, f)}
                  title={`${f.path}（点击查看与父提交的并排 Diff）`}
                >
                  <span className={`w-3 shrink-0 text-center font-mono text-[10.5px] font-bold ${b.cls}`} title={b.label}>
                    {b.letter}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-primary">
                    {f.old_path && f.old_path !== f.path ? (
                      <>
                        <span className="text-muted line-through">{f.old_path}</span>
                        {" → "}
                      </>
                    ) : null}
                    {f.path}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function LogView() {
  const projectRoot = useApp((s) => s.projectRoot);
  const commits = useApp((s) => s.logCommits);
  const branches = useApp((s) => s.logBranches);
  const logBranch = useApp((s) => s.logBranch);
  const logSearch = useApp((s) => s.logSearch);
  const logAuthor = useApp((s) => s.logAuthor);
  const loading = useApp((s) => s.logLoading);
  const hasMore = useApp((s) => s.logHasMore);
  const detailHash = useApp((s) => s.logDetailHash);
  const detailLoading = useApp((s) => s.logDetailLoading);
  const patch = useApp((s) => s.patch);
  const firstRef = useRef(true);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!projectRoot) return;
    if (firstRef.current) {
      firstRef.current = false;
      void loadBranches();
      void loadLog(true);
      return;
    }
    const timer = window.setTimeout(() => {
      void loadLog(true);
    }, 320);
    return () => window.clearTimeout(timer);
  }, [projectRoot, logBranch, logSearch, logAuthor]);

  const graph = useMemo(() => computeGraph(commits), [commits]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor select-none">
      <div className="flex h-[42px] shrink-0 flex-wrap items-center gap-2 border-b border-border bg-panel px-3">
        <div className="flex min-w-0 items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11.5px] text-muted">
            <GitBranch size={13} className="text-accent" />
            分支
          </label>
          <div className="relative">
            <select
              className="field h-7 w-[210px] cursor-pointer appearance-none pr-7 text-[12px]"
              value={logBranch}
              onChange={(e) => patch({ logBranch: e.target.value })}
              title="选择要查看历史的分支"
            >
              <option value="">
                当前分支{branches.current ? `（${branches.current}）` : ""}
              </option>
              {branches.branches.map((b) => (
                <option key={`${b.remote ? "r" : "l"}:${b.name}`} value={b.name}>
                  {b.remote ? `远程 / ${b.name}` : b.name}
                  {b.current ? "（当前）" : ""}
                </option>
              ))}
            </select>
            <ChevronDown size={13} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted" />
          </div>
        </div>

        <div className="relative min-w-[160px] flex-1">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="field h-7 pl-8 text-[12px]"
            placeholder="搜索提交信息（关键字）…"
            value={logSearch}
            onChange={(e) => patch({ logSearch: e.target.value })}
            spellCheck={false}
          />
        </div>
        <input
          className="field h-7 w-[150px] text-[12px]"
          placeholder="按作者过滤…"
          value={logAuthor}
          onChange={(e) => patch({ logAuthor: e.target.value })}
          spellCheck={false}
        />
        <button
          className="btn btn-sm"
          onClick={() => {
            void loadBranches();
            void loadLog(true);
          }}
          disabled={loading}
          title="刷新提交历史与分支列表"
        >
          {loading ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
          刷新
        </button>
      </div>

      <div className="flex min-h-0 flex-1">
        <div
          ref={listRef}
          className="min-h-0 min-w-0 flex-1 overflow-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (hasMore && !loading && el.scrollHeight - el.scrollTop - el.clientHeight < 160) {
              void loadMoreLog();
            }
          }}
        >
          {loading && commits.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-[12px] text-muted">
              <Loader2 size={14} className="spin" />
              正在读取提交历史…
            </div>
          ) : commits.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-12 text-[12.5px] text-muted">
              <CircleAlert size={18} />
              <span>{logSearch || logAuthor ? "没有匹配筛选条件的提交记录" : "当前分支没有提交记录（或不是 Git 仓库）"}</span>
            </div>
          ) : (
            <>
              {commits.map((c, idx) => {
                const row = graph.rows[idx];
                const active = detailHash === c.hash;
                return (
                  <button
                    key={c.hash}
                    className={`flex h-[46px] w-full items-center pr-3 text-left ${
                      active ? "bg-active" : "hover:bg-hover"
                    }`}
                    onClick={() => {
                      if (!(detailLoading && detailHash === c.hash)) void loadLogDetail(c.hash);
                    }}
                    title={`${c.subject}\n${c.author} · ${absoluteTime(c.date)}\n${c.hash}`}
                  >
                    <GraphCell row={row} width={graph.width} />
                    <div className="min-w-0 flex-1 pl-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate text-[12.5px] font-medium text-primary">{c.subject}</span>
                        {c.refs.map((r, i) => (
                          <RefBadge key={`${r}:${i}`} name={r} />
                        ))}
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11px] text-muted">
                        <span className="truncate">{c.author}</span>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0" title={absoluteTime(c.date)}>
                          {relativeTime(c.date)}
                        </span>
                        <span className="shrink-0">·</span>
                        <span className="shrink-0 font-mono">{c.short_hash}</span>
                      </div>
                    </div>
                  </button>
                );
              })}
              <div className="flex items-center justify-center gap-2 py-3 text-[11.5px] text-muted">
                {loading ? (
                  <>
                    <Loader2 size={12} className="spin" />
                    加载中…
                  </>
                ) : hasMore ? (
                  <button className="btn btn-xs" onClick={() => void loadMoreLog()}>
                    加载更多（每页 200 条）
                  </button>
                ) : (
                  <span>已显示全部 {commits.length} 条提交</span>
                )}
              </div>
            </>
          )}
        </div>

        <aside className="flex w-[380px] shrink-0 flex-col border-l border-border bg-panel">
          <DetailPane />
        </aside>
      </div>
    </div>
  );
}
