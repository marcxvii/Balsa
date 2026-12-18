import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { FileSearch, Loader2, Search, Regex } from "lucide-react";
import { api } from "../lib/api";
import { normalizePath, openFile } from "../lib/fileActions";
import { getState, useApp } from "../lib/store";

function Highlight({
  text,
  query,
  caseSensitive,
  regex,
}: {
  text: string;
  query: string;
  caseSensitive: boolean;
  regex: boolean;
}) {
  if (!query || regex) return <>{text}</>;
  const hay = caseSensitive ? text : text.toLowerCase();
  const needle = caseSensitive ? query : query.toLowerCase();
  const parts: ReactNode[] = [];
  let idx = 0;
  let key = 0;
  while (needle) {
    const pos = hay.indexOf(needle, idx);
    if (pos === -1) {
      parts.push(text.slice(idx));
      break;
    }
    if (pos > idx) parts.push(text.slice(idx, pos));
    parts.push(
      <mark key={key++} className="rounded-sm bg-accent-bg px-0 text-accent">
        {text.slice(pos, pos + needle.length)}
      </mark>,
    );
    idx = pos + needle.length;
  }
  return <>{parts}</>;
}

export function SearchPanel() {
  const root = useApp((s) => s.projectRoot);
  const query = useApp((s) => s.searchQuery);
  const regex = useApp((s) => s.searchRegex);
  const caseSensitive = useApp((s) => s.searchCaseSensitive);
  const include = useApp((s) => s.searchInclude);
  const exclude = useApp((s) => s.searchExclude);
  const openOnly = useApp((s) => s.searchOpenOnly);
  const tabs = useApp((s) => s.tabs);
  const result = useApp((s) => s.searchResult);
  const loading = useApp((s) => s.searchLoading);
  const error = useApp((s) => s.searchError);
  const patch = useApp((s) => s.patch);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!root) return;
    const q = query.trim();
    if (!q) {
      seqRef.current += 1;
      patch({ searchResult: null, searchLoading: false, searchError: null });
      return;
    }
    const seq = ++seqRef.current;
    patch({ searchLoading: true, searchError: null });
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchText(
          root,
          q,
          regex,
          caseSensitive,
          include.trim() || null,
          exclude.trim() || null,
        );
        if (seq !== seqRef.current || getState().projectRoot !== root) return;
        if (res.cancelled) {
          patch({ searchLoading: false });
          return;
        }
        patch({ searchResult: res, searchLoading: false });
      } catch (e) {
        if (seq !== seqRef.current || getState().projectRoot !== root) return;
        patch({ searchLoading: false, searchError: String(e), searchResult: null });
      }
    }, 380);
    return () => window.clearTimeout(timer);
  }, [root, query, regex, caseSensitive, include, exclude, patch]);

  const trimmed = query.trim();

  const openPaths = useMemo(() => {
    const set = new Set<string>();
    for (const t of tabs) {
      if (t.kind === "file") set.add(normalizePath(t.path));
    }
    return set;
  }, [tabs]);

  const visibleMatches = useMemo(() => {
    const all = result?.matches ?? [];
    if (!openOnly) return all;
    return all.filter((m) => openPaths.has(normalizePath(m.path)));
  }, [result, openOnly, openPaths]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 space-y-2 border-b border-border p-2.5">
        <div className="relative">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            className="field pl-8"
            placeholder="搜索文本…"
            value={query}
            onChange={(e) => patch({ searchQuery: e.target.value })}
            spellCheck={false}
            autoFocus
          />
          {loading && (
            <Loader2 size={13} className="spin absolute right-2.5 top-1/2 -translate-y-1/2 text-muted" />
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            className={`btn btn-xs ${caseSensitive ? "border-accent bg-accent-bg text-accent" : ""}`}
            onClick={() => patch({ searchCaseSensitive: !caseSensitive })}
            title="区分大小写"
          >
            Aa
          </button>
          <button
            className={`btn btn-xs ${regex ? "border-accent bg-accent-bg text-accent" : ""}`}
            onClick={() => patch({ searchRegex: !regex })}
            title="正则表达式"
          >
            <Regex size={12} />
            .*
          </button>
          <button
            className={`btn btn-xs ${openOnly ? "border-accent bg-accent-bg text-accent" : ""}`}
            onClick={() => patch({ searchOpenOnly: !openOnly })}
            title="仅显示当前已打开标签页中的匹配"
          >
            <FileSearch size={12} />
            仅已打开
          </button>
          <span className="ml-auto text-[11px] text-muted" title="默认排除 node_modules / .git / dist / build / src/.umi">
            默认排除依赖与产物
          </span>
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          <input
            className="field h-6 px-2 font-mono text-[11px]"
            placeholder="包含：src/**/*.{ts,tsx}"
            value={include}
            onChange={(e) => patch({ searchInclude: e.target.value })}
            spellCheck={false}
            title="包含路径模式（glob），多个用逗号分隔"
          />
          <input
            className="field h-6 px-2 font-mono text-[11px]"
            placeholder="排除：**/*.test.ts"
            value={exclude}
            onChange={(e) => patch({ searchExclude: e.target.value })}
            spellCheck={false}
            title="排除路径模式（glob），多个用逗号分隔"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto selectable">
        {!trimmed ? (
          <div className="px-3 py-4 text-[12px] leading-relaxed text-muted">
            输入关键字后在项目中搜索文本内容。点击结果可跳转到对应文件的具体行列。
          </div>
        ) : error ? (
          <div className="m-2.5 whitespace-pre-wrap rounded-lg border border-danger/50 bg-danger-bg p-2.5 text-[12px] text-danger selectable">
            {error}
          </div>
        ) : result ? (
          <>
            <div className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-[11px] text-muted">
              <span>
                {visibleMatches.length} 个匹配
                {openOnly && result.matches.length !== visibleMatches.length && (
                  <span>（共 {result.matches.length}）</span>
                )}
              </span>
              <span className="badge badge-muted h-[16px] px-1.5 text-[10px]">
                引擎 {result.engine}
              </span>
              {result.truncated && <span className="text-warn">结果过多，已截断</span>}
            </div>
            {visibleMatches.length === 0 ? (
              <div className="px-3 py-4 text-[12px] text-muted">
                {openOnly && result.matches.length > 0
                  ? "当前已打开的文件中没有匹配项"
                  : "没有找到匹配项"}
              </div>
            ) : (
              <div className="py-1">
                {visibleMatches.map((m, i) => (
                  <button
                    key={`${m.path}:${m.line}:${m.column}:${i}`}
                    className="block w-full px-3 py-1.5 text-left hover:bg-hover"
                    onClick={() => void openFile(m.path, { line: m.line, column: m.column })}
                    title={`${m.path}:${m.line}:${m.column}`}
                  >
                    <div className="flex items-baseline gap-1.5 text-[11.5px]">
                      <span className="truncate font-medium text-primary">{m.path}</span>
                      <span className="shrink-0 font-mono text-[10.5px] text-muted">
                        {m.line}:{m.column}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11.5px] text-secondary">
                      <Highlight
                        text={m.text.trim()}
                        query={trimmed}
                        caseSensitive={caseSensitive}
                        regex={regex}
                      />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="px-3 py-4 text-[12px] text-muted">正在搜索…</div>
        )}
      </div>
    </div>
  );
}
