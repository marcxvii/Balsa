import type { Update } from "@tauri-apps/plugin-updater";

export interface UpdateDownloadProgress {
  downloaded: number;
  total: number | null;
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function getAppVersion(): Promise<string> {
  if (!isTauriRuntime()) return "";
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

export async function checkForUpdate(): Promise<Update | null> {
  const { check } = await import("@tauri-apps/plugin-updater");
  return check({ timeout: 15000 });
}

export async function downloadAndInstallUpdate(
  update: Update,
  onProgress?: (progress: UpdateDownloadProgress) => void,
): Promise<void> {
  let downloaded = 0;
  let total: number | null = null;
  await update.downloadAndInstall((event) => {
    if (event.event === "Started") {
      total = event.data.contentLength ?? null;
      onProgress?.({ downloaded, total });
    } else if (event.event === "Progress") {
      downloaded += event.data.chunkLength;
      onProgress?.({ downloaded, total });
    } else if (event.event === "Finished") {
      onProgress?.({ downloaded, total: total ?? downloaded });
    }
  });
  // Windows 下安装程序会以 /R 重启应用；其他平台需要手动拉起新版本
  if (!/Windows/i.test(navigator.userAgent)) {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  }
}
