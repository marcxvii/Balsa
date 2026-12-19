// Phase 0.5 performance baseline (Release build): empty workbench memory, normal project memory,
// idle CPU, cold start, cached tab switching, local Git log first load, resident Node/WebView counts.
//
// Usage: node scripts/perf/baseline.mjs [--project <path>] [--runs 3] [--idle 60]
//   Requires: Python (isolated_launch.py), Node >= 20.19 with --experimental-websocket.
//   Never touches the user's desktop: the app runs on a hidden Windows desktop with a temporary
//   WebView2 profile. All numbers are reported as measured; nothing is tuned.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { IsolatedApp, freshProfile, PYTHON } from "./app.mjs";
import { connectCdp, sleep } from "./cdp.mjs";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const PROJECT = arg("project", "D:/projects/data-share-platform-web");
const RUNS = Number(arg("runs", "3"));
const IDLE_SECONDS = Number(arg("idle", "60"));
const PORT = 9333;

const MB = (n) => Math.round((n / 1048576) * 10) / 10;
const median = (arr) => {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const fmt = (n, d = 1) => Number(n).toFixed(d);

async function connect(port) {
  let lastErr;
  for (let i = 0; i < 100; i++) {
    try {
      return await connectCdp(port);
    } catch (e) {
      lastErr = e;
      await sleep(100);
    }
  }
  throw lastErr;
}

// ---------------- cold start ----------------
async function measureColdStart() {
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const profile = freshProfile(`cold-${i}`);
    const app = new IsolatedApp({ profileDir: profile, port: PORT });
    try {
      const { t0Ms } = await app.launch();
      const cdp = await connect(PORT);
      // Interactive = welcome page has rendered the primary button and React has committed it.
      const renderedAt = await cdp.evaluate(`(() => {
        const find = () => Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('打开本地项目文件夹'));
        return new Promise((resolve) => {
          const check = () => {
            const el = find();
            if (el && el.getClientRects().length > 0) {
              requestAnimationFrame(() => resolve({ readyAt: performance.timeOrigin + performance.now() }));
            } else setTimeout(check, 5);
          };
          check();
        });
      })()`);
      const elapsed = renderedAt.readyAt - t0Ms;
      runs.push({ elapsedMs: Math.round(elapsed), helperPID: app.pid });
      cdp.close();
    } finally {
      app.kill();
      await sleep(400);
    }
  }
  return runs;
}

// ---------------- open project ----------------
async function openProjectAndMeasure(app, cdp, project) {
  // Drive the welcome form (exact same path as a user pasting a path).
  const openedAt = await cdp.evaluate(`(() => {
    const input = Array.from(document.querySelectorAll('input')).find((i) => (i.placeholder || '').includes('粘贴项目路径'));
    if (!input) return -1;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(project)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const form = input.closest('form');
    const btn = form.querySelector('button[type=submit]');
    const t = performance.timeOrigin + performance.now();
    btn.click();
    return t;
  })()`);
  if (openedAt < 0) throw new Error("welcome form input not found");
  await cdp.waitFor(
    `Array.from(document.querySelectorAll('header button')).some((b) => (b.textContent || '').includes(${JSON.stringify(path.basename(project))}))`,
    { timeoutMs: 60000, label: "project header" },
  );
  const ready = await cdp.evaluate(`({ t: performance.timeOrigin + performance.now(), text: document.body.innerText.slice(0, 300) })`);
  return { openToHeaderMs: Math.round(ready.t - openedAt), openedAt, readyAt: ready.t };
}

async function measureEmptyAndProject() {
  const profile = freshProfile("main");
  const app = new IsolatedApp({ profileDir: profile, port: PORT });
  try {
    const launched = await app.launch();
    const cdp = await connect(PORT);
    await cdp.waitFor(`document.body.innerText.includes('打开本地项目文件夹')`, { timeoutMs: 30000, label: "welcome" });
    // let first-render work settle before measuring the empty workbench
    await sleep(3000);
    const emptySamples = [];
    for (let i = 0; i < 5; i++) {
      emptySamples.push(app.stats());
      await sleep(300);
    }

    const openInfo = await openProjectAndMeasure(app, cdp, PROJECT);
    // openProject fires tsc_check immediately (tsAuto=true) plus git status/packages/pty_list_shells;
    // wait until the status bar leaves the checking state so "idle" reflects a settled app.
    let tscMs = null;
    try {
      const t0 = Date.now();
      await cdp.waitFor(
        `document.body.innerText.includes('编辑模式') || document.body.innerText.includes('TS 无错误') || /TS \\d+ 错误/.test(document.body.innerText) || document.body.innerText.includes('未找到 tsc') || document.body.innerText.includes('TS 检查异常') || document.body.innerText.includes('tsc 执行失败')`,
        { timeoutMs: 120000, intervalMs: 250, label: "tsc settled" },
      );
      tscMs = Date.now() - t0;
    } catch (e) {
      tscMs = null;
    }
    await sleep(1500);
    const statusText = await cdp.evaluate(`document.body.innerText.slice(-400)`);

    const projSamples = [];
    for (let i = 0; i < 5; i++) {
      projSamples.push(app.stats());
      await sleep(300);
    }

    // idle CPU: 60s sampling while project is open and nothing is done
    const cpu = app.watchCpu(IDLE_SECONDS, 1000);
    const cpuSummary = summarizeCpu(cpu);

    // interval memory at the end of idle
    const afterIdle = app.stats();

    return {
      empty: emptySamples,
      project: projSamples,
      afterIdle,
      openInfo,
      tscMs,
      statusText: statusText.trim(),
      cpuSummary,
      projectSize: measureProjectSize(PROJECT),
    };
  } finally {
    try {
      cdp.close();
    } catch {}
    app.kill();
  }
}

function summarizeCpu(watch) {
  const nproc = os.cpus().length;
  const samples = watch.samples || [];
  const wall = watch.seconds || 0;
  const totalCpu = watch.totalCpuSec || 0;
  // "average CPU usage" = process CPU time / wall time / logical CPUs (Task Manager style % of total machine).
  const avgMachinePct = wall > 0 ? (totalCpu / wall / nproc) * 100 : 0;
  // also single-core-equivalent ("% of one core") for reference
  const oneCorePct = wall > 0 ? (totalCpu / wall) * 100 : 0;
  const perSecond = samples
    .filter((s) => s.dt > 0)
    .map((s) => ({ dCpu: s.dCpuSec / s.dt, ws: s.ws }));
  const idleSecs = perSecond.filter((s) => s.dCpu < 0.01).length;
  return {
    seconds: Math.round(wall),
    totalCpuSec: Math.round(totalCpu * 1000) / 1000,
    logicalCpus: nproc,
    avgMachinePct: Math.round(avgMachinePct * 1000) / 1000,
    oneCorePct: Math.round(oneCorePct * 100) / 100,
    maxOneCorePct: perSecond.length ? Math.round(Math.max(...perSecond.map((s) => s.dCpu)) * 100) : 0,
    samplesNearZero: idleSecs,
    sampleCount: perSecond.length,
    perProc: (watch.perProc || []).map((p) => ({ label: p.label, cpuSec: Math.round(p.cpuSec * 1000) / 1000 })),
  };
}

function measureProjectSize(project) {
  const info = { path: project, exists: fs.existsSync(project) };
  if (!info.exists) return info;
  const size = (dir) => {
    const res = spawnSync(
      "powershell",
      ["-NoProfile", "-Command", `if (Test-Path '${dir.replace(/'/g, "''")}') { (Get-ChildItem '${dir.replace(/'/g, "''")}' -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum }`],
      { encoding: "utf8", windowsHide: true },
    );
    const n = Number((res.stdout || "").trim());
    return Number.isFinite(n) ? n : null;
  };
  const countFiles = (dir, exclude) => {
    const filter = exclude.length
      ? `Where-Object { ${exclude.map((e) => `$_.FullName -notmatch '\\\\${e}\\\\'`).join(" -and ")} }`
      : "Where-Object { $true }";
    const res = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `(Get-ChildItem '${dir.replace(/'/g, "''")}' -Recurse -File -ErrorAction SilentlyContinue | ${filter} | Measure-Object).Count`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    return Number((res.stdout || "").trim()) || 0;
  };
  const git = (a) => {
    const r = spawnSync("git", ["-C", project, ...a], { encoding: "utf8", windowsHide: true });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  info.nodeModulesBytes = size(path.join(project, "node_modules"));
  info.srcFiles = fs.existsSync(path.join(project, "src")) ? countFiles(path.join(project, "src"), []) : 0;
  info.nonDependencyFiles = countFiles(project, ["node_modules", ".git"]);
  info.gitCommits = Number(git(["rev-list", "--count", "HEAD"])) || 0;
  info.gitTrackedFiles = Number((git(["ls-files"]) || "").split(/\r?\n/).filter(Boolean).length);
  info.branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
  return info;
}

// ---------------- tab switching + git log ----------------
async function measureTabsAndGitLog() {
  const profile = freshProfile("interact");
  // pre-seed the project as the single recent project so the welcome page opens it in one click,
  // without changing the empty-workbench measurement (separate profile).
  const app = new IsolatedApp({ profileDir: profile, port: PORT });
  try {
    await app.launch();
    const cdp = await connect(PORT);
    await cdp.waitFor(`document.body.innerText.includes('打开本地项目文件夹')`, { timeoutMs: 30000, label: "welcome" });
    // Seed localStorage through the real UI path is unnecessary; set the same key the app reads.
    await cdp.evaluate(`localStorage.setItem('balsa.recent', ${JSON.stringify(JSON.stringify([PROJECT]))}); localStorage.setItem('balsa.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('balsa.settings') || '{}'), tsAuto: false })); true`);
    await cdp.send("Page.reload", { ignoreCache: false });
    await sleep(800);
    await cdp.waitFor(`document.body.innerText.includes('打开本地项目文件夹')`, { timeoutMs: 30000, label: "welcome after seed" });

    // Pick 10 real source files from the project (largest but not huge, deterministic).
    const files = listSourceFiles(PROJECT, 10);
    if (files.length < 10) throw new Error(`need 10+ source files, got ${files.length}`);

    // Open the project via the recent-project row (real UI click).
    await cdp.evaluate(`(() => {
      const btn = Array.from(document.querySelectorAll('button')).find((b) => (b.title || '').replace(/\\\\/g,'/').toLowerCase() === ${JSON.stringify(PROJECT.replace(/\\/g, "/").toLowerCase())});
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    await cdp.waitFor(
      `Array.from(document.querySelectorAll('header button')).some((b) => (b.textContent || '').includes(${JSON.stringify(path.basename(PROJECT))}))`,
      { timeoutMs: 60000, label: "project opened" },
    );
    await sleep(1500);

    // Open each file with Quick Open (Ctrl+P) so the production openFile path + read_file runs.
    const opened = [];
    for (const rel of files) {
      const res = await cdp.evaluate(`(async () => {
        const t = performance.now();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true, cancelable: true }));
        await new Promise(r => setTimeout(r, 150));
        const input = document.querySelector('input[placeholder*="模糊匹配"]');
        if (!input) return { ok: false, why: 'no quick open input' };
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, ${JSON.stringify(rel)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
        // wait for the exact path to be the first result
        const start = performance.now();
        while (performance.now() - start < 5000) {
          const first = document.querySelector('[role=dialog] button[data-idx="0"]');
          if (first && (first.title === ${JSON.stringify(rel)})) break;
          await new Promise(r => setTimeout(r, 15));
        }
        const first = document.querySelector('[role=dialog] button[data-idx="0"]');
        if (!first || first.title !== ${JSON.stringify(rel)}) return { ok: false, why: 'result not found: ' + (first && first.title) };
        const tPick = performance.now();
        first.click();
        // wait for this tab's editor status bar path span (only rendered for the active file)
        const waitStart = performance.now();
        while (performance.now() - waitStart < 15000) {
          const pathSpan = Array.from(document.querySelectorAll('span[title]')).find(s => s.getAttribute('title') === ${JSON.stringify(rel)});
          if (pathSpan && pathSpan.getClientRects().length > 0 && document.querySelector('.cm-content')) break;
          await new Promise(r => setTimeout(r, 15));
        }
        return { ok: true, ms: performance.now() - tPick };
      })()`);
      if (res.ok) opened.push({ rel, ms: res.ms });
      await sleep(120);
    }
    await sleep(600);
    const tabsInfo = await cdp.evaluate(`({ tabCount: document.querySelectorAll('div[title$=".tsx"], div[title$=".ts"], div[title$=".less"]').length, text: document.body.innerText.slice(0,120) })`);

    // Cached switch: DOM click on each opened tab, measure until the editor shows that tab's content
    // (active tab underline + status bar path + CM doc non-empty). Use a double rAF wait inside the page.
    const switchTimes = [];
    const n = opened.length;
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < n; i++) {
        const rel = opened[i].rel;
        const targetIdx = (i + 1) % n;
        const relNext = opened[targetIdx].rel;
        const ms = await cdp.evaluate(`(async () => {
          const tab = Array.from(document.querySelectorAll('div[title]')).find(el => el.title === ${JSON.stringify(relNext)});
          if (!tab) return -1;
          const t0 = performance.now();
          tab.click();
          await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
          // wait for this tab's status bar path span and visible CodeMirror content
          const waitStart = performance.now();
          while (performance.now() - waitStart < 2000) {
            const pathSpan = Array.from(document.querySelectorAll('span[title]')).find(s => s.getAttribute('title') === ${JSON.stringify(relNext)});
            const cm = document.querySelector('.cm-content');
            if (pathSpan && pathSpan.getClientRects().length > 0 && cm && cm.getBoundingClientRect().height > 0) break;
            await new Promise(r => requestAnimationFrame(r));
          }
          return performance.now() - t0;
        })()`);
        if (ms >= 0) switchTimes.push(ms);
      }
    }

    // Local Git Log first load: click the ActivityBar log button and measure until the first commit rows
    // (and the detail pane) are rendered.
    await sleep(300);
    const logMs = await cdp.evaluate(`(async () => {
      const btn = document.querySelector('button[title="Git 日志（底部工具窗口）"]');
      if (!btn) return { ok: false, why: 'log button not found' };
      const t0 = performance.now();
      btn.click();
      let rowsAt = -1, detailAt = -1;
      while (performance.now() - t0 < 30000) {
        if (rowsAt < 0) {
          const rows = Array.from(document.querySelectorAll('section button')).filter(b => b.className.includes('h-[34px]'));
          if (rows.length > 0) rowsAt = performance.now() - t0;
        }
        if (detailAt < 0 && document.querySelector('section').innerText.includes('变更文件')) detailAt = performance.now() - t0;
        if (rowsAt >= 0 && detailAt >= 0) break;
        await new Promise(r => setTimeout(r, 10));
      }
      const rowCount = Array.from(document.querySelectorAll('section button')).filter(b => b.className.includes('h-[34px]')).length;
      return { ok: rowsAt >= 0, rowsAt, detailAt, rowCount };
    })()`);

    return {
      tabSwitch: switchTimes,
      opened,
      tabsInfo,
      logMs,
    };
  } finally {
    try {
      cdp.close();
    } catch {}
    app.kill();
  }
}

function listSourceFiles(project, count) {
  const res = spawnSync("git", ["-C", project, "ls-files", "src/*.tsx", "src/**/*.tsx", "src/**/*.ts"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (res.status !== 0) return [];
  const out = [];
  const seen = new Set();
  for (const f of (res.stdout || "").split(/\r?\n/)) {
    const rel = f.trim();
    if (!rel || seen.has(rel) || rel.endsWith(".test.tsx") || rel.endsWith(".test.ts") || rel.endsWith(".d.ts")) continue;
    seen.add(rel);
    const abs = path.join(project, rel);
    try {
      const st = fs.statSync(abs);
      if (st.size < 3000 || st.size > 25000) continue;
      out.push({ rel, size: st.size });
    } catch {}
  }
  out.sort((a, b) => b.size - a.size);
  return out.slice(0, count).map((o) => o.rel);
}

async function main() {
  const exe = path.resolve(here, "..", "..", "src-tauri", "target", "release", "balsa.exe");
  if (!fs.existsSync(exe)) throw new Error(`release binary not found: ${exe}; run npm run app:build first`);

  const cold = await measureColdStart();
  const mainRes = await measureEmptyAndProject();
  const interact = await measureTabsAndGitLog();

  const emptyWs = mainRes.empty.map((s) => s.totals.ws);
  const emptyPrivWs = mainRes.empty.map((s) => s.totals.privateWs);
  const emptyPriv = mainRes.empty.map((s) => s.totals.private);
  const projWs = mainRes.project.map((s) => s.totals.ws);
  const projPrivWs = mainRes.project.map((s) => s.totals.privateWs);
  const projPriv = mainRes.project.map((s) => s.totals.private);

  const report = {
    generatedAt: new Date().toISOString(),
    exe: exe,
    exeVersion: JSON.parse(fs.readFileSync(path.resolve(here, "..", "..", "package.json"), "utf8")).version,
    machine: {
      cpu: os.cpus()[0]?.model,
      logicalCpus: os.cpus().length,
      totalMemGB: Math.round(os.totalmem() / 1073741824 * 10) / 10,
      platform: `${os.platform()} ${os.release()}`,
    },
    project: mainRes.projectSize,
    coldStartMs: cold.map((r) => r.elapsedMs),
    coldStartMedianMs: Math.round(median(cold.map((r) => r.elapsedMs))),
    emptyWorkbenchMB: {
      workingSet: emptyWs.map(MB),
      medianWorkingSet: MB(median(emptyWs)),
      privateWorkingSet: emptyPrivWs.map(MB),
      medianPrivateWorkingSet: MB(median(emptyPrivWs)),
      privateBytes: emptyPriv.map(MB),
      medianPrivateBytes: MB(median(emptyPriv)),
      sample: mainRes.empty[mainRes.empty.length - 1],
    },
    projectOpen: {
      openToHeaderMs: mainRes.openInfo.openToHeaderMs,
      tscSettleMs: mainRes.tscMs,
      statusText: mainRes.statusText,
    },
    normalProjectMB: {
      workingSet: projWs.map(MB),
      medianWorkingSet: MB(median(projWs)),
      privateWorkingSet: projPrivWs.map(MB),
      medianPrivateWorkingSet: MB(median(projPrivWs)),
      privateBytes: projPriv.map(MB),
      medianPrivateBytes: MB(median(projPriv)),
      afterIdleMB: {
        workingSet: MB(mainRes.afterIdle.totals.ws),
        privateWorkingSet: MB(mainRes.afterIdle.totals.privateWs),
        privateBytes: MB(mainRes.afterIdle.totals.private),
      },
      sample: mainRes.project[mainRes.project.length - 1],
      afterIdleSample: mainRes.afterIdle,
    },
    idleCpu: mainRes.cpuSummary,
    tabSwitch: {
      count: interact.tabSwitch.length,
      avgMs: interact.tabSwitch.length ? Math.round(interact.tabSwitch.reduce((a, b) => a + b, 0) / interact.tabSwitch.length) : null,
      medianMs: interact.tabSwitch.length ? Math.round(median(interact.tabSwitch)) : null,
      maxMs: interact.tabSwitch.length ? Math.round(Math.max(...interact.tabSwitch)) : null,
      all: interact.tabSwitch.map((n) => Math.round(n)),
      opened: interact.opened,
      openAvgMs: interact.opened.length ? Math.round(interact.opened.reduce((a, b) => a + b.ms, 0) / interact.opened.length) : null,
    },
    gitLog: interact.logMs,
    resident: {
      nodeCount: mainRes.afterIdle.totals.nodeCount,
      balsaCount: mainRes.afterIdle.totals.balsaCount,
      webviewBrowserCount: mainRes.afterIdle.totals.webviewBrowserCount,
      webviewRendererCount: mainRes.afterIdle.totals.webviewRendererCount,
      processCount: mainRes.afterIdle.totals.count,
      processes: mainRes.afterIdle.procs.map((p) => ({ name: p.name, type: p.type, wsMB: MB(p.ws), privateMB: MB(p.private) })),
    },
  };
  const outFile = path.join(os.tmpdir(), "balsa-perf", "baseline-result.json");
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
