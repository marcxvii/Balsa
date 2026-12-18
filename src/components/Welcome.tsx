import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Clock, FolderGit2, FolderOpen, Moon, Sun, X } from "lucide-react";
import { openProject } from "../lib/projectActions";
import { useApp } from "../lib/store";

export async function pickProjectFolder(): Promise<void> {
  try {
    const selected = await open({ directory: true, multiple: false, title: "选择项目文件夹" });
    if (typeof selected === "string" && selected) {
      await openProject(selected);
    }
  } catch (e) {
    useApp.getState().toast(`打开目录选择器失败: ${e}`, "error");
  }
}

export function Welcome() {
  const recent = useApp((s) => s.recentProjects);
  const removeRecent = useApp((s) => s.removeRecent);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const [pathInput, setPathInput] = useState("");
  const [busy, setBusy] = useState(false);

  const openPath = async (p: string) => {
    const trimmed = p.trim().replace(/^"|"$/g, "");
    if (!trimmed || busy) return;
    setBusy(true);
    await openProject(trimmed);
    setBusy(false);
  };

  return (
    <div className="relative h-full w-full overflow-auto bg-app text-primary">
      <button
        className="icon-btn absolute right-4 top-4"
        title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
        onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      >
        {theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
      </button>

      <div className="mx-auto flex min-h-full max-w-[680px] flex-col justify-center px-6 py-12">
        <div className="flex items-center gap-4">
          <div
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl text-[28px] font-bold text-white"
            style={{
              background: "linear-gradient(135deg, #4f8cff 0%, #22b8cf 100%)",
              boxShadow: "0 10px 30px rgba(79, 140, 255, 0.35)",
            }}
          >
            B
          </div>
          <div>
            <h1 className="text-[26px] font-semibold tracking-tight">Balsa</h1>
            <p className="mt-0.5 text-[13px] text-secondary">
              轻量前端项目工作台 · 文件 · 终端 · 脚本 · Git · TypeScript
            </p>
          </div>
        </div>

        <button
          className="btn btn-primary mt-9 h-11 w-full justify-center text-[14px]"
          onClick={() => void pickProjectFolder()}
          disabled={busy}
        >
          <FolderOpen size={17} />
          打开本地项目文件夹
        </button>

        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void openPath(pathInput);
          }}
        >
          <input
            className="field h-9 flex-1 font-mono text-[12px]"
            placeholder="或粘贴项目路径后按 Enter，例如 D:/projects/my-app"
            value={pathInput}
            onChange={(e) => setPathInput(e.target.value)}
            spellCheck={false}
          />
          <button className="btn h-9 px-4" type="submit" disabled={busy || !pathInput.trim()}>
            打开
          </button>
        </form>

        <div className="mt-9">
          <div className="flex items-center gap-1.5 text-[12px] font-medium uppercase tracking-wider text-muted">
            <Clock size={13} />
            最近打开
          </div>
          {recent.length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-border px-4 py-6 text-center text-[12.5px] text-muted">
              还没有最近打开的项目，选择一个本地前端项目开始吧。
            </div>
          ) : (
            <div className="mt-3 overflow-hidden rounded-xl border border-border bg-panel">
              {recent.map((p, idx) => (
                <div
                  key={p}
                  className={`group flex items-center gap-3 px-3.5 py-2.5 ${
                    idx > 0 ? "border-t border-border" : ""
                  } hover:bg-hover`}
                >
                  <button
                    className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    onClick={() => void openPath(p)}
                    disabled={busy}
                    title={p}
                  >
                    <FolderGit2 size={16} className="shrink-0 text-accent" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium text-primary">
                        {p.replace(/\\/g, "/").split("/").pop() || p}
                      </span>
                      <span className="block truncate font-mono text-[11px] text-muted">{p}</span>
                    </span>
                  </button>
                  <button
                    className="icon-btn h-6 w-6 opacity-0 group-hover:opacity-100"
                    title="从最近列表移除"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeRecent(p);
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <p className="mt-8 text-center text-[11.5px] text-muted">
          Ctrl / Cmd + P 快速打开文件 · Ctrl / Cmd + S 保存 · 所有数据均保存在本地
        </p>
      </div>
    </div>
  );
}
