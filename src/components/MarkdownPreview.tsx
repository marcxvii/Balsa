import DOMPurify from "dompurify";
import { marked, Renderer, type Token, type Tokens } from "marked";
import { useEffect, useMemo, useRef, type MouseEvent } from "react";
import { dirname, openFile } from "../lib/fileActions";
import { getState } from "../lib/store";

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx|mdown|mkd)$/i.test(path);
}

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

export function MarkdownPreview({ path, content }: { path: string; content: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const html = useMemo(() => renderMarkdown(content), [content]);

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
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto bg-editor">
      <article
        ref={articleRef}
        className="md-preview selectable"
        onClick={onClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}
