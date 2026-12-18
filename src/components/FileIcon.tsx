import {
  Braces,
  File,
  FileCode2,
  FileCog,
  FileTerminal,
  FileText,
  Package,
  Palette,
} from "lucide-react";

export function FileIcon({ name, size = 14, isDir = false, open = false }: { name: string; size?: number; isDir?: boolean; open?: boolean }) {
  if (isDir) {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" className="shrink-0" aria-hidden="true">
        <path
          d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"
          fill={open ? "var(--accent)" : "var(--warn)"}
          fillOpacity={open ? 0.35 : 0.28}
          stroke={open ? "var(--accent)" : "var(--warn)"}
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  const lower = name.toLowerCase();
  const ext = lower.includes(".") ? lower.slice(lower.lastIndexOf(".") + 1) : "";
  const style = (color: string) => ({ color, flexShrink: 0 }) as const;
  if (lower === "package.json") return <Package size={size} style={style("var(--ok)")} />;
  if (/^(tsconfig|jsconfig).*\.json$/.test(lower) || /^\.umirc/.test(lower) || /^(vite|umi|next|webpack)\.config\./.test(lower) || lower === "config.ts" || lower === "config.js") {
    return <FileCog size={size} style={style("var(--syn-type)")} />;
  }
  if (["ts", "tsx", "mts", "cts"].includes(ext)) return <FileCode2 size={size} style={style("var(--syn-function)")} />;
  if (["js", "jsx", "mjs", "cjs"].includes(ext)) return <FileCode2 size={size} style={style("var(--syn-meta)")} />;
  if (ext === "json") return <Braces size={size} style={style("var(--warn)")} />;
  if (["css", "scss", "sass", "less"].includes(ext)) return <Palette size={size} style={style("var(--syn-tag)")} />;
  if (["html", "htm", "vue", "svg", "xml"].includes(ext)) return <FileCode2 size={size} style={style("var(--syn-tag)")} />;
  if (["md", "mdx", "markdown", "txt", "rst"].includes(ext)) return <FileText size={size} style={style("var(--info)")} />;
  if (["sh", "bash", "zsh", "bat", "cmd", "ps1"].includes(ext)) return <FileTerminal size={size} style={style("var(--ok)")} />;
  if (["yaml", "yml", "toml", "lock", "env"].includes(ext) || lower.endsWith("rc")) {
    return <FileCog size={size} style={style("var(--text-muted)")} />;
  }
  return <File size={size} style={style("var(--text-muted)")} />;
}
