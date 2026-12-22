import { listen } from "@tauri-apps/api/event";
import type { LaunchTarget } from "../types";
import { api } from "./api";
import { openFile, normalizePath } from "./fileActions";
import { openProject, openProjectInNewWindow } from "./projectActions";
import { getState } from "./store";

function slashPath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function relInside(root: string, abs: string): string | null {
  const nr = normalizePath(root);
  const na = normalizePath(abs);
  if (na === nr) return "";
  if (na.startsWith(nr + "/")) {
    const absSlash = slashPath(abs);
    const rootSlash = slashPath(root);
    return absSlash.slice(rootSlash.length + 1);
  }
  return null;
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf("/");
  if (idx <= 0) return "";
  let parent = path.slice(0, idx);
  if (/^[A-Za-z]:$/.test(parent)) parent += "/";
  return parent;
}

export async function handleLaunchTargets(targets: LaunchTarget[]): Promise<void> {
  for (const target of targets) {
    const path = slashPath(target.path);
    if (!path) continue;
    if (target.is_dir) {
      const current = getState().projectRoot;
      if (current && normalizePath(current) === normalizePath(path)) continue;
      if (current) {
        await openProjectInNewWindow(path);
      } else {
        await openProject(path);
      }
      continue;
    }
    const currentRoot = getState().projectRoot;
    if (currentRoot) {
      const rel = relInside(currentRoot, path);
      if (rel) {
        await openFile(rel);
        continue;
      }
    }
    const parent = parentDir(path);
    if (!parent) continue;
    try {
      if (await api.focusProjectWindow(parent, path)) continue;
    } catch {
      // fall through to open in a new window (if busy) or this window
    }
    if (currentRoot) {
      await openProjectInNewWindow(parent, path);
      continue;
    }
    await openProject(parent);
    const root = getState().projectRoot;
    if (!root) continue;
    const rel = relInside(root, path);
    if (rel) await openFile(rel);
  }
}

let chain: Promise<void> = Promise.resolve();

export function scheduleLaunchDrain(): void {
  chain = chain.then(async () => {
    try {
      const targets = await api.takeLaunchTargets();
      if (targets.length > 0) await handleLaunchTargets(targets);
    } catch (e) {
      getState().toast(`通过 Balsa 打开失败: ${e}`, "error");
    }
  });
}

export async function initLaunchHandling(): Promise<() => void> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return () => {};
  let unlisten: (() => void) | null = null;
  try {
    unlisten = await listen("balsa://open-targets", () => scheduleLaunchDrain());
  } catch (e) {
    console.error("订阅启动路径事件失败", e);
  }
  scheduleLaunchDrain();
  return () => unlisten?.();
}
