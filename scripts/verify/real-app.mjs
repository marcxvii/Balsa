// Real-app regression check for Phase 0.6 fixes: launches the Release executable on an
// isolated hidden desktop (real Rust backend, real filesystem + git), drives the WebView
// through CDP, and verifies file-tree Ctrl+C/Ctrl+V and git commit panel auto refresh.
//
// Build prerequisite (separate identifier so it never collides with an installed Balsa):
//   TAURI_CONFIG='{"identifier":"com.balsa.workbench.verify"}' cargo build --release --manifest-path src-tauri/Cargo.toml
// Run:
//   node --experimental-websocket scripts/verify/real-app.mjs
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { connectCdp, sleep } from "../perf/cdp.mjs";
import { git, makeTempDir, writeFiles } from "./fixtures.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const EXE = path.join(repoRoot, "src-tauri", "target", "release", "balsa.exe");
const LAUNCHER = path.join(repoRoot, "scripts", "perf", "isolated_launch.py");
const PROCSTATS = path.join(repoRoot, "scripts", "perf", "procstats.ps1");
const PORT = 9355;
const PYTHON = process.platform === "win32" ? "python" : "python3";

const results = [];
function check(name, cond, detail = "") {
  results.push({ name, pass: !!cond, detail });
  console.log(`[${cond ? "PASS" : "FAIL"}] ${name}${detail ? ` — ${detail}` : ""}`);
  return !!cond;
}

function makeRepo() {
  const dir = path.join(os.tmpdir(), `balsa-real-verify-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Balsa Tester"]);
  git(dir, ["config", "user.email", "tester@example.com"]);
  writeFiles(dir, {
    "src/a.ts": "export const a = 1;\n",
    "src/b.ts": "export const b = 2;\n",
    "docs/readme.md": "# Docs\n",
  });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "initial"]);
  return dir;
}

class RealApp {
  constructor(repoDir) {
    this.repoDir = repoDir;
    this.profile = path.join(os.tmpdir(), `balsa-real-profile-${process.pid}-${Date.now()}`);
    fs.mkdirSync(this.profile, { recursive: true });
    this.pid = null;
    this.helper = null;
  }

  async launch() {
    const env = { ...process.env, WEBVIEW2_USER_DATA_FOLDER: this.profile };
    this.helper = spawn(
      PYTHON,
      [LAUNCHER, EXE, "--desktop", "BalsaVerifyDesk", "--port", String(PORT), "--workdir", this.profile],
      { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    let out = "";
    let err = "";
    this.helper.stderr.on("data", (d) => (err += d.toString()));
    const pid = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`launch timeout: ${out} ${err}`)), 20000);
      this.helper.stdout.on("data", (d) => {
        out += d.toString();
        const m = out.match(/LAUNCHED pid=(\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      this.helper.on("exit", (code) => {
        clearTimeout(timer);
        if (!this.pid) reject(new Error(`launcher exited ${code}: ${out} ${err}`));
      });
    });
    this.pid = pid;
    return pid;
  }

  async connect() {
    let lastErr;
    for (let i = 0; i < 150; i++) {
      try {
        return await connectCdp(PORT);
      } catch (e) {
        lastErr = e;
        await sleep(100);
      }
    }
    throw lastErr;
  }

  kill() {
    if (this.pid) {
      spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          PROCSTATS,
          "-BalsaPid",
          String(this.pid),
          "-ProfileDir",
          this.profile,
          "-Kill",
        ],
        { encoding: "utf8", windowsHide: true },
      );
    }
    if (this.helper && !this.helper.killed) this.helper.kill();
    this.pid = null;
    try {
      fs.rmSync(this.profile, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

async function main() {
  if (!fs.existsSync(EXE)) throw new Error(`missing exe: ${EXE}`);
  // Safety: only run a build whose identifier was overridden for verification; launching a
  // production-identifier exe would collide with the user's running Balsa (single instance).
  if (!fs.readFileSync(EXE).includes(Buffer.from("com.balsa.workbench.verify"))) {
    console.error(
      `Refusing to launch ${EXE}: it is not the verify-identifier build.\n` +
        `Build it first with:\n` +
        `  TAURI_CONFIG='{"identifier":"com.balsa.workbench.verify"}' cargo build --release --features tauri/custom-protocol --manifest-path src-tauri/Cargo.toml`,
    );
    process.exit(2);
  }
  const repoDir = makeRepo();
  const app = new RealApp(repoDir);
  let cdp;
  try {
    await app.launch();
    cdp = await app.connect();
    await cdp.waitFor(`document.body.innerText.includes('打开本地项目文件夹')`, { timeoutMs: 30000, label: "welcome" });
    // Disable tsc auto-check so the verification focuses on file tree + git panel behavior.
    await cdp.evaluate(
      `localStorage.setItem('balsa.settings', JSON.stringify({ ...JSON.parse(localStorage.getItem('balsa.settings') || '{}'), tsAuto: false })); true`,
    );
    await cdp.send("Page.reload", { ignoreCache: false });
    await sleep(700);
    await cdp.waitFor(`document.body.innerText.includes('打开本地项目文件夹')`, { timeoutMs: 30000, label: "welcome after seed" });

    const opened = await cdp.evaluate(`(() => {
      const input = Array.from(document.querySelectorAll('input')).find((i) => (i.placeholder || '').includes('粘贴项目路径'));
      if (!input) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, ${JSON.stringify(repoDir)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.closest('form').querySelector('button[type=submit]').click();
      return true;
    })()`);
    check("真实应用打开项目", opened);
    await cdp.waitFor(
      `Array.from(document.querySelectorAll('header button')).some((b) => (b.textContent || '').includes(${JSON.stringify(path.basename(repoDir))}))`,
      { timeoutMs: 30000, label: "project header" },
    );
    await cdp.waitFor(`!!document.querySelector('button[title="src"]')`, { timeoutMs: 15000, label: "file tree" });

    const rectOf = async (expr) =>
      cdp.evaluate(`(() => {
        const el = ${expr};
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return null;
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);

    const realClick = async (expr, button = "left") => {
      const r = await rectOf(expr);
      if (!r) throw new Error(`click target not found: ${expr}`);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: r.x, y: r.y });
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: r.x, y: r.y, button, clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: r.x, y: r.y, button, clickCount: 1 });
      await sleep(120);
    };

    if (process.argv.includes("--discard-all")) {
      const rollback = `Array.from(document.querySelectorAll('aside button')).find(b => b.textContent === '全部回滚')`;
      const dialog = `document.querySelector('[role="dialog"]')`;
      await realClick(`document.querySelector('button[title^="提交 (Alt+2)"]')`);
      await cdp.waitFor(`!!(${rollback})?.disabled`);
      writeFiles(repoDir, { "src/a.ts": "modified", "new/新增 文件.ts": "new" });
      await cdp.waitFor(`document.querySelector('aside').innerText.includes('新增 文件.ts')`);
      await realClick(`document.querySelector('aside button[title="从提交中排除该文件"]')`);
      await cdp.waitFor(`!(${rollback}).disabled && !${dialog}`, { label: "ready to discard" });
      await realClick(rollback);
      await cdp.waitFor(`!!${dialog}`, { label: "discard confirmation" });
      await sleep(250);
      const message = await cdp.evaluate(`${dialog}.innerText`);
      check("全部回滚包含未勾选文件并说明删除数量", message.includes("全部 2 个文件") && message.includes("1 个新增或未跟踪文件"));
      await realClick(`${dialog}.querySelector('button')`);
      check("取消保留两个文件的改动", git(repoDir, ["status", "--porcelain"]).split("\n").length === 2);
      await cdp.waitFor(`!(${rollback}).disabled && !${dialog}`, { label: "ready to discard" });
      await realClick(rollback);
      await cdp.waitFor(`!!${dialog}`, { label: "discard confirmation" });
      await sleep(250);
      await realClick(`${dialog}.querySelector('.btn-danger')`);
      await cdp.waitFor(`document.body.innerText.includes('已撤销 2 个文件的更改')`, { timeoutMs: 5000, label: "discard success" });
      check("真实仓库回滚后无改动", git(repoDir, ["status", "--porcelain"]) === "");
      check("干净工作区禁用全部回滚", await cdp.evaluate(`(${rollback}).disabled`));
      process.exitCode = results.some((r) => !r.pass) ? 1 : 0;
      return;
    }

    const keyCombo = async (modifiers, key, code, vk) => {
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        modifiers,
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        modifiers,
        key,
        code,
        windowsVirtualKeyCode: vk,
        nativeVirtualKeyCode: vk,
      });
      await sleep(150);
    };

    // ---------- 1) file tree Ctrl+C / Ctrl+V (real mouse click -> editor focused) ----------
    await realClick(`document.querySelector('button[title="src"]')`);
    await cdp.waitFor(`!!document.querySelector('button[title="src/a.ts"]')`, { timeoutMs: 10000, label: "src expanded" });
    await realClick(`document.querySelector('button[title="src/a.ts"]')`);
    await cdp.waitFor(`!!document.querySelector('.cm-content')`, { timeoutMs: 15000, label: "editor ready" });
    await sleep(700);
    const editorFocused = await cdp.evaluate(
      `!!document.activeElement && document.activeElement.classList.contains('cm-content')`,
    );
    check("点击文件后编辑器获得焦点（真实场景）", editorFocused);

    await keyCombo(2, "c", "KeyC", 67);
    await sleep(400);
    const copyToast = await cdp.evaluate(`document.body.innerText.includes('已复制 a.ts')`);
    check("编辑器聚焦时 Ctrl+C 复制文件树选中文件", copyToast);

    await realClick(`document.querySelector('button[title="docs"]')`);
    await sleep(300);
    await keyCombo(2, "v", "KeyV", 86);
    await sleep(700);
    const pasteToastNow = await cdp.evaluate(`(document.querySelector('.fixed.bottom-9') || {}).innerText || ''`);
    let pasted = false;
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(path.join(repoDir, "docs", "a.ts"))) {
        pasted = true;
        break;
      }
      await sleep(150);
    }
    check("选中目录后 Ctrl+V 粘贴生成 docs/a.ts", pasted && fs.readFileSync(path.join(repoDir, "docs", "a.ts"), "utf8").includes("export const a = 1"), pasteToastNow);
    const pasteToast = await cdp.evaluate(`document.body.innerText.includes('已粘贴为 docs/a.ts')`);
    check("粘贴成功提示（真实后端 copy_path）", pasteToast);
    // The copy must also be on the real Windows clipboard as CF_HDROP so Explorer/other apps can paste it.
    // (Read it before 1b overwrites the clipboard with external files.)
    const clipCheck = spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "Add-Type -AssemblyName System.Windows.Forms; $d=[System.Windows.Forms.Clipboard]::GetFileDropList(); if($d){ $d -join '|' }",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const clipText = (clipCheck.stdout || "").trim();
    check(
      "复制写入真实 Windows 系统剪贴板（CF_HDROP）",
      clipText.toLowerCase().replace(/\\/g, "/").endsWith("src/a.ts"),
      clipText,
    );
    // docs was expanded by pasteInto already; only click it if docs/a.ts is not visible yet.
    if (!(await cdp.evaluate(`!!document.querySelector('button[title="docs/a.ts"]')`))) {
      await realClick(`document.querySelector('button[title="docs"]')`);
      await sleep(300);
    }
    check(
      "粘贴后文件树刷新显示 docs/a.ts",
      await cdp.waitFor(`!!document.querySelector('button[title="docs/a.ts"]')`, { timeoutMs: 8000, label: "docs/a.ts in tree" })
        .then(() => true)
        .catch(() => false),
    );
    if (await cdp.evaluate(`!!document.querySelector('button[title="docs/a.ts"]')`)) {
      await realClick(`document.querySelector('button[title="docs"]')`);
      await sleep(300);
    }
    // ---------- 1b) paste external file/folder from the real Windows clipboard ----------
    const extDir = path.join(os.tmpdir(), `balsa-real-ext-${process.pid}-${Date.now()}`);
    fs.mkdirSync(path.join(extDir, "ext-pkg", "nested"), { recursive: true });
    fs.writeFileSync(path.join(extDir, "ext-note.ts"), "export const ext = 1;\n");
    fs.writeFileSync(path.join(extDir, "ext-pkg", "nested", "deep.ts"), "export const deep = 2;\n");
    spawnSync(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Clipboard]::SetFileDropList([System.Collections.Specialized.StringCollection]@('${path.join(extDir, "ext-note.ts")}','${path.join(extDir, "ext-pkg")}'))`,
      ],
      { encoding: "utf8", windowsHide: true },
    );
    await realClick(`document.querySelector('button[title="src"]')`, "right");
    await sleep(500);
    const pasteEnabled = await cdp.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('button')).filter((b) => (b.textContent || '').includes('粘贴'));
      return btns.length > 0 && btns.every((b) => !b.disabled);
    })()`);
    check("系统剪贴板有外部文件时右键粘贴可用", pasteEnabled);
    await realClick(`Array.from(document.querySelectorAll('button')).find((b) => (b.textContent || '').includes('粘贴'))`);
    let externalPasted = false;
    for (let i = 0; i < 40; i++) {
      if (
        fs.existsSync(path.join(repoDir, "src", "ext-note.ts")) &&
        fs.existsSync(path.join(repoDir, "src", "ext-pkg", "nested", "deep.ts"))
      ) {
        externalPasted = true;
        break;
      }
      await sleep(150);
    }
    check(
      "粘贴系统剪贴板外部文件与文件夹（真实 copy_abs_path）",
      externalPasted &&
        fs.readFileSync(path.join(repoDir, "src", "ext-note.ts"), "utf8").includes("export const ext = 1;") &&
        fs.readFileSync(path.join(repoDir, "src", "ext-pkg", "nested", "deep.ts"), "utf8").includes("export const deep = 2;"),
    );
    // clean up the untracked files so the git panel check below starts from a clean tree
    fs.rmSync(path.join(repoDir, "src", "ext-note.ts"), { force: true });
    fs.rmSync(path.join(repoDir, "src", "ext-pkg"), { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
    fs.rmSync(path.join(repoDir, "docs", "a.ts"), { force: true });
    await realClick(`document.querySelector('button[title="刷新文件树"]')`);
    await sleep(400);

    // ---------- 2) git commit panel auto refresh after editing + saving ----------
    // docs/a.ts was already removed in the cleanup above; make sure the working tree starts clean.
    await realClick(`document.querySelector('button[title^="提交 (Alt+2)"]')`);
    await cdp.waitFor(`document.body.innerText.includes('没有待提交的更改')`, { timeoutMs: 15000, label: "git clean" });
    check("打开 Git 待提交面板初始显示干净", true);

    // Focus the still-open src/a.ts editor and type (autosave path), without touching any refresh button.
    await realClick(`document.querySelector('.cm-content')`);
    await sleep(200);
    await cdp.send("Input.insertText", { text: "\nexport const edited = true;" });
    await sleep(400);
    const editedInEditor = await cdp.evaluate(`document.querySelector('.cm-content').innerText.includes('edited = true')`);
    check("真实编辑器输入生效", editedInEditor);

    let savedOnDisk = false;
    for (let i = 0; i < 40; i++) {
      if (fs.readFileSync(path.join(repoDir, "src", "a.ts"), "utf8").includes("edited = true")) {
        savedOnDisk = true;
        break;
      }
      await sleep(200);
    }
    check("编辑后自动保存落盘", savedOnDisk);

    // Undo / redo via real key events: Ctrl+Z then Ctrl+Shift+Z restores the edit.
    await keyCombo(2, "z", "KeyZ", 90);
    await sleep(300);
    const undone = await cdp.evaluate(`!document.querySelector('.cm-content').innerText.includes('edited = true')`);
    check("编辑器 Ctrl+Z 真实键撤销", undone);
    await keyCombo(2 | 8, "Z", "KeyZ", 90);
    await sleep(300);
    const redone = await cdp.evaluate(`document.querySelector('.cm-content').innerText.includes('edited = true')`);
    check("编辑器 Ctrl+Shift+Z 真实键重做", redone);

    let gitRefreshed = false;
    for (let i = 0; i < 50; i++) {
      const text = await cdp.evaluate(`document.querySelector('aside') ? document.querySelector('aside').innerText : ''`);
      if (text.includes("更改 1 个文件") && text.includes("a.ts")) {
        gitRefreshed = true;
        break;
      }
      await sleep(200);
    }
    const panelText = await cdp.evaluate(`document.querySelector('aside') ? document.querySelector('aside').innerText.replace(/\\s+/g, ' ').slice(0, 240) : ''`);
    check("保存后待提交面板无需手动刷新自动列出 a.ts", gitRefreshed, panelText);

    // ---------- 3) git panel file context menu has open-in-explorer (not invoked) ----------
    const rowRect = await cdp.evaluate(`(() => {
      const aside = document.querySelector('aside');
      if (!aside) return null;
      const row = Array.from(aside.querySelectorAll('div[title]')).find((d) => (d.getAttribute('title') || '').startsWith('src/a.ts\\n'));
      if (!row) return null;
      const r = row.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    if (rowRect) {
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: rowRect.x, y: rowRect.y, button: "right", clickCount: 1 });
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rowRect.x, y: rowRect.y, button: "right", clickCount: 1 });
      await sleep(300);
      const menuText = await cdp.evaluate(`document.body.innerText`);
      check("Git 待提交文件右键菜单含从资源管理器打开", menuText.includes("从资源管理器打开") && menuText.includes("回滚更改"));
    } else {
      check("Git 待提交文件右键菜单含从资源管理器打开", false, "changed file row not found");
    }

    const failed = results.filter((x) => !x.pass);
    console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`);
    if (failed.length) for (const f of failed) console.log(`  FAILED: ${f.name}${f.detail ? ` — ${f.detail}` : ""}`);
    process.exitCode = failed.length ? 1 : 0;
  } finally {
    try {
      cdp?.close();
    } catch {
      // ignore
    }
    app.kill();
    try {
      fs.rmSync(repoDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
