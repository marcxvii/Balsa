import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, Regex, Search, X } from "lucide-react";
import { api } from "../lib/api";
import { openFile, reloadOpenTabsFromDisk } from "../lib/fileActions";
import { scheduleGitRefresh } from "../lib/gitActions";
import { getState, useApp } from "../lib/store";
import type { SearchMatch, SearchResult } from "../types";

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

function closePopup() {
  getState().patch({ searchPopup: { open: false, replace: false } });
}

export function GlobalSearchDialog() {
  const popup = useApp((s) => s.searchPopup);
  const root = useApp((s) => s.projectRoot);
  const initial = getState();
  const [query, setQuery] = useState(initial.searchQuery);
  const [replacement, setReplacement] = useState("");
  const [regex, setRegex] = useState(initial.searchRegex);
  const [caseSensitive, setCaseSensitive] = useState(initial.searchCaseSensitive);
  const [include, setInclude] = useState(initial.searchInclude);
  const [exclude, setExclude] = useState(initial.searchExclude);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [nonce, setNonce] = useState(0);
  const seqRef = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!popup.open) return;
    const t = window.setTimeout(() => {
      if (popup.replace) replaceRef.current?.focus();
      else {
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }, 0);
    return () => window.clearTimeout(t);
  }, [popup.open, popup.replace]);

  useEffect(() => {
    if (!popup.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        closePopup();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [popup.open]);

  useEffect(() => {
    if (!popup.open || !root) return;
    const q = query.trim();
    if (!q) {
      seqRef.current += 1;
      setResult(null);
      setError(null);
      setLoading(false);
      return;
    }
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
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
          setLoading(false);
          return;
        }
        setResult(res);
        setLoading(false);
      } catch (e) {
        if (seq !== seqRef.current || getState().projectRoot !== root) return;
        setError(String(e));
        setResult(null);
        setLoading(false);
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [popup.open, root, query, regex, caseSensitive, include, exclude, nonce]);

  const groups = useMemo(() => {
    const map = new Map<string, SearchMatch[]>();
    for (const m of result?.matches ?? []) {
      const arr = map.get(m.path);
      if (arr) arr.push(m);
      else map.set(m.path, [m]);
    }
    return [...map.entries()];
  }, [result]);

  if (!popup.open) return null;
  const trimmed = query.trim();
  const matchCount = result?.matches.length ?? 0;

  const runReplaceAll = async () => {
    if (!root || !trimmed || replacing || loading) return;
    if (matchCount === 0) {
      getState().toast("没有可替换的匹配项", "info");
      return;
    }
    const countLabel = result?.truncated ? `${matchCount}+` : `${matchCount}`;
    const ok = await getState().confirmAction({
      title: "全部替换",
      message: `将在项目中把匹配「${trimmed}」的内容替换为「${replacement}」，涉及 ${countLabel} 处匹配，会直接写入磁盘且无法撤销。`,
      confirmLabel: "全部替换",
      danger: true,
    });
    if (!ok) return;
    setReplacing(true);
    try {
      const res = await api.replaceInText(
        root,
        trimmed,
        replacement,
        regex,
        caseSensitive,
        include.trim() || null,
        exclude.trim() || null,
      );
      if (res.replacements === 0) {
        getState().toast("没有可替换的匹配项", "info");
      } else {
        getState().toast(
          `已替换 ${res.replacements} 处，修改 ${res.files_changed.length} 个文件`,
          "success",
        );
        await reloadOpenTabsFromDisk(false);
        scheduleGitRefresh(300);
        setNonce((n) => n + 1);
      }
    } catch (e) {
      getState().toast(`替换失败: ${e}`, "error");
    } finally {
      setReplacing(false);
    }
  };

  const openMatch = (m: SearchMatch) => {
    closePopup();
    void openFile(m.path, { line: m.line, column: m.column });
  };

  return (
    <div
      className="fixed inset-0 z-[75] flex items-start justify-center bg-black/45 px-4 pt-[8vh]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) closePopup();
      }}
    >
      <div
        className="fade-in flex max-h-[78vh] w-[760px] max-w-[94vw] flex-col overflow-hidden rounded-xl border border-border bg-elev"
        style={{ boxShadow: "var(--shadow)" }}
        role="dialog"
        aria-modal="true"
        aria-label={popup.replace ? "全局搜索并替换" : "全局搜索"}
      >
        <div className="flex min-h-12 shrink-0 items-center gap-2.5 border-b border-border px-4 py-2">
          <Search size={16} className="shrink-0 text-muted" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <input
              ref={inputRef}
              className="h-7 w-full bg-transparent font-mono text-[13.5px] text-primary outline-none"
              placeholder="在项目中搜索文本…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              spellCheck={false}
            />
            {popup.replace && (
              <input
                ref={replaceRef}
                className="h-7 w-full border-t border-border/60 bg-transparent pt-1 font-mono text-[13px] text-primary outline-none"
                placeholder="替换为…（正则模式下支持 $1 等分组引用，Enter 执行全部替换）"
                value={replacement}
                onChange={(e) => setReplacement(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void runReplaceAll();
                  }
                }}
                spellCheck={false}
              />
            )}
          </div>
          {loading && <Loader2 size={14} className="spin shrink-0 text-muted" />}
          <button className="icon-btn h-6 w-6 shrink-0" onClick={closePopup} title="关闭 (Esc)">
            <X size={14} />
          </button>
        </div>

        <div className="shrink-0 space-y-2 border-b border-border px-4 py-2">
          <div className="flex items-center gap-1">
            <button
              className={`btn btn-xs ${caseSensitive ? "border-accent bg-accent-bg text-accent" : ""}`}
              onClick={() => setCaseSensitive(!caseSensitive)}
              title="区分大小写"
            >
              Aa
            </button>
            <button
              className={`btn btn-xs ${regex ? "border-accent bg-accent-bg text-accent" : ""}`}
              onClick={() => setRegex(!regex)}
              title="正则表达式"
            >
              <Regex size={12} />
              .*
            </button>
            <span className="ml-auto text-[11px] text-muted" title="默认排除 node_modules / .git / dist / build 等依赖与产物目录">
              默认排除依赖与产物
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <input
              className="field h-6 px-2 font-mono text-[11px]"
              placeholder="包含：src/**/*.{ts,tsx}"
              value={include}
              onChange={(e) => setInclude(e.target.value)}
              spellCheck={false}
              title="包含路径模式（glob），多个用逗号分隔"
            />
            <input
              className="field h-6 px-2 font-mono text-[11px]"
              placeholder="排除：**/*.test.ts"
              value={exclude}
              onChange={(e) => setExclude(e.target.value)}
              spellCheck={false}
              title="排除路径模式（glob），多个用逗号分隔"
            />
          </div>
          {popup.replace && (
            <div className="flex items-center gap-2">
              <button
                className="btn btn-xs btn-primary"
                disabled={!trimmed || loading || replacing || matchCount === 0}
                onClick={() => void runReplaceAll()}
                title="替换项目中所有匹配项并写入磁盘"
              >
                {replacing && <Loader2 size={11} className="spin" />}
                全部替换
                {trimmed && result ? `（${result.truncated ? `${matchCount}+` : matchCount} 处）` : ""}
              </button>
              <span className="text-[11px] text-muted">替换会直接写入磁盘文件，执行前会再次确认</span>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto select-none">
          {error ? (
            <div className="m-3 whitespace-pre-wrap rounded-lg border border-danger/50 bg-danger-bg p-2.5 text-[12px] text-danger selectable">
              {error}
            </div>
          ) : !trimmed ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-muted">
              输入关键字后在项目中搜索文本内容。点击结果可跳转到对应文件的行列。
            </div>
          ) : loading && !result ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-muted">正在搜索…</div>
          ) : result && matchCount === 0 ? (
            <div className="px-4 py-8 text-center text-[12.5px] text-muted">
              没有找到匹配「{trimmed}」的内容
            </div>
          ) : result ? (
            <div className="py-1">
              {groups.map(([path, matches]) => (
                <div key={path}>
                  <div className="sticky top-0 flex items-center gap-2 border-b border-border/60 bg-elev px-4 py-1.5 text-[11.5px]">
                    <span className="truncate font-medium text-primary" title={path}>
                      {path}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-muted">{matches.length}</span>
                  </div>
                  {matches.map((m, i) => (
                    <button
                      key={`${m.line}:${m.column}:${i}`}
                      className="flex w-full items-baseline gap-2 px-4 py-1 text-left hover:bg-hover"
                      onClick={() => openMatch(m)}
                      title={`${m.path}:${m.line}:${m.column}`}
                    >
                      <span className="w-10 shrink-0 text-right font-mono text-[10.5px] text-muted">
                        {m.line}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px] text-secondary">
                        <Highlight
                          text={m.text.trim()}
                          query={trimmed}
                          caseSensitive={caseSensitive}
                          regex={regex}
                        />
                      </span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex h-7 shrink-0 items-center gap-3 border-t border-border bg-panel px-4 text-[10.5px] text-muted select-none">
          <span className="kbd">Esc</span>
          <span>关闭</span>
          {result && trimmed && (
            <span className="ml-auto flex items-center gap-2">
              <span>
                {matchCount} 个匹配 · {groups.length} 个文件
                {result.truncated ? "（已截断）" : ""}
              </span>
              <span className="badge badge-muted h-[16px] px-1.5 text-[10px]">引擎 {result.engine}</span>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
