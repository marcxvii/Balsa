import { useEffect, useRef, useState } from "react";
import type { Update } from "@tauri-apps/plugin-updater";
import { Download, Minus, Plus, RefreshCw, X } from "lucide-react";
import { THEMES, useApp } from "../lib/store";
import logo from "../assets/logo.png";
import {
  checkForUpdate,
  downloadAndInstallUpdate,
  getAppVersion,
  isTauriRuntime,
} from "../lib/updateActions";

type UpdatePhase = "idle" | "checking" | "available" | "upToDate" | "downloading" | "error";

interface UpdateUiState {
  phase: UpdatePhase;
  version: string;
  notes: string;
  downloaded: number;
  total: number | null;
  error: string;
}

const initialUpdateState: UpdateUiState = {
  phase: "idle",
  version: "",
  notes: "",
  downloaded: 0,
  total: null,
  error: "",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const SHORTCUTS: [string, string][] = [
  ["Ctrl+P / Ctrl+Shift+N", "快速打开文件"],
  ["Ctrl+Shift+F / Ctrl+Shift+R", "全局搜索 / 全局搜索并替换弹窗"],
  ["Ctrl+B", "显示 / 隐藏侧栏"],
  ["Alt+1…4", "切换侧栏标签（文件 / Git / 搜索 / 脚本）"],
  ["Ctrl+J", "显示 / 隐藏底部面板"],
  ["Ctrl+W", "关闭当前标签"],
  ["Ctrl+= / Ctrl+- / Ctrl+0", "调整 / 重置编辑器字号"],
  ["Ctrl+F / Ctrl+R / Ctrl+G", "编辑器内查找 / 替换 / 跳转行号"],
  ["Ctrl+D / Ctrl+Y / Ctrl+/", "编辑器内复制行 / 删除行 / 切换行注释"],
  ["Ctrl+Shift+/", "编辑器内切换块注释"],
  ["Alt+Shift+↑ / ↓", "编辑器内上移 / 下移当前行"],
  ["Ctrl+E / Ctrl+S", "切换只读与编辑模式 / 保存当前文件"],
  ["Alt+Z", "切换编辑器自动换行"],
  ["Ctrl+K / Ctrl+Shift+K / Ctrl+T", "提交 / 推送 / 拉取"],
];

export function SettingsDialog() {
  const open = useApp((s) => s.settingsOpen);
  const patch = useApp((s) => s.patch);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const shells = useApp((s) => s.shells);
  const selectedShell = useApp((s) => s.selectedShell);
  const setSelectedShell = useApp((s) => s.setSelectedShell);
  const tsAuto = useApp((s) => s.tsAuto);
  const setTsAuto = useApp((s) => s.setTsAuto);
  const fontSize = useApp((s) => s.editorFontSize);
  const setFontSize = useApp((s) => s.setEditorFontSize);
  const [appVersion, setAppVersion] = useState("");
  const [updateUi, setUpdateUi] = useState<UpdateUiState>(initialUpdateState);
  const pendingUpdate = useRef<Update | null>(null);
  const desktopRuntime = isTauriRuntime();

  useEffect(() => {
    if (!open || !desktopRuntime) return;
    let disposed = false;
    void getAppVersion()
      .then((v) => {
        if (!disposed) setAppVersion(v);
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, [open, desktopRuntime]);

  useEffect(() => {
    if (open) return;
    const pending = pendingUpdate.current;
    pendingUpdate.current = null;
    setUpdateUi(initialUpdateState);
    if (pending) void pending.close().catch(() => undefined);
  }, [open]);

  const checkUpdate = async () => {
    setUpdateUi({ ...initialUpdateState, phase: "checking" });
    try {
      const previous = pendingUpdate.current;
      pendingUpdate.current = null;
      if (previous) void previous.close().catch(() => undefined);
      const update = await checkForUpdate();
      if (!update) {
        setUpdateUi({ ...initialUpdateState, phase: "upToDate" });
        return;
      }
      pendingUpdate.current = update;
      setUpdateUi({
        ...initialUpdateState,
        phase: "available",
        version: update.version,
        notes: update.body ?? "",
      });
    } catch (e) {
      setUpdateUi({ ...initialUpdateState, phase: "error", error: String(e) });
    }
  };

  const installUpdate = async () => {
    const update = pendingUpdate.current;
    if (!update) return;
    setUpdateUi((prev) => ({ ...prev, phase: "downloading", downloaded: 0, total: null, error: "" }));
    try {
      await downloadAndInstallUpdate(update, ({ downloaded, total }) => {
        setUpdateUi((prev) => ({ ...prev, downloaded, total }));
      });
    } catch (e) {
      setUpdateUi((prev) => ({ ...prev, phase: "error", error: String(e) }));
    }
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        patch({ settingsOpen: false });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, patch]);

  if (!open) return null;
  const close = () => patch({ settingsOpen: false });

  return (
    <div
      className="fixed inset-0 z-[85] flex items-center justify-center bg-black/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="fade-in flex max-h-[86vh] w-full max-w-[560px] flex-col rounded-xl border border-border bg-elev"
        style={{ boxShadow: "var(--shadow)" }}
        role="dialog"
        aria-modal="true"
        aria-label="设置"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <img
              src={logo}
              alt="Balsa"
              className="h-[18px] w-[18px] shrink-0 select-none object-contain"
              draggable={false}
            />
            <h3 className="text-[15px] font-semibold text-primary">设置</h3>
          </div>
          <button className="icon-btn h-6 w-6" onClick={close} title="关闭 (Esc)">
            <X size={14} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4 text-[12.5px]">
          <section className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">主题</div>
            <div className="grid grid-cols-3 gap-2">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  className={`flex flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                    theme === t.id
                      ? "border-accent bg-accent-bg text-primary"
                      : "border-border bg-panel text-secondary hover:bg-hover"
                  }`}
                  onClick={() => setTheme(t.id)}
                >
                  <span className="text-[12.5px] font-medium">{t.label}</span>
                  <span className="text-[10.5px] text-muted">{t.hint}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-primary">默认 Shell</div>
              <div className="mt-0.5 text-[11px] text-muted">新建终端和运行脚本时使用</div>
            </div>
            <select
              className="h-7 max-w-[230px] cursor-pointer rounded-md border border-border bg-input px-2 text-[12px] text-primary outline-none"
              value={selectedShell ?? ""}
              onChange={(e) => setSelectedShell(e.target.value || null)}
              disabled={shells.length === 0}
            >
              <option value="">{shells.length > 0 ? "自动（优先检测到的 Shell）" : "打开项目后自动检测"}</option>
              {shells.map((sh) => (
                <option key={sh.path} value={sh.path}>
                  {sh.label}
                </option>
              ))}
            </select>
          </section>

          <section className="flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-primary">保存后自动检查 TypeScript</div>
              <div className="mt-0.5 text-[11px] text-muted">保存 TS/TSX/JS/JSX 等文件后按需运行 tsc</div>
            </div>
            <button
              className={`relative h-[22px] w-[40px] shrink-0 rounded-full border transition-colors ${
                tsAuto ? "border-accent bg-accent" : "border-border-strong bg-panel"
              }`}
              role="switch"
              aria-checked={tsAuto}
              onClick={() => setTsAuto(!tsAuto)}
              title={tsAuto ? "当前开启" : "当前关闭"}
            >
              <span
                className={`absolute top-[2px] h-[16px] w-[16px] rounded-full bg-white transition-[left] ${
                  tsAuto ? "left-[20px]" : "left-[2px]"
                }`}
              />
            </button>
          </section>

          <section className="flex items-center justify-between gap-4">
            <div>
              <div className="font-medium text-primary">编辑器字体大小</div>
              <div className="mt-0.5 text-[11px] text-muted">也可用 Ctrl+= / Ctrl+- / Ctrl+0 快捷调整</div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                className="icon-btn h-7 w-7 border border-border"
                onClick={() => setFontSize(fontSize - 1)}
                disabled={fontSize <= 10}
                title="减小字号"
              >
                <Minus size={13} />
              </button>
              <span className="w-12 text-center font-mono text-[12.5px] text-primary">{fontSize}px</span>
              <button
                className="icon-btn h-7 w-7 border border-border"
                onClick={() => setFontSize(fontSize + 1)}
                disabled={fontSize >= 24}
                title="增大字号"
              >
                <Plus size={13} />
              </button>
            </div>
          </section>

          <section className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="font-medium text-primary">
                  应用版本{appVersion ? ` v${appVersion}` : ""}
                </div>
                <div className="mt-0.5 text-[11px] text-muted">
                  {desktopRuntime
                    ? "从 GitHub Releases 检查并安装新版本"
                    : "仅在桌面应用中可用"}
                </div>
              </div>
              <button
                className="btn btn-sm border border-border"
                disabled={!desktopRuntime || updateUi.phase === "checking" || updateUi.phase === "downloading"}
                onClick={() => void checkUpdate()}
              >
                {updateUi.phase === "checking" ? (
                  <RefreshCw size={13} className="spin" />
                ) : (
                  <RefreshCw size={13} />
                )}
                检查更新
              </button>
            </div>

            {updateUi.phase === "upToDate" && (
              <div className="rounded-lg border border-border bg-panel px-3 py-2 text-[12px] text-secondary">
                当前已是最新版本。
              </div>
            )}

            {updateUi.phase === "available" && (
              <div className="space-y-2 rounded-lg border border-accent/40 bg-accent-bg px-3 py-2.5">
                <div className="text-[12.5px] font-medium text-primary">
                  发现新版本 v{updateUi.version}
                </div>
                {updateUi.notes && (
                  <div className="max-h-28 overflow-auto whitespace-pre-wrap break-words text-[11.5px] text-secondary">
                    {updateUi.notes}
                  </div>
                )}
                <button className="btn btn-primary btn-sm" onClick={() => void installUpdate()}>
                  <Download size={13} />
                  下载并安装
                </button>
              </div>
            )}

            {updateUi.phase === "downloading" && (
              <div className="space-y-1.5 rounded-lg border border-border bg-panel px-3 py-2.5">
                <div className="flex items-center justify-between text-[12px] text-primary">
                  <span>正在下载并安装 v{updateUi.version}…</span>
                  <span className="font-mono text-[11px] text-muted">
                    {updateUi.total
                      ? `${Math.min(100, Math.round((updateUi.downloaded / updateUi.total) * 100))}%`
                      : formatBytes(updateUi.downloaded)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-border">
                  <div
                    className="h-full rounded-full bg-accent transition-[width]"
                    style={{
                      width: updateUi.total
                        ? `${Math.min(100, Math.round((updateUi.downloaded / updateUi.total) * 100))}%`
                        : "35%",
                    }}
                  />
                </div>
                <div className="text-[11px] text-muted">
                  安装完成后应用会自动重启，请先保存未保存的修改。
                </div>
              </div>
            )}

            {updateUi.phase === "error" && (
              <div className="whitespace-pre-wrap break-words rounded-lg border border-danger/40 bg-danger-bg px-3 py-2 text-[11.5px] text-danger">
                检查/安装更新失败：{updateUi.error}
              </div>
            )}
          </section>

          <section className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">常用快捷键</div>
            <div className="grid grid-cols-1 gap-1 rounded-lg border border-border bg-panel p-2.5">
              {SHORTCUTS.map(([keys, desc]) => (
                <div key={keys} className="flex items-center justify-between gap-3 text-[11.5px]">
                  <span className="text-secondary">{desc}</span>
                  <span className="kbd shrink-0">{keys}</span>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
