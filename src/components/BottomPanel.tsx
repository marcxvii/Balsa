import { lazy, Suspense, useEffect, useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { closeLogTab } from "../lib/gitActions";
import { useApp, type BottomTab } from "../lib/store";
import { OutputPanel } from "./OutputPanel";
import { ProblemsPanel } from "./ProblemsPanel";
import { TerminalPanel } from "./TerminalPanel";

const LogView = lazy(() => import("./LogView").then((m) => ({ default: m.LogView })));

interface TabDef {
  id: BottomTab;
  label: string;
  badge?: string;
  badgeCls?: string;
  closable?: boolean;
}

function PanelFallback({ label }: { label: string }) {
  return <div className="flex flex-1 items-center justify-center text-[12px] text-muted">正在加载{label}…</div>;
}

export function BottomPanel() {
  const visible = useApp((s) => s.bottomVisible);
  const tab = useApp((s) => s.bottomTab);
  const height = useApp((s) => s.bottomHeight);
  const patch = useApp((s) => s.patch);
  const terminals = useApp((s) => s.terminals);
  const tsResult = useApp((s) => s.tsResult);
  const tsChecking = useApp((s) => s.tsChecking);
  const gitOutput = useApp((s) => s.gitOutput);
  const logTabOpen = useApp((s) => s.logTabOpen);
  const gitStatus = useApp((s) => s.gitStatus);
  const [visitedTabs, setVisitedTabs] = useState<Set<BottomTab>>(() => new Set([tab]));

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
  }, [tab]);

  const isMounted = (id: BottomTab) => id === tab || visitedTabs.has(id);

  const problemCount = tsResult?.diagnostics.length ?? 0;
  const hasOutput = gitOutput.output.length > 0;
  const logBranch = gitStatus?.branch || "HEAD";

  const tabs: TabDef[] = [
    {
      id: "output",
      label: "Git",
      badge: hasOutput ? "•" : undefined,
      badgeCls: gitOutput.ok ? "badge-muted" : "badge-danger",
    },
    ...(logTabOpen
      ? [{ id: "log" as BottomTab, label: `日志: ${logBranch}`, closable: true }]
      : []),
    { id: "terminal", label: "终端", badge: terminals.length > 0 ? String(terminals.length) : undefined },
    {
      id: "problems",
      label: "问题",
      badge: tsChecking ? "…" : problemCount > 0 ? String(problemCount) : undefined,
      badgeCls: problemCount > 0 ? "badge-danger" : "badge-muted",
    },
  ];

  return (
    <section
      className="flex shrink-0 flex-col overflow-hidden border-t border-border bg-panel"
      style={{ height, display: visible ? "flex" : "none" }}
    >
      <div className="flex h-[30px] shrink-0 items-center gap-0.5 border-b border-border bg-panel px-1.5 select-none">
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <div
              key={t.id}
              className={`group flex h-[24px] items-center gap-1.5 rounded-[4px] px-2 text-[12px] ${
                active
                  ? "bg-active font-medium text-primary"
                  : "text-muted hover:bg-hover hover:text-secondary"
              }`}
            >
              <button className="flex h-full items-center gap-1.5" onClick={() => patch({ bottomTab: t.id })}>
                {t.id === "problems" && tsChecking && (
                  <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
                )}
                <span className="max-w-[240px] truncate">{t.label}</span>
                {t.id === "problems" && tsChecking && tsResult && (
                  <span className="text-[10px] text-accent">待更新</span>
                )}
                {t.badge && (
                  <span className={`badge ${t.badgeCls ?? "badge-muted"} h-[15px] px-1 text-[9.5px]`}>
                    {t.badge}
                  </span>
                )}
              </button>
              {t.closable && (
                <button
                  className="flex h-4 w-4 items-center justify-center rounded text-muted hover:bg-border-strong hover:text-primary"
                  title="关闭日志"
                  onClick={() => closeLogTab()}
                >
                  <X size={11} />
                </button>
              )}
            </div>
          );
        })}
        <button
          className="icon-btn ml-auto h-6 w-6"
          title="收起底部工具窗口（终端会话保持运行）"
          onClick={() => patch({ bottomVisible: false })}
        >
          <ChevronDown size={15} />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {isMounted("terminal") && (
          <div
            className="absolute inset-0 flex-col"
            style={{ display: tab === "terminal" ? "flex" : "none" }}
          >
            <TerminalPanel />
          </div>
        )}
        {isMounted("problems") && (
          <div
            className="absolute inset-0 flex-col"
            style={{ display: tab === "problems" ? "flex" : "none" }}
          >
            <ProblemsPanel />
          </div>
        )}
        {isMounted("output") && (
          <div
            className="absolute inset-0 flex-col"
            style={{ display: tab === "output" ? "flex" : "none" }}
          >
            <OutputPanel />
          </div>
        )}
        {logTabOpen && isMounted("log") && (
          <div
            className="absolute inset-0 flex-col"
            style={{ display: tab === "log" ? "flex" : "none" }}
          >
            <Suspense fallback={<PanelFallback label="日志视图" />}>
              <LogView />
            </Suspense>
          </div>
        )}
      </div>
    </section>
  );
}
