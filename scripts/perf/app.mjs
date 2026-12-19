// Launch Balsa on an isolated hidden desktop (via isolated_launch.py) and collect process stats.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
export const EXE = path.join(repoRoot, "src-tauri", "target", "release", "balsa.exe");
export const PYTHON = process.platform === "win32" ? "python" : "python3";

export class IsolatedApp {
  constructor({ desktop = "BalsaPerfDesk", profileDir, port = 9333 } = {}) {
    this.desktop = desktop;
    this.profileDir = profileDir;
    this.port = port;
    this.pid = null;
    this.t0Ms = null;
    this.helper = null;
  }

  launch(argsLine = "", workDir = "") {
    const helperScript = path.join(here, "isolated_launch.py");
    const args = [helperScript, EXE, "--desktop", this.desktop];
    if (this.port) args.push("--port", String(this.port));
    if (argsLine) args.push("--args", argsLine);
    if (workDir) args.push("--workdir", workDir);
    const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: this.profileDir };
    this.helper = spawn(PYTHON, args, { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    return new Promise((resolve, reject) => {
      let out = "";
      let err = "";
      const timeout = setTimeout(() => reject(new Error(`launch timeout: ${out} ${err}`)), 20000);
      this.helper.stdout.on("data", (d) => {
        out += d.toString();
        const m = out.match(/LAUNCHED pid=(\d+) t0_ms=(\d+)/);
        if (m) {
          clearTimeout(timeout);
          this.pid = Number(m[1]);
          this.t0Ms = Number(m[2]);
          resolve({ pid: this.pid, t0Ms: this.t0Ms });
        }
      });
      this.helper.stderr.on("data", (d) => (err += d.toString()));
      this.helper.on("exit", (code) => {
        clearTimeout(timeout);
        if (!this.pid) reject(new Error(`launcher exited ${code}: ${out} ${err}`));
      });
    });
  }

  stats() {
    const res = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(here, "procstats.ps1"),
        "-BalsaPid",
        String(this.pid),
        "-ProfileDir",
        this.profileDir,
      ],
      { encoding: "utf8", windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
    );
    if (res.status !== 0) throw new Error(`procstats failed: ${res.stderr || res.stdout}`);
    const text = res.stdout.trim();
    return JSON.parse(text.split(/\r?\n/).filter((l) => l.trim().startsWith("{")).pop());
  }

  watchCpu(seconds, intervalMs = 1000) {
    const res = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(here, "procstats.ps1"),
        "-BalsaPid",
        String(this.pid),
        "-ProfileDir",
        this.profileDir,
        "-WatchSeconds",
        String(seconds),
        "-IntervalMs",
        String(intervalMs),
      ],
      { encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: (seconds + 30) * 1000 },
    );
    if (res.status !== 0) throw new Error(`procstats watch failed: ${res.stderr || res.stdout}`);
    const text = res.stdout.trim();
    return JSON.parse(text.split(/\r?\n/).filter((l) => l.trim().startsWith("{")).pop());
  }

  kill() {
    if (!this.pid) return;
    spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        path.join(here, "procstats.ps1"),
        "-BalsaPid",
        String(this.pid),
        "-ProfileDir",
        this.profileDir,
        "-Kill",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    if (this.helper && !this.helper.killed) this.helper.kill();
    this.pid = null;
  }
}

export function freshProfile(name) {
  const dir = path.join(os.tmpdir(), "balsa-perf", name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
