// Reusable headless verification harness: real Vite frontend + headless Chrome + Node mock backend.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockBackend, pageInitScript } from "./mock-backend.mjs";

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const chromeHelper = path.join(homedir(), ".agents", "tools", "background-chrome", "node_modules", "playwright-core");
const { chromium } = require(chromeHelper);

export const PORT = 1421;
export const BASE_URL = `http://localhost:${PORT}`;

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Vite dev server did not become ready at ${url}`);
}

export async function startVite() {
  try {
    const res = await fetch(BASE_URL);
    if (res.ok) return { stop: async () => {} };
  } catch {
    // start a new one
  }
  const child = spawn(process.execPath, [path.join(rootDir, "node_modules", "vite", "bin", "vite.js"), "--port", String(PORT), "--strictPort"], {
    cwd: rootDir,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let log = "";
  child.stdout.on("data", (d) => (log += d.toString()));
  child.stderr.on("data", (d) => (log += d.toString()));
  try {
    await waitForServer(BASE_URL);
  } catch (e) {
    child.kill();
    throw new Error(`${e.message}\n--- vite output ---\n${log}`);
  }
  return {
    stop: async () => {
      child.kill();
      await new Promise((r) => setTimeout(r, 300));
    },
  };
}

export async function launchApp(root, { viewport = { width: 1440, height: 900 } } = {}) {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  const backend = new MockBackend({ root, page });
  await page.exposeFunction("__balsaInvoke", (cmd, args) => backend.handle(cmd, args));
  await page.addInitScript(pageInitScript);
  const consoleErrors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`${msg.text()} ${msg.location()?.url ?? ""}`.trim());
  });
  page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
  await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("text=打开本地项目文件夹", { timeout: 15000 });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("text=打开本地项目文件夹", { timeout: 15000 });

  return { browser, context, page, backend, consoleErrors };
}

export async function openProject(page, root) {
  const input = page.locator('input[placeholder*="粘贴项目路径"]');
  await input.fill(root);
  await page.locator('form button[type="submit"]').click();
  await page.waitForSelector('button[title*="设置"]', { timeout: 15000 });
  await page.waitForSelector("text=资源管理器", { timeout: 15000 });
}

export async function waitIdle(page, ms = 400) {
  await page.waitForTimeout(ms);
}

export async function closeCurrentProject(page) {
  await page.locator('header button[title]:has(span.truncate.font-medium)').first().click();
  await page.waitForSelector('button:has-text("关闭项目")', { timeout: 5000 });
  await page.locator('button:has-text("关闭项目")').click();
  const confirm = page.locator('[role="dialog"]');
  if (await confirm.count()) {
    await confirm.locator('button:has-text("关闭项目")').click();
  }
  await page.waitForSelector('input[placeholder*="粘贴项目路径"]', { timeout: 8000 });
}

export async function waitForText(page, text, timeout = 8000) {
  await page.waitForSelector(`text=${text}`, { timeout });
}

export async function waitGone(page, selector, timeout = 8000) {
  await page.waitForFunction((sel) => !document.querySelector(sel), selector, { timeout });
}

export function results() {
  const items = [];
  return {
    check(name, cond, detail = "") {
      items.push({ name, pass: !!cond, detail });
      const mark = cond ? "PASS" : "FAIL";
      console.log(`[${mark}] ${name}${detail ? ` — ${detail}` : ""}`);
      return !!cond;
    },
    summary() {
      const failed = items.filter((i) => !i.pass);
      console.log(`\n=== ${items.length - failed.length}/${items.length} passed ===`);
      if (failed.length) {
        for (const f of failed) console.log(`  FAILED: ${f.name}${f.detail ? ` — ${f.detail}` : ""}`);
      }
      return failed.length === 0;
    },
    items,
  };
}
