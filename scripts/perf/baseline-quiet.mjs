// Quiet Phase 0.5 measurements: no remote-debugging port attached, so memory/CPU figures reflect
// ordinary Release launches. Empty workbench is launched with no arguments; normal project is
// launched the same way a user would (Balsa.exe <project dir>), then left idle for sampling.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IsolatedApp, freshProfile } from "./app.mjs";
import { sleep } from "./cdp.mjs";

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const PROJECT = arg("project", "D:/projects/data-share-platform-web");
const IDLE_SECONDS = Number(arg("idle", "60"));
const SETTLE_MS = Number(arg("settle", "12000"));

const MB = (n) => Math.round((n / 1048576) * 10) / 10;
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function sample(label, launchArgs, settleMs) {
  const profile = freshProfile(`quiet-${label}`);
  const app = new IsolatedApp({ profileDir: profile, port: 0 });
  try {
    await app.launch(launchArgs, PROJECT);
    await sleep(settleMs);
    const mem = [];
    for (let i = 0; i < 5; i++) {
      mem.push(app.stats());
      await sleep(300);
    }
    const cpu = app.watchCpu(IDLE_SECONDS, 1000);
    const after = app.stats();
    const nproc = os.cpus().length;
    const wall = cpu.seconds || 0;
    const perSecond = (cpu.samples || []).filter((s) => s.dt > 0).map((s) => s.dCpuSec / s.dt);
    return {
      label,
      workingSetMB: mem.map((s) => MB(s.totals.ws)),
      medianWorkingSetMB: MB(median(mem.map((s) => s.totals.ws))),
      privateWsMB: mem.map((s) => MB(s.totals.privateWs)),
      medianPrivateWsMB: MB(median(mem.map((s) => s.totals.privateWs))),
      privateBytesMB: mem.map((s) => MB(s.totals.private)),
      medianPrivateBytesMB: MB(median(mem.map((s) => s.totals.private))),
      afterIdleMB: {
        workingSet: MB(after.totals.ws),
        privateWs: MB(after.totals.privateWs),
        privateBytes: MB(after.totals.private),
      },
      idleCpu: {
        seconds: Math.round(wall),
        totalCpuSec: Math.round(cpu.totalCpuSec * 1000) / 1000,
        logicalCpus: nproc,
        avgMachinePct: wall ? Math.round((cpu.totalCpuSec / wall / nproc) * 100 * 1000) / 1000 : null,
        oneCorePct: wall ? Math.round((cpu.totalCpuSec / wall) * 100 * 100) / 100 : null,
        maxOneCorePct: perSecond.length ? Math.round(Math.max(...perSecond) * 100) : 0,
        samplesNearZero: perSecond.filter((v) => v < 0.01).length,
        sampleCount: perSecond.length,
        perProc: (cpu.perProc || []).map((p) => ({ label: p.label, cpuSec: Math.round(p.cpuSec * 1000) / 1000 })),
      },
      processes: mem[mem.length - 1].procs.map((p) => ({ name: p.name, type: p.type, wsMB: MB(p.ws), privateWsMB: MB(p.privateWs), privateMB: MB(p.private) })),
      totals: mem[mem.length - 1].totals,
    };
  } finally {
    app.kill();
    await sleep(500);
  }
}

const empty = await sample("empty", "", 4000);
const project = await sample("project", `"${PROJECT}"`, SETTLE_MS);
const report = { generatedAt: new Date().toISOString(), exe: "src-tauri/target/release/balsa.exe", project: PROJECT, empty, project };
const out = path.join(os.tmpdir(), "balsa-perf", "baseline-quiet.json");
fs.writeFileSync(out, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
