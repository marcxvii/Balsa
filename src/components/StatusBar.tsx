import {
  CircleAlert,
  CircleCheck,
  Loader2,
  Lock,
  Pencil,
  RefreshCw,
  Terminal,
  TriangleAlert,
} from "lucide-react";
import { useApp } from "../lib/store";
import { runTscCheck } from "../lib/tscActions";

export function StatusBar() {
  const projectRoot = useApp((s) => s.projectRoot);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const cursor = useApp((s) => s.cursor);
  const tsResult = useApp((s) => s.tsResult);
  const tsChecking = useApp((s) => s.tsChecking);
  const tsError = useApp((s) => s.tsError);
  const tsAuto = useApp((s) => s.tsAuto);
  const setTsAuto = useApp((s) => s.setTsAuto);
  const bottomVisible = useApp((s) => s.bottomVisible);
  const bottomTab = useApp((s) => s.bottomTab);
  const patch = useApp((s) => s.patch);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;
  const errors = tsResult?.diagnostics.filter((d) => d.severity === "error").length ?? 0;
  const warnings = (tsResult?.diagnostics.length ?? 0) - errors;

  const openProblems = () => {
    if (bottomVisible && bottomTab === "problems") patch({ bottomVisible: false });
    else patch({ bottomVisible: true, bottomTab: "problems" });
  };

  const tsTitle = tsResult
    ? `tsc: ${tsResult.tsc_path ?? tsResult.tsc_kind}\n耗时 ${tsResult.duration_ms} ms，退出码 ${tsResult.exit_code ?? "无"}\n点击重新检查`
    : "点击运行 TypeScript 检查";

  return (
    <footer className="chrome-surface flex h-[24px] shrink-0 items-center gap-3 border-t border-border bg-panel px-2.5 text-[11px] text-muted select-none">
      <span className="min-w-0 max-w-[38%] truncate font-mono" title={projectRoot ?? ""}>
        {projectRoot ?? ""}
      </span>

      <div className="ml-auto flex shrink-0 items-center gap-2.5">
        {activeTab?.kind === "file" && (
          <>
            <span className="flex items-center gap-1" title="编辑状态">
              {activeTab.editMode ? (
                <>
                  <Pencil size={10} className="text-warn" />
                  <span className="text-warn">编辑</span>
                </>
              ) : (
                <>
                  <Lock size={10} />
                  <span>只读</span>
                </>
              )}
            </span>
            <button
              className="rounded px-1 py-0.5 font-mono hover:bg-hover"
              title="跳转到行 (Ctrl+G)"
              onClick={() => window.dispatchEvent(new Event("balsa:goto-line"))}
            >
              行 {cursor.line}, 列 {cursor.column}
            </button>
          </>
        )}

        <button
          className={`flex items-center gap-1 rounded px-1 py-0.5 hover:bg-hover ${
            tsChecking ? "text-secondary" : tsError ? "text-danger" : tsResult?.status === "errors" ? "text-danger" : tsResult?.status === "ok" ? "text-ok" : tsResult?.status === "missing" ? "text-warn" : ""
          }`}
          title={tsTitle}
          onClick={() => void runTscCheck()}
          disabled={tsChecking}
        >
          {tsChecking ? (
            <>
              <Loader2 size={11} className="spin" />
              <span>
                {tsResult
                  ? `TS 检查中 · 待更新（上次 ${errors} 错误${warnings > 0 ? ` · ${warnings} 警告` : ""}）`
                  : "TypeScript 检查中…"}
              </span>
            </>
          ) : tsError ? (
            <>
              <CircleAlert size={11} />
              <span>TS 检查异常</span>
            </>
          ) : tsResult?.status === "ok" ? (
            <>
              <CircleCheck size={11} />
              <span>TS 无错误</span>
            </>
          ) : tsResult?.status === "errors" ? (
            <>
              <CircleAlert size={11} />
              <span>
                TS {errors} 错误{warnings > 0 ? ` · ${warnings} 警告` : ""}
              </span>
            </>
          ) : tsResult?.status === "missing" ? (
            <>
              <TriangleAlert size={11} />
              <span>未找到 tsc</span>
            </>
          ) : tsResult?.status === "failed" ? (
            <>
              <CircleAlert size={11} />
              <span>tsc 执行失败</span>
            </>
          ) : (
            <span>TS 未检查</span>
          )}
        </button>

        <button
          className="icon-btn h-5 w-5"
          title="立即重新检查 TypeScript"
          disabled={tsChecking}
          onClick={() => void runTscCheck()}
        >
          <RefreshCw size={11} />
        </button>

        <button
          className={`rounded px-1 py-0.5 hover:bg-hover ${tsAuto ? "text-accent" : ""}`}
          title="保存 TS/TSX/JS/JSX/配置/package.json 文件后自动重新检查"
          onClick={() => setTsAuto(!tsAuto)}
        >
          自动检查 {tsAuto ? "开" : "关"}
        </button>

        <button
          className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-hover"
          title="打开问题面板"
          onClick={openProblems}
        >
          <CircleAlert size={11} />
          <span>
            问题{" "}
            {tsChecking
              ? tsResult
                ? `${tsResult.diagnostics.length} 待更新`
                : "…"
              : (tsResult?.diagnostics.length ?? 0)}
          </span>
        </button>

        <button
          className="flex items-center gap-1 rounded px-1 py-0.5 hover:bg-hover"
          title="切换终端面板"
          onClick={() => {
            if (bottomVisible && bottomTab === "terminal") patch({ bottomVisible: false });
            else patch({ bottomVisible: true, bottomTab: "terminal" });
          }}
        >
          <Terminal size={11} />
          <span>终端</span>
        </button>
      </div>
    </footer>
  );
}
