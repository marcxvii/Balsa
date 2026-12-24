import { useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Folder,
  Loader2,
  X,
} from "lucide-react";
import { basename } from "../lib/fileActions";
import { closePushDialog, confirmPushDialog, patchPushDialog } from "../lib/gitActions";
import { useApp } from "../lib/store";
import type { CommitFile } from "../types";
import { FileIcon } from "./FileIcon";

interface PushDir {
  name: string;
  dirs: Map<string, PushDir>;
  files: CommitFile[];
}

function buildPushTree(files: CommitFile[]): PushDir {
  const root: PushDir = { name: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/");
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      let child = node.dirs.get(part);
      if (!child) {
        child = { name: part, dirs: new Map(), files: [] };
        node.dirs.set(part, child);
      }
      node = child;
    }
    node.files.push(f);
  }
  const sort = (n: PushDir) => {
    n.files.sort((a, b) => a.path.localeCompare(b.path));
    for (const child of n.dirs.values()) sort(child);
  };
  sort(root);
  return root;
}

function countFiles(n: PushDir): number {
  let total = n.files.length;
  for (const d of n.dirs.values()) total += countFiles(d);
  return total;
}

function compressedName(n: PushDir): { name: string; node: PushDir } {
  let name = n.name;
  let node = n;
  while (node.files.length === 0 && node.dirs.size === 1) {
    const only = node.dirs.values().next().value as PushDir;
    name = `${name}\\${only.name}`;
    node = only;
  }
  return { name, node };
}

function PushTreeRow({
  node,
  depth,
  collapsed,
  toggle,
}: {
  node: PushDir;
  depth: number;
  collapsed: Record<string, boolean>;
  toggle: (key: string) => void;
}) {
  const isRoot = depth === 0;
  if (isRoot) {
    return (
      <>
        {Array.from(node.dirs.values()).map((d) => (
          <PushTreeRow key={d.name} node={d} depth={1} collapsed={collapsed} toggle={toggle} />
        ))}
        {node.files.map((f) => (
          <div
            key={f.path}
            className="flex h-[26px] items-center gap-1.5 rounded px-1.5 hover:bg-hover"
            style={{ paddingLeft: 10 }}
            title={f.path}
          >
            <FileIcon name={basename(f.path)} size={14} />
            <span className="truncate text-[12.5px] text-primary">{basename(f.path)}</span>
          </div>
        ))}
      </>
    );
  }
  if (node.files.length === 1 && node.dirs.size === 0) {
    const f = node.files[0];
    return (
      <div
        className="flex h-[26px] items-center gap-1.5 rounded px-1.5 hover:bg-hover"
        style={{ paddingLeft: 10 + (depth - 1) * 16 }}
        title={f.path}
      >
        <FileIcon name={basename(f.path)} size={14} />
        <span className="truncate text-[12.5px] text-primary">{basename(f.path)}</span>
      </div>
    );
  }
  const { name, node: target } = compressedName(node);
  const key = target === node ? `${node.name}@${depth}` : `${node.name}>${name}`;
  const isCollapsed = !!collapsed[key];
  const total = countFiles(target);
  return (
    <>
      <button
        className="flex h-[26px] w-full items-center gap-1.5 rounded px-1.5 text-left hover:bg-hover"
        style={{ paddingLeft: 6 + (depth - 1) * 16 }}
        onClick={() => toggle(key)}
      >
        {isCollapsed ? (
          <ChevronRight size={12} className="shrink-0 text-muted" />
        ) : (
          <ChevronDown size={12} className="shrink-0 text-muted" />
        )}
        <Folder size={14} className="shrink-0 text-warn" />
        <span className="truncate text-[12.5px] text-primary">{name}</span>
        <span className="ml-2 shrink-0 text-[11.5px] text-muted">{total} 个文件</span>
      </button>
      {!isCollapsed && (
        <>
          {Array.from(target.dirs.values()).map((d) => (
            <PushTreeRow key={d.name} node={d} depth={depth + 1} collapsed={collapsed} toggle={toggle} />
          ))}
          {target.files.map((f) => (
            <div
              key={f.path}
              className="flex h-[26px] items-center gap-1.5 rounded px-1.5 hover:bg-hover"
              style={{ paddingLeft: 10 + depth * 16 }}
              title={f.path}
            >
              <FileIcon name={basename(f.path)} size={14} />
              <span className="truncate text-[12.5px] text-primary">{basename(f.path)}</span>
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function PushDialog() {
  const dialog = useApp((s) => s.pushDialog);
  const projectName = useApp((s) => s.projectName);
  const gitBusy = useApp((s) => s.gitBusy);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (dialog.open) setCollapsed({});
  }, [dialog.open]);

  useEffect(() => {
    if (!dialog.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !gitBusy) {
        e.preventDefault();
        e.stopPropagation();
        closePushDialog();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dialog.open, gitBusy]);

  const tree = useMemo(() => buildPushTree(dialog.files), [dialog.files]);
  if (!dialog.open) return null;

  const busy = !!gitBusy;
  const canPush = !busy && !dialog.loading && !dialog.error && dialog.commits.length > 0;

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-black/45 p-4">
      <div
        className="fade-in flex max-h-[86vh] w-full max-w-[760px] flex-col overflow-hidden rounded-lg border border-border bg-elev"
        style={{ boxShadow: "var(--shadow)" }}
        role="dialog"
        aria-modal="true"
        aria-label="推送提交"
      >
        <div className="flex h-[42px] shrink-0 items-center gap-2 border-b border-border px-4">
          <h2 className="min-w-0 flex-1 truncate text-[13px] font-semibold text-primary">
            将提交推送到 {projectName || "远程仓库"}
          </h2>
          <button
            className="icon-btn -mr-1 h-7 w-7"
            title="取消"
            disabled={busy}
            onClick={closePushDialog}
          >
            <X size={15} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div className="flex items-center gap-1.5 text-[12.5px] text-primary">
            <span className="font-medium">{dialog.branch || "—"}</span>
            <ArrowRight size={13} className="text-muted" />
            <span>{dialog.remote || "origin"}</span>
            <span className="text-muted">:</span>
            <span>{dialog.targetBranch || dialog.branch}</span>
          </div>

          {dialog.loading ? (
            <div className="flex items-center gap-2 py-8 text-[12.5px] text-muted">
              <Loader2 size={14} className="spin" />
              正在读取待推送的提交…
            </div>
          ) : dialog.error ? (
            <div className="mt-3 rounded-md border border-danger/50 bg-danger-bg px-3 py-2 font-mono text-[11.5px] leading-relaxed text-danger selectable">
              {dialog.error}
            </div>
          ) : (
            <>
              {dialog.notice && <div className="mt-3 text-[12.5px] text-secondary">{dialog.notice}</div>}
              {dialog.commits.length > 0 && (
                <div className="mt-2.5 space-y-0.5">
                  {dialog.commits.map((c, i) => (
                    <div key={`${c.hash}:${i}`} className="truncate text-[12.5px] text-primary" title={c.subject}>
                      {c.subject}
                    </div>
                  ))}
                </div>
              )}
              {dialog.commits.length > 0 && <div className="mt-2.5 min-h-[120px] rounded-md border border-border/70 bg-panel px-1 py-1.5">
                {dialog.files.length === 0 ? (
                  <div className="px-2 py-4 text-[12px] text-muted">没有可预览的文件变更</div>
                ) : (
                  <PushTreeRow
                    node={tree}
                    depth={0}
                    collapsed={collapsed}
                    toggle={(key) => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
                  />
                )}
              </div>}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-2">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-[11.5px] text-secondary">
            <input
              type="checkbox"
              className="h-[14px] w-[14px] shrink-0 accent-[var(--accent)]"
              checked={dialog.previewBeforePush}
              onChange={(e) => patchPushDialog({ previewBeforePush: e.target.checked })}
            />
            <span className="truncate">对于向不受保护分支的提交和推送，应在推送之前预览提交</span>
          </label>
        </div>

        <div className="flex shrink-0 items-center gap-2 border-t border-border px-4 py-2.5">
          <button className="icon-btn h-6 w-6 text-muted" title="推送帮助：将当前分支的本地提交推送到远程跟踪分支">
            <CircleHelp size={14} />
          </button>
          <span className="text-[12px] text-secondary">推送标记(T):</span>
          <div className="relative">
            <select
              className="h-6 cursor-pointer appearance-none rounded border border-border bg-input pl-2 pr-6 text-[11.5px] text-primary outline-none"
              defaultValue="all"
              title="推送的标签范围"
            >
              <option value="all">所有</option>
              <option value="none">无</option>
            </select>
            <ChevronDown size={12} className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-muted" />
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button className="btn btn-sm" disabled={busy} onClick={closePushDialog}>
              取消
            </button>
            <button
              className="btn btn-primary btn-sm pl-3 pr-2"
              disabled={!canPush}
              onClick={() => void confirmPushDialog()}
              title="推送（P）"
            >
              {busy && <Loader2 size={12} className="spin" />}
              推送(P)
              <ChevronDown size={12} className="ml-0.5 opacity-80" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
