import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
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
if (process.platform === "win32" && extraBins.length > 0) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
  env[key] = [...extraBins, env[key] ?? ""].filter(Boolean).join(path.delimiter);
}

const child = spawn(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: root,
  env,
  stdio: "inherit",
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
