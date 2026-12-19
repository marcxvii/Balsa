import DOMPurify from "dompurify";
import { marked, Renderer, type Token, type Tokens } from "marked";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { dirname, openFile } from "../lib/fileActions";
import { getState } from "../lib/store";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function slugify(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

function tokenText(tokens: Token[] | undefined): string {
  if (!tokens) return "";
  let out = "";
  for (const t of tokens) {
    const children = (t as { tokens?: Token[] }).tokens;
    if (children && children.length > 0) out += tokenText(children);
    else if (typeof (t as { text?: unknown }).text === "string") out += (t as { text: string }).text;
    else out += t.raw ?? "";
  }
  return out;
}

function renderMarkdown(source: string): string {
  const seen = new Map<string, number>();
  const renderer = new Renderer();
  renderer.heading = function (this: Renderer, token: Tokens.Heading) {
    const inner = this.parser.parseInline(token.tokens, this);
    const base = slugify(tokenText(token.tokens) || token.text || "");
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const id = count === 0 ? base : `${base}-${count}`;
    return `<h${token.depth} id="${escapeHtml(id)}">${inner}<a class="md-anchor" href="#${escapeHtml(id)}" aria-hidden="true">#</a></h${token.depth}>\n`;
  };
  renderer.code = (token: Tokens.Code) => {
    const lang = (token.lang ?? "").trim().split(/\s+/)[0] ?? "";
    return `<div class="md-code">${lang ? `<div class="md-code-lang">${escapeHtml(lang)}</div>` : ""}<pre><code>${escapeHtml(token.text)}</code></pre></div>\n`;
  };
  const html = marked.parse(source, { gfm: true, breaks: false, async: false, renderer }) as string;
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "form", "iframe", "object", "embed", "button", "textarea", "select"],
    FORBID_ATTR: ["style", "tabindex", "autofocus"],
  });
}

export function resolveRelativePath(fromFile: string, href: string): string | null {
  const clean = href.replace(/\\/g, "/").trim();
  if (!clean || /^[a-zA-Z]:\//.test(clean)) return null;
  const stack = clean.startsWith("/") ? [] : dirname(fromFile).split("/").filter(Boolean);
  for (const part of clean.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
}

function scrollToAnchor(root: HTMLElement, rawId: string) {
  let id = rawId;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    // keep raw id
  }
  const el = root.querySelector(`[id="${CSS.escape(id)}"]`);
  el?.scrollIntoView({ block: "start" });
}

const FIND_HIGHLIGHT = "md-find";
const FIND_CURRENT_HIGHLIGHT = "md-find-current";

function collectTextNodes(root: HTMLElement): Text[] {
  const out: Text[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    const text = node as Text;
    const parent = text.parentElement;
    if (text.data && !parent?.closest(".md-anchor")) out.push(text);
    node = walker.nextNode();
  }
  return out;
}

function collectMatches(root: HTMLElement, query: string, caseSensitive: boolean): Range[] {
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];
  const ranges: Range[] = [];
  for (const text of collectTextNodes(root)) {
    const hay = caseSensitive ? text.data : text.data.toLowerCase();
    let from = 0;
    for (;;) {
      const idx = hay.indexOf(needle, from);
      if (idx === -1) break;
      const range = document.createRange();
      range.setStart(text, idx);
      range.setEnd(text, idx + needle.length);
      ranges.push(range);
      from = idx + needle.length;
    }
  }
  return ranges;
}

function applyFindHighlights(matches: Range[], active: Range | null) {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  try {
    if (matches.length === 0) {
      CSS.highlights.delete(FIND_HIGHLIGHT);
      CSS.highlights.delete(FIND_CURRENT_HIGHLIGHT);
    } else {
      CSS.highlights.set(FIND_HIGHLIGHT, new Highlight(...matches));
      if (active) CSS.highlights.set(FIND_CURRENT_HIGHLIGHT, new Highlight(active));
      else CSS.highlights.delete(FIND_CURRENT_HIGHLIGHT);
    }
  } catch {
    // ranges may be stale right after a DOM update
  }
}

export function MarkdownPreview({ path, content }: { path: string; content: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const html = useMemo(() => renderMarkdown(content), [content]);
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [matches, setMatches] = useState<Range[]>([]);

  const scrollToRange = useCallback((range: Range) => {
    const host = scrollRef.current;
    if (!host) return;
    const rect = range.getBoundingClientRect();
    const hostRect = host.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) return;
    if (rect.top < hostRect.top + 36 || rect.bottom > hostRect.bottom - 36) {
      host.scrollTop += rect.top - hostRect.top - Math.max(60, hostRect.height / 2);
    }
  }, []);

  useEffect(() => {
    const onOpen = () => {
      setFindOpen(true);
      window.requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    };
    window.addEventListener("balsa:md-find-open", onOpen);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      e.stopPropagation();
      onOpen();
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("balsa:md-find-open", onOpen);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  useEffect(() => {
    const root = articleRef.current;
    if (!root || !findOpen || !query) {
      setMatches([]);
      return;
    }
    const found = collectMatches(root, query, caseSensitive);
    setMatches(found);
    setActiveIndex(0);
  }, [html, findOpen, query, caseSensitive]);

  useEffect(() => {
    const active = matches.length > 0 ? matches[Math.min(activeIndex, matches.length - 1)] : null;
    applyFindHighlights(matches, active);
    if (active) scrollToRange(active);
  }, [matches, activeIndex, scrollToRange]);

  useEffect(() => {
    return () => applyFindHighlights([], null);
  }, []);

  useEffect(() => {
    if (findOpen) return;
    setQuery("");
    setMatches([]);
  }, [findOpen]);

  const step = (delta: number) => {
    if (matches.length === 0) return;
    setActiveIndex((i) => (i + delta + matches.length) % matches.length);
  };

  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    const cleanups: (() => void)[] = [];
    for (const img of Array.from(root.querySelectorAll("img"))) {
      const src = img.getAttribute("src") ?? "";
      if (!src) continue;
      const replace = () => {
        const placeholder = document.createElement("span");
        placeholder.className = "md-img-missing";
        const label = img.getAttribute("alt") || src;
        placeholder.textContent = `[图片无法预览：${label}]`;
        placeholder.title = "Balsa 暂不支持直接加载本地图片，可在 WebStorm 或外部浏览器中查看";
        img.replaceWith(placeholder);
      };
      if (img.complete && img.naturalWidth === 0) {
        replace();
        continue;
      }
      img.addEventListener("error", replace, { once: true });
      cleanups.push(() => img.removeEventListener("error", replace));
    }
    return () => cleanups.forEach((fn) => fn());
  }, [html]);

  const onClick = (e: MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    const anchor = target?.closest("a");
    if (!anchor) return;
    const href = anchor.getAttribute("href");
    if (href == null) return;
    e.preventDefault();
    if (href.startsWith("#")) {
      if (articleRef.current) scrollToAnchor(articleRef.current, href.slice(1));
      return;
    }
    if (/^(https?:|mailto:|tel:|\/\/)/i.test(href)) {
      void navigator.clipboard?.writeText(href).catch(() => undefined);
      getState().toast(`暂不直接打开外部链接，已复制地址：${href}`, "info");
      return;
    }
    const [rawFile] = href.split(/[?#]/);
    let file = rawFile;
    try {
      file = decodeURIComponent(rawFile);
    } catch {
      // keep raw path
    }
    const resolved = resolveRelativePath(path, file);
    if (!resolved) {
      getState().toast(`无法解析链接：${href}`, "error");
      return;
    }
    void openFile(resolved);
  };

  return (
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-auto bg-editor">
      {findOpen && (
        <div
          className="popover fade-in sticky top-0 z-20 float-right mr-4 mt-3 flex items-center gap-1.5 px-2 py-1.5"
          style={{ marginLeft: "auto" }}
          role="search"
          aria-label="Markdown 查找"
        >
          <input
            ref={inputRef}
            className="field h-6 w-44 px-2 font-mono text-[12px]"
            placeholder="在预览中查找…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                step(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setFindOpen(false);
              }
            }}
            spellCheck={false}
          />
          <span className="min-w-[52px] text-center font-mono text-[11px] text-muted" title="匹配位置">
            {query ? (matches.length === 0 ? "0/0" : `${Math.min(activeIndex + 1, matches.length)}/${matches.length}`) : "0/0"}
          </span>
          <label
            className="flex cursor-pointer items-center gap-1 whitespace-nowrap text-[11px] text-secondary"
            title="区分大小写"
          >
            <input
              type="checkbox"
              className="m-0 accent-[var(--accent)]"
              checked={caseSensitive}
              onChange={(e) => setCaseSensitive(e.target.checked)}
            />
            Aa
          </label>
          <button
            className="icon-btn h-6 w-6"
            title="上一个匹配 (Shift+Enter)"
            disabled={matches.length === 0}
            onClick={() => step(-1)}
          >
            <ChevronUp size={13} />
          </button>
          <button
            className="icon-btn h-6 w-6"
            title="下一个匹配 (Enter)"
            disabled={matches.length === 0}
            onClick={() => step(1)}
          >
            <ChevronDown size={13} />
          </button>
          <button className="icon-btn h-6 w-6" title="关闭查找 (Esc)" onClick={() => setFindOpen(false)}>
            <X size={13} />
          </button>
        </div>
      )}
      <article
        ref={articleRef}
        className="md-preview selectable"
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
