import { useMemo } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { api } from "../lib/api";
import { dirname, normalizePath, openFile } from "../lib/fileActions";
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

function TreeRow({
  entry,
  depth,
  ctx,
}: {
  entry: DirEntryInfo;
  depth: number;
  ctx: TreeCtx;
}) {
  const rel = entry.path.replace(/\\/g, "/");
  const norm = normalizePath(rel);
  const isExpanded = useApp((s) => !!s.expandedDirs[rel]);
  const children = useApp((s) => s.dirCache[rel]);
  const pad = 8 + depth * 12;

  if (entry.is_dir) {
    const gitDir = ctx.gitDirMap.get(norm);
    const tsCount = ctx.tsDirCounts.get(rel) ?? 0;
    return (
      <div>
        <button
          className="flex h-[24px] w-full items-center gap-1 pr-2 text-left text-[12.5px] text-primary hover:bg-hover"
          style={{ paddingLeft: pad }}
          onClick={() => void toggleDir(rel)}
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
        {isExpanded &&
          (children ? (
            children.length === 0 ? (
              <div className="py-1 text-[11.5px] text-muted" style={{ paddingLeft: pad + 20 }}>
                空目录
              </div>
            ) : (
              children.map((child) => (
                <TreeRow key={child.path} entry={child} depth={depth + 1} ctx={ctx} />
              ))
            )
          ) : (
            <div className="py-1 text-[11.5px] text-muted" style={{ paddingLeft: pad + 20 }}>
              加载中…
            </div>
          ))}
      </div>
    );
  }

  const gf = ctx.gitFileMap.get(norm);
  const badge = gf ? gitBadge(gf) : null;
  const tsCount = ctx.tsFileCounts.get(norm) ?? 0;
  return (
    <button
      className="flex h-[24px] w-full items-center gap-1.5 pr-2 text-left text-[12.5px] text-primary hover:bg-hover"
      style={{ paddingLeft: pad + 13 }}
      onClick={() => void openFile(rel)}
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

  const rootEntries = dirCache[""];

  return (
    <div className="h-full overflow-auto py-1 select-none">
      {!rootEntries ? (
        <div className="px-3 py-2 text-[12px] text-muted">加载中…</div>
      ) : rootEntries.length === 0 ? (
        <div className="px-3 py-2 text-[12px] text-muted">目录为空</div>
      ) : (
        rootEntries.map((entry) => <TreeRow key={entry.path} entry={entry} depth={0} ctx={ctx} />)
      )}
    </div>
  );
}
