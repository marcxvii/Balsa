import { useEffect } from "react";
import {
  CircleAlert,
  ExternalLink,
  Loader2,
  ShieldAlert,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  closeConflictDialog,
  conflictFetchAgain,
  executeTakeLocal,
  executeTakeRemote,
  openInWebStorm,
  patchConflict,
} from "../lib/gitActions";
import { useApp, type ConflictState } from "../lib/store";

const WARN_REMOTE =
  "将中止当前合并/变基状态（如有），把当前分支重置为远端版本，丢失所有未提交改动及未推送的本地提交。已提交过的内容仍可通过 git reflog 找回；未提交的改动需自行提前备份；reset --hard 不会清除未跟踪文件。";
const WARN_LOCAL =
  "将中止当前合并/变基状态（如有），用当前本地分支提交强制覆盖远端分支。强推只推送已提交内容，不会推送未提交文件；远端被覆盖的提交可通过 git reflog 找回，未提交的本地内容需自行备份。";

function reasonLabel(reason: ConflictState["reason"]): string {
  switch (reason) {
    case "pull":
      return "Pull 更新产生冲突";
    case "push":
      return "Push 被远端拒绝（非快进）";
    case "existing":
      return "仓库已处于冲突 / 中断状态";
    default:
      return "Git 状态冲突";
  }
}

export function ConflictDialog() {
  const conflict = useApp((s) => s.conflict);
  const projectRoot = useApp((s) => s.projectRoot);
  const open = conflict.open;
  const busy = conflict.busy;
  const step = conflict.step;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || conflict.busy) return;
      e.preventDefault();
      const cur = useApp.getState().conflict;
      if (cur.step === "choose") closeConflictDialog();
      else patchConflict({ step: "choose", resultOutput: null, resultOk: null });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, conflict.busy]);

  if (!open) return null;

  const files = conflict.files;

  const filesBox =
    files.length > 0 ? (
      <div className="mt-3">
        <div className="mb-1 text-[11.5px] font-medium text-secondary">受影响的冲突文件（{files.length}）</div>
        <div className="max-h-[130px] overflow-auto rounded-lg border border-border bg-editor py-1 selectable">
          {files.map((f, i) => (
            <div key={`${f}:${i}`} className="flex items-center gap-2 px-2.5 py-[3px] font-mono text-[11.5px] text-primary">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-danger" />
              <span className="truncate" title={f}>
                {f}
              </span>
            </div>
          ))}
        </div>
      </div>
    ) : (
      <div className="mt-3 rounded-lg border border-border bg-editor px-2.5 py-2 text-[11.5px] text-muted">
        未列出具体冲突文件（可能为远端拒绝推送或分支历史分歧）。
      </div>
    );

  const busyBox = busy ? (
    <div className="mt-3 flex items-center gap-2 rounded-lg border border-accent/40 bg-accent-bg px-3 py-2 text-[12px] text-accent">
      <Loader2 size={14} className="spin shrink-0" />
      <span>{conflict.busyLabel || "正在处理…"}</span>
    </div>
  ) : null;

  const resultBox =
    conflict.resultOutput != null ? (
      <div className="mt-3">
        <div className="mb-1 flex items-center gap-2 text-[11.5px] font-medium text-secondary">
          操作输出
          {conflict.resultOk === false && <span className="badge badge-danger">失败</span>}
          {conflict.resultOk === true && <span className="badge badge-ok">成功</span>}
        </div>
        <pre className="max-h-[180px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-editor p-2.5 font-mono text-[11px] leading-relaxed text-secondary selectable">
          {conflict.resultOutput || "（无输出）"}
        </pre>
      </div>
    ) : null;

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/60 p-4">
      <div
        className="fade-in flex max-h-[90vh] w-full max-w-[680px] flex-col overflow-hidden rounded-xl border border-border bg-elev"
        style={{ boxShadow: "var(--shadow)" }}
        role="dialog"
        aria-modal="true"
        aria-label="处理 Git 冲突"
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 pb-3.5 pt-4">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-danger-bg text-danger">
            <CircleAlert size={17} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold text-primary">处理 Git 冲突 / 远端差异</h2>
              <span className="badge badge-danger">{reasonLabel(conflict.reason)}</span>
            </div>
            <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-secondary selectable">
              {conflict.message || "检测到本地与远端状态不一致，请选择如何处理。"}
            </p>
          </div>
          <button
            className="icon-btn -mr-1 -mt-1 h-7 w-7"
            title="取消（不改动仓库）"
            disabled={busy}
            onClick={() => closeConflictDialog()}
          >
            <X size={15} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
          {step === "choose" && (
            <>
              {filesBox}
              <div className="mt-4 space-y-2.5">
                <button
                  className="w-full rounded-xl border border-danger/40 bg-danger-bg p-3.5 text-left transition-colors hover:border-danger disabled:opacity-50"
                  onClick={() => patchConflict({ step: "confirm-remote", resultOutput: null, resultOk: null })}
                  disabled={busy}
                >
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-danger">
                    <TriangleAlert size={15} className="shrink-0" />
                    1. 用远程文件全盘覆盖本地
                  </div>
                  <div className="mt-1.5 text-[12px] leading-relaxed text-primary">{WARN_REMOTE}</div>
                  <div className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    执行步骤：中止进行中的合并/变基（如有）→ git fetch → git reset --hard 到远端分支（origin/&lt;branch&gt; 或跟踪上游）。
                  </div>
                </button>

                <button
                  className="w-full rounded-xl border border-danger/40 bg-danger-bg p-3.5 text-left transition-colors hover:border-danger disabled:opacity-50"
                  onClick={() => patchConflict({ step: "confirm-local", resultOutput: null, resultOk: null })}
                  disabled={busy}
                >
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-danger">
                    <ShieldAlert size={15} className="shrink-0" />
                    2. 用本地文件全盘覆盖远程
                  </div>
                  <div className="mt-1.5 text-[12px] leading-relaxed text-primary">{WARN_LOCAL}</div>
                  <div className="mt-1 text-[11.5px] leading-relaxed text-muted">
                    执行步骤：中止进行中的合并/变基（如有）→ git push --force-with-lease=&lt;远端分支&gt;:&lt;确认时的远端 SHA&gt;（绝不使用裸 --force）。若远端已有新提交或后台 Fetch 改变了远端跟踪引用，推送会被拒绝并提示先 Fetch 核对后再确认。
                  </div>
                </button>

                <button
                  className="w-full rounded-xl border border-border bg-panel p-3.5 text-left transition-colors hover:border-border-strong hover:bg-hover disabled:opacity-50"
                  onClick={() => closeConflictDialog()}
                  disabled={busy}
                >
                  <div className="text-[13px] font-semibold text-primary">3. 取消</div>
                  <div className="mt-1 text-[12px] leading-relaxed text-secondary">
                    不做任何处理，保持当前仓库现场不变（不中止合并/变基状态，不重置也不推送）。
                  </div>
                </button>
              </div>

              {conflict.detail && (
                <details className="mt-3 text-[11.5px] text-muted">
                  <summary className="cursor-pointer select-none hover:text-primary">查看触发此次提示的原始 Git 输出</summary>
                  <pre className="mt-1.5 max-h-[160px] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-editor p-2.5 font-mono text-[11px] leading-relaxed text-secondary selectable">
                    {conflict.detail}
                  </pre>
                </details>
              )}
              {busyBox}
              {resultBox}

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button className="btn" onClick={() => closeConflictDialog()} disabled={busy}>
                  取消
                </button>
                <button className="btn" onClick={() => void openInWebStorm()} disabled={busy}>
                  <ExternalLink size={13} />
                  在 WebStorm 中打开项目
                </button>
                <span className="ml-auto text-[11px] text-muted">
                  {projectRoot ? projectRoot.split("/").pop() : ""} · 取消不会修改仓库状态
                </span>
              </div>
            </>
          )}

          {step === "confirm-remote" && (
            <>
              <h3 className="flex items-center gap-2 text-[14px] font-semibold text-danger">
                <TriangleAlert size={16} />
                再次确认：用远程文件全盘覆盖本地？
              </h3>
              <div className="mt-3 rounded-lg border border-danger/50 bg-danger-bg px-3.5 py-3 text-[12.5px] font-medium leading-relaxed text-primary selectable">
                {WARN_REMOTE}
              </div>
              <div className="mt-3 text-[12px] leading-relaxed text-secondary">
                即将执行：中止当前合并/变基/cherry-pick/revert（如有）→ <span className="font-mono">git fetch</span> →{" "}
                <span className="font-mono">git reset --hard &lt;远端分支&gt;</span>。
                所有未提交的改动以及尚未推送到远端的本地提交都会从工作区丢失（<span className="font-mono">reset --hard</span> 不会清除未跟踪文件）；已提交过的内容仍可通过{" "}
                <span className="font-mono">git reflog</span> 找回，但未提交的改动需自行备份。若确认后仓库状态被外部工具改变，本次操作会被拒绝并要求重新确认。
              </div>
              {filesBox}
              {busyBox}
              {resultBox}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  className="btn btn-ghost"
                  onClick={() => patchConflict({ step: "choose", resultOutput: null, resultOk: null })}
                  disabled={busy}
                >
                  返回重新选择
                </button>
                <button className="btn ml-auto" onClick={() => closeConflictDialog()} disabled={busy}>
                  取消操作
                </button>
                <button className="btn btn-danger" onClick={() => void executeTakeRemote()} disabled={busy}>
                  {busy && <Loader2 size={13} className="spin" />}
                  确认：用远程覆盖本地
                </button>
              </div>
            </>
          )}

          {step === "confirm-local" && (
            <>
              <h3 className="flex items-center gap-2 text-[14px] font-semibold text-danger">
                <ShieldAlert size={16} />
                再次确认：用本地文件全盘覆盖远程？
              </h3>
              <div className="mt-3 rounded-lg border border-danger/50 bg-danger-bg px-3.5 py-3 text-[12.5px] font-medium leading-relaxed text-primary selectable">
                {WARN_LOCAL}
              </div>
              <div className="mt-3 text-[12px] leading-relaxed text-secondary">
                即将执行：中止当前合并/变基（如有）→{" "}
                <span className="font-mono">git push --force-with-lease=&lt;远端分支&gt;:&lt;确认时的远端 SHA&gt;</span>。
                该命令绑定确认时记录的远端跟踪分支提交，只推送已提交内容，不会推送未提交文件；若远端分支已有新提交，或后台 Fetch 已更新远端跟踪引用，推送会被拒绝并提示先 Fetch 核对，而不会使用裸 <span className="font-mono">--force</span>。远端被覆盖的提交可通过{" "}
                <span className="font-mono">git reflog</span> 找回，未提交的本地内容需自行备份。若确认后仓库状态被外部工具改变，本次操作会被拒绝并要求重新确认。
              </div>
              {filesBox}
              {busyBox}
              {resultBox}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  className="btn btn-ghost"
                  onClick={() => patchConflict({ step: "choose", resultOutput: null, resultOk: null })}
                  disabled={busy}
                >
                  返回重新选择
                </button>
                <button className="btn ml-auto" onClick={() => closeConflictDialog()} disabled={busy}>
                  取消操作
                </button>
                <button className="btn btn-danger" onClick={() => void executeTakeLocal()} disabled={busy}>
                  {busy && <Loader2 size={13} className="spin" />}
                  确认：用本地覆盖远端
                </button>
              </div>
            </>
          )}

          {step === "lease-rejected" && (
            <>
              <h3 className="flex items-center gap-2 text-[14px] font-semibold text-warn">
                <TriangleAlert size={16} />
                远端分支已有新提交，--force-with-lease 被拒绝
              </h3>
              <div className="mt-3 rounded-lg border border-warn/50 bg-warn-bg px-3.5 py-3 text-[12.5px] leading-relaxed text-primary selectable">
                远端分支出现了与确认时绑定的 SHA 不一致的新提交（可能是他人推送或后台 Fetch 更新了远端跟踪引用）。为避免误覆盖他人的提交，请先 Fetch 并核对远端与本地差异（可结合底部 Git / 日志面板与提交历史），确认无误后再重新选择用本地覆盖远程。
                {conflict.message && conflict.message !== "" ? (
                  <div className="mt-2 text-[12px] text-secondary">{conflict.message}</div>
                ) : null}
              </div>
              {resultBox}
              {busyBox}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button className="btn btn-ghost" onClick={() => void openInWebStorm()} disabled={busy}>
                  <ExternalLink size={13} />
                  在 WebStorm 中打开项目
                </button>
                <button className="btn ml-auto" onClick={() => closeConflictDialog()} disabled={busy}>
                  保持现状并关闭
                </button>
                <button className="btn btn-primary" onClick={() => void conflictFetchAgain()} disabled={busy}>
                  {busy && <Loader2 size={13} className="spin" />}
                  Fetch 并核对
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
