import { useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Loader2,
  RefreshCw,
  TriangleAlert,
  XCircle,
} from "lucide-react";
import { openFile } from "../lib/fileActions";
import { getState, useApp } from "../lib/store";
import { terminalManager } from "../lib/terminals";
import { cancelTsc, runTscCheck } from "../lib/tscActions";
import type { Diagnostic } from "../types";

function statusSummary(status: string, errors: number, warnings: number): { text: string; cls: string } {
  switch (status) {
    case "ok":
      return { text: warnings > 0 ? `TypeScript 检查完成：无错误（${warnings} 个警告）` : "TypeScript 检查通过，无类型错误", cls: "text-ok" };
    case "errors":
      return { text: `TypeScript 检查发现 ${errors} 个错误${warnings > 0 ? `（${warnings} 个警告）` : ""}`, cls: "text-danger" };
    case "failed":
      return { text: "tsc 执行失败，请查看原始输出", cls: "text-danger" };
    case "missing":
      return { text: "未找到可用的 tsc", cls: "text-warn" };
    case "cancelled":
      return { text: "检查已取消", cls: "text-muted" };
    default:
      return { text: `tsc 状态：${status}`, cls: "text-secondary" };
  }
}

export function ProblemsPanel() {
  const tsResult = useApp((s) => s.tsResult);
  const tsChecking = useApp((s) => s.tsChecking);
  const tsError = useApp((s) => s.tsError);
  const projectRoot = useApp((s) => s.projectRoot);
  const [filter, setFilter] = useState("");
  const [showErrors, setShowErrors] = useState(true);
  const [showWarnings, setShowWarnings] = useState(true);
  const [showRaw, setShowRaw] = useState(false);

  const diagnostics = tsResult?.diagnostics ?? [];
  const errors = diagnostics.filter((d) => d.severity === "error").length;
  const warnings = diagnostics.length - errors;

  const groups = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const map = new Map<string, Diagnostic[]>();
    for (const d of diagnostics) {
      const isError = d.severity === "error";
      if (isError ? !showErrors : !showWarnings) continue;
      if (
        needle &&
        !d.file.toLowerCase().includes(needle) &&
        !d.message.toLowerCase().includes(needle) &&
        !d.code.toLowerCase().includes(needle)
      ) {
        continue;
      }
      const list = map.get(d.file) ?? [];
      list.push(d);
      map.set(d.file, list);
    }
    return Array.from(map.entries()).map(([file, list]) => ({ file, list }));
  }, [diagnostics, filter, showErrors, showWarnings]);

  const umi = tsResult?.umi;
  const showUmiBanner = !!umi?.is_umi && !umi.has_src_umi && !!umi.setup_command;

  const summary = tsResult ? statusSummary(tsResult.status, errors, warnings) : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-panel px-2.5 py-1.5 text-[11.5px] select-none">
        <button
          className="btn btn-xs"
          onClick={() => void runTscCheck()}
          disabled={tsChecking}
          title="立即执行 TypeScript 检查（根 tsconfig 含 references 时使用 tsc -b --noEmit）"
        >
          {tsChecking ? <Loader2 size={11} className="spin" /> : <RefreshCw size={11} />}
          {tsChecking ? "检查中…" : "重新检查"}
        </button>
        {tsChecking && (
          <button className="btn btn-xs btn-ghost" onClick={cancelTsc} title="取消当前检查">
            <XCircle size={11} />
            取消
          </button>
        )}
        {summary && (
          <span className={`flex items-center gap-1.5 ${summary.cls} ${tsChecking ? "opacity-70" : ""}`}>
            {tsResult?.status === "ok" ? (
              <CircleCheck size={13} />
            ) : tsResult?.status === "missing" ? (
              <TriangleAlert size={13} />
            ) : (
              <CircleAlert size={13} />
            )}
            {summary.text}
            {tsChecking && (
              <span className="badge badge-muted h-[16px] px-1.5 text-[10px]">待更新</span>
            )}
          </span>
        )}
        {tsChecking && (
          <span className="text-secondary">
            {tsResult ? "正在重新检查，以下保留上一次诊断（待更新）…" : "正在运行 TypeScript 检查…"}
          </span>
        )}
        {tsResult && !tsChecking && (
          <span className="ml-auto flex items-center gap-2 text-[10.5px] text-muted">
            <span className="badge badge-muted h-[16px] px-1.5 text-[10px]">
              {tsResult.tsc_kind === "local"
                ? "本地 tsc"
                : tsResult.tsc_kind === "global"
                  ? "全局 tsc"
                  : tsResult.tsc_kind}
            </span>
            <span>{tsResult.duration_ms} ms</span>
          </span>
        )}
      </div>

      {(tsChecking || tsResult || tsError) && (
        <div className="shrink-0 space-y-1.5 border-b border-border px-2.5 py-1.5">
          {showUmiBanner && umi && (
            <div className="flex items-center gap-2 rounded-lg border border-warn/40 bg-warn-bg px-2.5 py-1.5 text-[11.5px] text-warn">
              <TriangleAlert size={14} className="shrink-0" />
              <span className="min-w-0 flex-1">
                检测到 Umi 项目（{umi.framework ?? "umi"}），但缺少 src/.umi 类型文件，类型检查结果可能不完整。
              </span>
              <button
                className="btn btn-xs shrink-0"
                onClick={() => {
                  const s = getState();
                  if (s.projectRoot && umi.setup_command) {
                    void terminalManager.runCommand("umi setup", s.projectRoot, umi.setup_command);
                  }
                }}
                title={umi.setup_command ?? ""}
              >
                在终端运行 setup
              </button>
            </div>
          )}
          {tsResult?.status === "missing" && (
            <div className="rounded-lg border border-warn/40 bg-warn-bg px-2.5 py-1.5 text-[11.5px] leading-relaxed text-warn selectable">
              未在项目 <span className="font-mono">node_modules/.bin</span> 或全局 PATH 中找到 <span className="font-mono">tsc</span>。
              请先在项目目录安装依赖（npm / pnpm / yarn / bun install），或全局安装 typescript。
            </div>
          )}
          {tsResult?.status === "failed" && tsResult.raw_output && (
            <div className="text-[11.5px] leading-relaxed text-danger selectable">
              tsc 退出码 {tsResult.exit_code ?? "未知"}，完整原始输出请展开下方「原始输出」查看。
            </div>
          )}
          {tsError && (
            <div className="whitespace-pre-wrap rounded-lg border border-danger/40 bg-danger-bg px-2.5 py-1.5 text-[11.5px] text-danger selectable">
              {tsError}
            </div>
          )}
          {tsResult?.raw_output && (
            <div>
              <button
                className="flex items-center gap-1 text-[11px] text-muted hover:text-primary"
                onClick={() => setShowRaw((v) => !v)}
              >
                {showRaw ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                原始输出（tsc --noEmit，含 references 时使用 -b）
              </button>
              {showRaw && (
                <pre className="mt-1 max-h-[180px] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-editor p-2 font-mono text-[11px] leading-relaxed text-secondary selectable">
                  {tsResult.raw_output}
                </pre>
              )}
            </div>
          )}
          {tsResult && tsResult.tsc_path && (
            <div className="truncate font-mono text-[10.5px] text-muted" title={tsResult.tsc_path}>
              tsc: {tsResult.tsc_path}
            </div>
          )}
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {diagnostics.length > 0 && (
          <div className="flex w-[200px] shrink-0 flex-col border-r border-border bg-panel p-2 select-none">
            <input
              className="field h-6 text-[11.5px]"
              placeholder="过滤问题…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              spellCheck={false}
            />
            <div className="mt-2 space-y-1 text-[11px] text-muted">
              <button
                className={`flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-hover ${
                  showErrors ? "text-primary" : "opacity-45"
                }`}
                onClick={() => setShowErrors((v) => !v)}
                title={showErrors ? "点击隐藏错误" : "点击显示错误"}
              >
                <span className={`h-2 w-2 rounded-full ${showErrors ? "bg-danger" : "bg-border-strong"}`} />
                错误 {errors}
                <span className="ml-auto text-[10px]">{showErrors ? "显示" : "隐藏"}</span>
              </button>
              <button
                className={`flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left hover:bg-hover ${
                  showWarnings ? "text-primary" : "opacity-45"
                }`}
                onClick={() => setShowWarnings((v) => !v)}
                title={showWarnings ? "点击隐藏警告" : "点击显示警告"}
              >
                <span className={`h-2 w-2 rounded-full ${showWarnings ? "bg-warn" : "bg-border-strong"}`} />
                警告 {warnings}
                <span className="ml-auto text-[10px]">{showWarnings ? "显示" : "隐藏"}</span>
              </button>
              <div className="pt-1 text-[10.5px]">显示 {groups.reduce((n, g) => n + g.list.length, 0)} 条</div>
            </div>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto selectable">
          {!tsChecking && !tsResult && !tsError ? (
            <div className="px-3 py-3 text-[12px] text-muted">
              尚未运行 TypeScript 检查。点击上方「重新检查」立即执行。
            </div>
          ) : tsChecking && diagnostics.length === 0 && !tsResult ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
              <Loader2 size={13} className="spin" />
              正在检查 TypeScript 类型…
            </div>
          ) : diagnostics.length === 0 && tsResult?.status === "ok" ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-ok">
              <CircleCheck size={14} />
              没有发现 TypeScript 类型错误
              {tsChecking && <span className="text-muted">（上一次结果，待更新）</span>}
            </div>
          ) : tsChecking && diagnostics.length === 0 && tsResult ? (
            <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
              <Loader2 size={13} className="spin" />
              正在检查 TypeScript 类型（上一次结果待更新）…
            </div>
          ) : diagnostics.length === 0 ? (
            <div className="px-3 py-3 text-[12px] text-muted">
              {projectRoot ? "没有可显示的问题" : "请先打开项目"}
            </div>
          ) : groups.length === 0 ? (
            <div className="px-3 py-3 text-[12px] text-muted">
              {diagnostics.length > 0 ? "没有符合当前筛选条件的问题" : "没有可显示的问题"}
            </div>
          ) : (
            groups.map(({ file, list }) => (
              <div key={file} className="border-b border-border last:border-b-0">
                <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-panel px-3 py-1 text-[11.5px] font-medium text-primary">
                  <span className="truncate font-mono" title={file}>
                    {file}
                  </span>
                  <span className="ml-auto shrink-0 text-[10.5px] text-muted">{list.length}</span>
                </div>
                {list.map((d, i) => (
                  <button
                    key={`${d.line}:${d.column}:${d.code}:${i}`}
                    className="flex w-full items-start gap-2 px-3 py-1.5 text-left hover:bg-hover"
                    onClick={() => void openFile(d.file, { line: d.line, column: d.column })}
                    title={`${d.file}:${d.line}:${d.column} — ${d.message}`}
                  >
                    {d.severity === "error" ? (
                      <CircleAlert size={13} className="mt-0.5 shrink-0 text-danger" />
                    ) : (
                      <TriangleAlert size={13} className="mt-0.5 shrink-0 text-warn" />
                    )}
                    <span className="min-w-0 flex-1 font-mono text-[11.5px] leading-snug text-primary">
                      {d.message}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-muted">{d.code}</span>
                    <span className="shrink-0 font-mono text-[10.5px] text-muted">
                      {d.line}:{d.column}
                    </span>
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
