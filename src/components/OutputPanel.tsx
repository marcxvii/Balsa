import { Copy } from "lucide-react";
import { useApp } from "../lib/store";

export function OutputPanel() {
  const output = useApp((s) => s.gitOutput);
  const toast = useApp((s) => s.toast);
  const hasOutput = output.output.length > 0 || output.title.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-border bg-panel px-2.5 text-[11.5px] select-none">
        <span className="font-medium text-primary">{output.title || "Git 输出"}</span>
        {hasOutput && (
          <span className={output.ok ? "badge badge-ok" : "badge badge-danger"}>{output.ok ? "成功" : "失败"}</span>
        )}
        {output.time && <span className="text-[10.5px] text-muted">{output.time}</span>}
        {hasOutput && (
          <button
            className="icon-btn ml-auto h-6 w-6"
            title="复制输出"
            onClick={() => {
              const text = output.output;
              if (!text) return;
              navigator.clipboard
                .writeText(text)
                .then(() => toast("已复制原始输出", "success"))
                .catch((e) => toast(`复制失败: ${e}`, "error"));
            }}
          >
            <Copy size={12} />
          </button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {hasOutput ? (
          <pre className="selectable whitespace-pre-wrap break-words p-3 font-mono text-[12px] leading-relaxed text-secondary">
            {output.output || "（无输出）"}
          </pre>
        ) : (
          <div className="px-3 py-3 text-[12px] text-muted">
            这里会显示 Fetch、Pull、Commit、Push 及冲突处理的完整原始 Git 输出。
          </div>
        )}
      </div>
    </div>
  );
}
