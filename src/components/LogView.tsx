import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  Loader2,
  RefreshCw,
  Search,
  Tag,
} from "lucide-react";
import { basename } from "../lib/fileActions";
import { absoluteTime, relativeTime } from "../lib/format";
import {
  loadBranches,
  loadLog,
  loadLogDetail,
  loadMoreLog,
  openCommitFileDiff,
} from "../lib/gitActions";
import { useApp } from "../lib/store";
import type { BranchInfo, CommitFile, CommitInfo } from "../types";
import { FileIcon } from "./FileIcon";

const ROW_H = 34;
const CY = ROW_H / 2;
const LANE_GAP = 12;
const X0 = 10;
const PALETTE = [
  "var(--graph-1)",
  "var(--graph-2)",
  "var(--graph-3)",
  "var(--graph-4)",
  "var(--graph-5)",
  "var(--graph-6)",
  "var(--graph-7)",
  "var(--graph-8)",
];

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
          strokeWidth={1.5}
          opacity={0.7}
        />
      ))}
      {row.enter && (
        <line
          x1={xOf(row.enter.x)}
          y1={0}
          x2={xOf(row.enter.x)}
          y2={CY}
          stroke={row.enter.color}
          strokeWidth={1.7}
        />
      )}
      {row.edges.map((e, i) => (
        <path
          key={`e${i}`}
          d={`M ${xOf(e.x1)} ${CY} C ${xOf(e.x1)} ${CY + 9}, ${xOf(e.x2)} ${ROW_H - 9}, ${xOf(e.x2)} ${ROW_H}`}
          fill="none"
          stroke={e.color}
          strokeWidth={1.7}
        />
      ))}
      {row.merge && (
        <circle cx={xOf(row.col)} cy={CY} r={5.5} fill="none" stroke={row.color} strokeWidth={1.2} opacity={0.5} />
      )}
      <circle cx={xOf(row.col)} cy={CY} r={3.8} fill={row.color} stroke="var(--bg-editor)" strokeWidth={1.1} />
    </svg>
  );
}

function RefBadge({ name }: { name: string }) {
  if (name === "HEAD") {
    return (
      <span className="badge h-[17px] gap-1 border border-accent/50 bg-accent-bg px-1.5 text-[10px] font-bold text-accent">
        HEAD
      </span>
    );
  }
  if (name.startsWith("tag: ")) {
    return (
      <span className="badge h-[17px] gap-1 border border-warn/50 bg-warn-bg px-1.5 text-[10px] text-warn" title={name}>
        <Tag size={9} />
        {name.slice(5)}
      </span>
    );
  }
  const remote = name.includes("/");
  return (
    <span
      className={`badge h-[17px] max-w-[170px] gap-1 border px-1.5 text-[10px] ${
        remote
          ? "border-border-strong bg-hover text-secondary"
          : "border-ok/45 bg-ok-bg text-ok"
      }`}
      title={name}
    >
      <Tag size={9} className="shrink-0" />
      <span className="truncate">{name}</span>
    </span>
  );
}

function formatLogDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function commitFileTone(status: string): string {
  switch (status) {
    case "A":
      return "text-ok";
    case "D":
      return "text-danger line-through";
    case "R":
    case "C":
      return "text-accent";
    default:
      return "text-primary";
  }
}

interface FileDirNode {
  name: string;
  path: string;
  dirs: Map<string, FileDirNode>;
  files: CommitFile[];
}

function buildCommitFileTree(files: CommitFile[]): FileDirNode {
  const root: FileDirNode = { name: "", path: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/");
    let node = root;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      let child = node.dirs.get(part);
      if (!child) {
        child = { name: part, path: acc, dirs: new Map(), files: [] };
        node.dirs.set(part, child);
      }
      node = child;
    }
    node.files.push(f);
  }
  const sort = (n: FileDirNode) => {
    n.files.sort((a, b) => a.path.localeCompare(b.path));
    for (const d of n.dirs.values()) sort(d);
  };
  sort(root);
  return root;
}

function CommitFilesTree({
  files,
  onOpen,
  commitInfo,
}: {
  files: CommitFile[];
  onOpen: (f: CommitFile) => void;
  commitInfo: CommitInfo;
}) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const tree = useMemo(() => buildCommitFileTree(files), [files]);
  const renderDir = (node: FileDirNode, depth: number) => (
    <>
      {Array.from(node.dirs.values()).map((d) => {
        const isCollapsed = !!collapsed[d.path];
        return (
          <div key={`d:${d.path}`}>
            <button
              className="flex h-[26px] w-full items-center gap-1 rounded px-1 text-left hover:bg-hover"
              style={{ paddingLeft: 4 + depth * 12 }}
              onClick={() => setCollapsed((c) => ({ ...c, [d.path]: !c[d.path] }))}
            >
              {isCollapsed ? (
                <ChevronRight size={12} className="shrink-0 text-muted" />
              ) : (
                <ChevronDown size={12} className="shrink-0 text-muted" />
              )}
              <Folder size={13} className="shrink-0 text-warn" />
              <span className="truncate text-[12px] text-primary">{d.name}</span>
            </button>
            {!isCollapsed && renderDir(d, depth + 1)}
          </div>
        );
      })}
      {node.files.map((f) => (
        <button
          key={`f:${f.path}:${f.status}`}
          className="flex h-[26px] w-full items-center gap-1.5 rounded px-1 text-left hover:bg-hover"
          style={{ paddingLeft: 4 + (depth + 1) * 12 }}
          onClick={() => onOpen(f)}
          title={`${f.old_path && f.old_path !== f.path ? `${f.old_path} → ` : ""}${f.path}（点击查看并排 Diff）`}
        >
          <FileIcon name={basename(f.path)} size={13} />
          <span className={`min-w-0 flex-1 truncate text-[12px] ${commitFileTone(f.status)}`}>
            {basename(f.path)}
          </span>
        </button>
      ))}
    </>
  );
  return (
    <div className="px-1 py-0.5">
      <div className="px-1 pb-1 text-[10.5px] text-muted" title={commitInfo.hash}>
        {commitInfo.short_hash} · {files.length} 个文件
      </div>
      {renderDir(tree, 0)}
    </div>
  );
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
      <div className="flex h-full items-center justify-center px-5 text-center text-[12px] text-muted">
        选择一条提交记录查看变更文件与提交详情。
      </div>
    );
  }
  const body = detail.body.trim();
  const extraBody = body && body !== detail.info.subject.trim() ? body : "";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-[28px] shrink-0 items-center gap-1.5 border-b border-border px-2.5 text-[11px] font-medium text-secondary">
        <GitCommitHorizontal size={13} className="text-accent" />
        变更文件
      </div>
      <div className="min-h-0 flex-1 overflow-auto selectable">
        {detail.files.length === 0 ? (
          <div className="px-3 py-3 text-[12px] text-muted">该提交没有变更文件（可能为空提交或合并提交）。</div>
        ) : (
          <CommitFilesTree
            files={detail.files}
            commitInfo={detail.info}
            onOpen={(f) => void openCommitFileDiff(detail.info, f, detail.files)}
          />
        )}
      </div>
      <div className="max-h-[42%] shrink-0 overflow-auto border-t border-border px-2.5 py-2 text-[11px] selectable">
        <div className="space-y-1 text-secondary">
          <div className="flex gap-2">
            <span className="w-9 shrink-0 text-muted">作者</span>
            <span className="min-w-0 break-words text-primary">
              {detail.info.author}
              {detail.info.email ? <span className="text-muted"> &lt;{detail.info.email}&gt;</span> : null}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-9 shrink-0 text-muted">时间</span>
            <span className="text-primary" title={relativeTime(detail.info.date)}>
              {absoluteTime(detail.info.date)}
            </span>
          </div>
          <div className="flex gap-2">
            <span className="w-9 shrink-0 text-muted">提交</span>
            <span className="break-all font-mono text-primary">{detail.info.hash}</span>
          </div>
        </div>
        {extraBody && (
          <pre className="mt-2 max-h-[150px] overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-editor p-2 font-mono text-[11px] leading-relaxed text-secondary">
            {extraBody}
          </pre>
        )}
      </div>
    </div>
  );
}

function BranchTreeRow({
  label,
  active,
  icon,
  onClick,
  title,
}: {
  label: string;
  active: boolean;
  icon?: React.ReactNode;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      className={`flex h-[24px] w-full items-center gap-1.5 rounded px-1.5 text-left text-[12px] ${
        active ? "bg-active font-medium text-accent" : "text-primary hover:bg-hover"
      }`}
      onClick={onClick}
      title={title ?? label}
    >
      {icon ?? <GitBranch size={12} className={`shrink-0 ${active ? "text-accent" : "text-info"} opacity-80`} />}
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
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
  const listRef = useRef<HTMLDivElement>(null);
  const firstRef = useRef(true);
  const [localOpen, setLocalOpen] = useState(true);
  const [remoteOpen, setRemoteOpen] = useState(false);
  const [dateFilter, setDateFilter] = useState<"all" | "7d" | "30d">("all");

  useEffect(() => {
    if (!projectRoot) return;
    void loadBranches();
    void loadLog(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectRoot]);

  useEffect(() => {
    if (!projectRoot) return;
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void loadLog(true);
    }, 280);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logBranch, logSearch, logAuthor]);

  const visibleCommits = useMemo(() => {
    if (dateFilter === "all") return commits;
    const days = dateFilter === "7d" ? 7 : 30;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    return commits.filter((c) => {
      const t = new Date(c.date).getTime();
      return Number.isNaN(t) || t >= cutoff;
    });
  }, [commits, dateFilter]);

  const graph = useMemo(() => computeGraph(visibleCommits), [visibleCommits]);

  const local = useMemo(() => branches.branches.filter((b) => !b.remote), [branches]);
  const remote = useMemo(() => branches.branches.filter((b) => b.remote), [branches]);

  const selectBranch = (name: string) => {
    if (name === branches.current) patch({ logBranch: "" });
    else patch({ logBranch: name });
  };

  const renderBranch = (b: BranchInfo) => {
    const active =
      b.remote || b.current ? (logBranch === b.name || (b.current && logBranch === "")) : logBranch === b.name;
    return (
      <BranchTreeRow
        key={`${b.remote ? "r" : "l"}:${b.name}`}
        label={b.name}
        active={active}
        onClick={() => selectBranch(b.name)}
        title={b.remote ? `远程分支 ${b.name}` : b.upstream ? `${b.name} → ${b.upstream}` : b.name}
      />
    );
  };

  return (
    <div className="flex h-full min-h-0 bg-editor select-none">
      {/* Branch filter tree */}
      <aside className="flex w-[188px] shrink-0 flex-col overflow-auto border-r border-border bg-panel px-1.5 py-1.5 text-[12px]">
        <BranchTreeRow
          label="HEAD(当前分支)"
          active={logBranch === ""}
          onClick={() => patch({ logBranch: "" })}
          title="当前分支的提交历史"
        />
        <div className="mt-1.5">
          <button
            className="flex h-[24px] w-full items-center gap-1 px-0.5 text-left text-[11.5px] font-medium text-secondary hover:text-primary"
            onClick={() => setLocalOpen((v) => !v)}
          >
            {localOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            本地
            <span className="ml-auto text-[10.5px] text-muted">{local.length}</span>
          </button>
          {localOpen && <div className="pl-2">{local.map(renderBranch)}</div>}
        </div>
        <div className="mt-1">
          <button
            className="flex h-[24px] w-full items-center gap-1 px-0.5 text-left text-[11.5px] font-medium text-secondary hover:text-primary"
            onClick={() => setRemoteOpen((v) => !v)}
          >
            {remoteOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            远程
            <span className="ml-auto text-[10.5px] text-muted">{remote.length}</span>
          </button>
          {remoteOpen && <div className="pl-2">{remote.map(renderBranch)}</div>}
        </div>
      </aside>

      {/* Commit table */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[32px] shrink-0 items-center gap-1 border-b border-border bg-panel px-2">
          <div className="relative w-[170px] shrink-0">
            <Search size={12} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted" />
            <input
              className="h-6 w-full rounded border border-transparent bg-transparent pl-6 pr-2 text-[11.5px] text-primary outline-none placeholder:text-muted hover:bg-hover focus:border-accent focus:bg-input"
              placeholder="搜索提交信息…"
              value={logSearch}
              onChange={(e) => patch({ logSearch: e.target.value })}
              spellCheck={false}
            />
          </div>

          <div className="relative flex h-6 min-w-0 items-center rounded px-1.5 text-[11.5px] text-secondary hover:bg-hover">
            <span className="shrink-0">分支:</span>
            <select
              className="h-full min-w-0 max-w-[170px] cursor-pointer appearance-none truncate bg-transparent pl-1 pr-4 text-[11.5px] text-primary outline-none"
              value={logBranch}
              onChange={(e) => patch({ logBranch: e.target.value })}
              title="选择要查看历史的分支"
            >
              <option value="">{branches.current ?? "当前分支"}</option>
              {branches.branches.map((b) => (
                <option key={`${b.remote ? "r" : "l"}:${b.name}`} value={b.name}>
                  {b.remote ? `${b.name}` : b.name}
                </option>
              ))}
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-1 text-muted" />
          </div>

          <div className="relative flex h-6 w-[92px] shrink-0 items-center rounded px-1.5 text-[11.5px] text-secondary hover:bg-hover">
            <span className="shrink-0">用户:</span>
            <input
              className="h-full min-w-0 flex-1 bg-transparent pl-1 text-[11.5px] text-primary outline-none placeholder:text-muted"
              placeholder="所有"
              value={logAuthor}
              onChange={(e) => patch({ logAuthor: e.target.value })}
              spellCheck={false}
              title="按作者过滤提交"
            />
          </div>

          <div className="relative flex h-6 shrink-0 items-center rounded px-1.5 text-[11.5px] text-secondary hover:bg-hover">
            <span className="shrink-0">日期:</span>
            <select
              className="h-full cursor-pointer appearance-none bg-transparent pl-1 pr-4 text-[11.5px] text-primary outline-none"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value as "all" | "7d" | "30d")}
              title="按日期过滤"
            >
              <option value="all">所有</option>
              <option value="7d">最近 7 天</option>
              <option value="30d">最近 30 天</option>
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-1 text-muted" />
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button
              className="icon-btn h-6 w-6"
              onClick={() => {
                void loadBranches();
                void loadLog(true);
              }}
              disabled={loading}
              title="刷新提交历史与分支列表"
            >
              {loading ? <Loader2 size={12} className="spin" /> : <RefreshCw size={12} />}
            </button>
          </div>
        </div>

        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-auto"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (hasMore && !loading && el.scrollHeight - el.scrollTop - el.clientHeight < 160) {
              void loadMoreLog();
            }
          }}
        >
          {loading && commits.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-[12px] text-muted">
              <Loader2 size={14} className="spin" />
              正在读取提交历史…
            </div>
          ) : visibleCommits.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-8 text-[12px] text-muted">
              <CircleAlert size={16} />
              <span>{logSearch || logAuthor || dateFilter !== "all" ? "没有匹配筛选条件的提交记录" : "当前分支没有提交记录"}</span>
            </div>
          ) : (
            <>
              {visibleCommits.map((c, idx) => {
                const row = graph.rows[idx];
                const active = detailHash === c.hash;
                return (
                  <button
                    key={c.hash}
                    className={`flex h-[34px] w-full items-center pr-2.5 text-left ${
                      active ? "bg-active" : "hover:bg-hover"
                    }`}
                    onClick={() => {
                      if (!(detailLoading && detailHash === c.hash)) void loadLogDetail(c.hash);
                    }}
                    title={`${c.subject}\n${c.author} · ${absoluteTime(c.date)}\n${c.hash}`}
                  >
                    <GraphCell row={row} width={graph.width} />
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 pl-1.5">
                      <span className="truncate text-[12px] text-primary">{c.subject}</span>
                      {c.refs.map((r, i) => (
                        <RefBadge key={`${r}:${i}`} name={r} />
                      ))}
                    </div>
                    <span className="w-[104px] shrink-0 truncate pl-2 text-[11.5px] text-secondary">{c.author}</span>
                    <span
                      className="w-[118px] shrink-0 truncate pl-2 text-right text-[11.5px] text-muted"
                      title={absoluteTime(c.date)}
                    >
                      {formatLogDate(c.date)}
                    </span>
                  </button>
                );
              })}
              <div className="flex items-center justify-center gap-2 py-2.5 text-[11.5px] text-muted">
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
      </div>

      {/* Commit details */}
      <aside className="flex w-[270px] shrink-0 flex-col overflow-hidden border-l border-border bg-panel">
        <DetailPane />
      </aside>
    </div>
  );
}
