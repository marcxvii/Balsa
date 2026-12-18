import { useEffect, useRef } from "react";
import { FileDiff } from "lucide-react";
import { createMergeView } from "../lib/cm";
import type { EditorTab } from "../lib/store";

export function DiffView({ tab }: { tab: EditorTab }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const diff = tab.diff;

  useEffect(() => {
    const host = hostRef.current;
    if (!diff || !host) return;
    host.innerHTML = "";
    let view: ReturnType<typeof createMergeView> | null = null;
    try {
      view = createMergeView(host, diff);
    } catch (e) {
      host.textContent = `渲染 Diff 失败: ${String(e)}`;
    }
    return () => {
      try {
        view?.destroy();
      } catch {
        // ignore
      }
      host.innerHTML = "";
    };
  }, [diff]);

  if (!diff) {
    return (
      <div className="flex h-full items-center justify-center text-[12.5px] text-muted">
        没有可显示的 Diff 内容
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-editor">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-panel px-3 text-[11.5px] select-none">
        <FileDiff size={13} className="shrink-0 text-accent" />
        <span className="min-w-0 truncate font-medium text-primary" title={diff.path}>
          {diff.path}
        </span>
        {diff.old_path && diff.old_path !== diff.path && (
          <span className="min-w-0 truncate text-muted" title={`原路径: ${diff.old_path}`}>
            ← {diff.old_path}
          </span>
        )}
        <span className="ml-auto shrink-0 text-[11px] text-muted">只读并排对比</span>
      </div>
      {diff.binary ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-muted">
          二进制文件，无法显示文本差异
        </div>
      ) : (
        <>
          <div className="grid h-7 shrink-0 grid-cols-2 border-b border-border bg-panel text-[11px] text-secondary select-none">
            <div className="flex min-w-0 items-center gap-1.5 truncate border-r border-border px-3" title={diff.old_label}>
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-danger" />
              <span className="truncate">{diff.old_label}</span>
            </div>
            <div className="flex min-w-0 items-center gap-1.5 truncate px-3" title={diff.new_label}>
              <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-ok" />
              <span className="truncate">{diff.new_label}</span>
            </div>
          </div>
          <div className="relative min-h-0 flex-1">
            <div ref={hostRef} className="diff-host absolute inset-0" />
          </div>
        </>
      )}
    </div>
  );
}
