import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
const extraBins = [
  path.join(homedir(), ".cargo", "bin"),
  path.join(homedir(), ".local", "mingw", "mingw64", "bin"),
].filter((dir) => existsSync(dir));

const env = { ...process.env };
const args = process.argv.slice(2);
if (process.platform === "win32" && extraBins.length > 0) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = [...extraBins, env[key] ?? ""].filter(Boolean).join(path.delimiter);
}
// 本地打包时自动复用 ~/.tauri/balsa.key，CI 通过同名环境变量注入
const localSigningKey = path.join(homedir(), ".tauri", "balsa.key");
if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(localSigningKey)) {
  env.TAURI_SIGNING_PRIVATE_KEY = localSigningKey;
}
if (args[0] === "build" && env.TAURI_SIGNING_PRIVATE_KEY && env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
}

const child = spawn(process.execPath, [cli, ...args], {
  cwd: root,
  env,
  stdio: "inherit",
});

function syncReleaseArtifacts() {
  const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
  const bundleDir = path.join(root, "src-tauri", "target", "release", "bundle", "nsis");
  const installers = existsSync(bundleDir)
    ? readdirSync(bundleDir).filter((name) => name.startsWith(`Balsa_${version}_`) && name.endsWith("-setup.exe"))
    : [];
  if (installers.length === 0) {
    throw new Error(`No NSIS installer found in ${bundleDir}`);
  }

  const releaseDir = path.join(root, "release");
  mkdirSync(releaseDir, { recursive: true });
  for (const name of readdirSync(releaseDir)) {
    if (/^Balsa_.*\.(exe|msi)$/.test(name) || name === "WebView2Loader.dll") {
      rmSync(path.join(releaseDir, name), { force: true });
    }
  }

  for (const name of installers) {
    cpSync(path.join(bundleDir, name), path.join(releaseDir, name));
  }
  const exe = path.join(root, "src-tauri", "target", "release", "balsa.exe");
  if (existsSync(exe)) {
    cpSync(exe, path.join(releaseDir, `Balsa_${version}_x64_portable.exe`));
  }
  const webview = path.join(root, "src-tauri", "target", "release", "WebView2Loader.dll");
  if (existsSync(webview)) {
    cpSync(webview, path.join(releaseDir, "WebView2Loader.dll"));
  }
  console.log(`Synced release artifacts to ${releaseDir}`);
}

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  if (code === 0 && args[0] === "build") {
    try {
      syncReleaseArtifacts();
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    }
  }
  process.exit(code ?? 1);
});
