import { useEffect, useState } from "react";
import { Minus, Plus, X } from "lucide-react";
import { api } from "../lib/api";
import { THEMES, useApp } from "../lib/store";
import type { ContextMenuStatus } from "../types";

const SHORTCUTS: [string, string][] = [
  ["Ctrl+P", "快速打开文件"],
  ["Ctrl+B", "显示 / 隐藏侧栏"],
  ["Alt+1…4", "切换侧栏标签（文件 / Git / 搜索 / 脚本）"],
  ["Ctrl+J", "显示 / 隐藏底部面板"],
  ["Ctrl+W", "关闭当前标签"],
  ["Ctrl+= / Ctrl+- / Ctrl+0", "调整 / 重置编辑器字号"],
  ["Ctrl+F / Ctrl+G", "编辑器内查找替换 / 跳转行号"],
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
  const toast = useApp((s) => s.toast);
  const [menuStatus, setMenuStatus] = useState<ContextMenuStatus | null>(null);
  const [menuBusy, setMenuBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .contextMenuStatus()
      .then((st) => {
        if (!cancelled) setMenuStatus(st);
      })
      .catch(() => {
        if (!cancelled) setMenuStatus(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const toggleContextMenu = async () => {
    if (!menuStatus || menuBusy) return;
    const next = !menuStatus.enabled;
    setMenuBusy(true);
    try {
      const st = await api.setContextMenu(next);
      setMenuStatus(st);
      toast(next ? "已添加到 Windows 右键菜单" : "已从 Windows 右键菜单移除", "success");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setMenuBusy(false);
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
          <h3 className="text-[15px] font-semibold text-primary">设置</h3>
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

          {menuStatus?.supported && (
            <section className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="font-medium text-primary">Windows 右键菜单</div>
                <div className="mt-0.5 text-[11px] text-muted">
                  右键文件或文件夹选择“通过 Balsa 打开”；Windows 11 需在“显示更多选项”中使用
                </div>
                {menuStatus.enabled && menuStatus.exe_path && (
                  <div className="mt-1 truncate font-mono text-[10.5px] text-muted" title={menuStatus.exe_path}>
                    {menuStatus.exe_path}
                  </div>
                )}
              </div>
              <button
                className={`relative mt-0.5 h-[22px] w-[40px] shrink-0 rounded-full border transition-colors ${
                  menuStatus.enabled ? "border-accent bg-accent" : "border-border-strong bg-panel"
                } ${menuBusy ? "opacity-60" : ""}`}
                role="switch"
                aria-checked={menuStatus.enabled}
                disabled={menuBusy}
                onClick={() => void toggleContextMenu()}
                title={menuStatus.enabled ? "当前已添加" : "当前未添加"}
              >
                <span
                  className={`absolute top-[2px] h-[16px] w-[16px] rounded-full bg-white transition-[left] ${
                    menuStatus.enabled ? "left-[20px]" : "left-[2px]"
                  }`}
                />
              </button>
            </section>
          )}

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
