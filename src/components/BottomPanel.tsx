import { ChevronDown } from "lucide-react";
import { useApp, type BottomTab } from "../lib/store";
import { OutputPanel } from "./OutputPanel";
import { ProblemsPanel } from "./ProblemsPanel";
import { TerminalPanel } from "./TerminalPanel";

export function BottomPanel() {
  const visible = useApp((s) => s.bottomVisible);
  const tab = useApp((s) => s.bottomTab);
  const height = useApp((s) => s.bottomHeight);
  const patch = useApp((s) => s.patch);
  const terminals = useApp((s) => s.terminals);
  const tsResult = useApp((s) => s.tsResult);
  const tsChecking = useApp((s) => s.tsChecking);
  const gitOutput = useApp((s) => s.gitOutput);

  const problemCount = tsResult?.diagnostics.length ?? 0;
  const hasOutput = gitOutput.output.length > 0;

  const tabs: { id: BottomTab; label: string; badge?: string; badgeCls?: string; spin?: boolean }[] = [
    { id: "terminal", label: "终端", badge: terminals.length > 0 ? String(terminals.length) : undefined },
    {
      id: "problems",
      label: "问题",
      badge: tsChecking ? "…" : problemCount > 0 ? String(problemCount) : undefined,
      badgeCls: problemCount > 0 ? "badge-danger" : "badge-muted",
      spin: tsChecking,
    },
    { id: "output", label: "输出", badge: hasOutput ? "•" : undefined, badgeCls: gitOutput.ok ? "badge-muted" : "badge-danger" },
  ];

  return (
    <section
      className="flex shrink-0 flex-col overflow-hidden border-t border-border bg-panel"
      style={{ height, display: visible ? "flex" : "none" }}
    >
      <div className="flex h-8 shrink-0 items-center gap-0.5 border-b border-border bg-panel px-1.5 select-none">
        {tabs.map((t) => (
          <button
            key={t.id}
            className={`flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium uppercase tracking-wide ${
              tab === t.id ? "bg-active text-primary" : "text-muted hover:bg-hover hover:text-secondary"
            }`}
            onClick={() => patch({ bottomTab: t.id })}
          >
            {t.spin && <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />}
            {t.label}
            {t.badge && (
              <span className={`badge ${t.badgeCls ?? "badge-muted"} h-[15px] px-1 text-[9.5px]`}>{t.badge}</span>
            )}
          </button>
        ))}
        <button
          className="icon-btn ml-auto h-6 w-6"
          title="收起底部面板（终端会话保持运行）"
          onClick={() => patch({ bottomVisible: false })}
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <div
          className="absolute inset-0 flex-col"
          style={{ display: tab === "terminal" ? "flex" : "none" }}
        >
          <TerminalPanel />
        </div>
        <div
          className="absolute inset-0 flex-col"
          style={{ display: tab === "problems" ? "flex" : "none" }}
        >
          <ProblemsPanel />
        </div>
        <div
          className="absolute inset-0 flex-col"
          style={{ display: tab === "output" ? "flex" : "none" }}
        >
          <OutputPanel />
        </div>
      </div>
    </section>
  );
}
