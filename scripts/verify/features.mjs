// Phase 0 verification 3: tsc diagnostics + problems panel, external change hot refresh,
// Umi missing src/.umi prompt, monorepo multi-package scripts + PM detection.
import fs from "node:fs";
import path from "node:path";
import { closeCurrentProject, launchApp, openProject, results, startVite, waitForText, waitIdle } from "./harness.mjs";
import { git, makeTempDir, writeFiles } from "./fixtures.mjs";

const r = results();
let vite;
let workDir;

function tscResult(root, diagnostics, extra = {}) {
  const raw = diagnostics
    .map((d) => `${d.file}(${d.line},${d.column}): ${d.severity} ${d.code}: ${d.message}`)
    .join("\n");
  return {
    status: diagnostics.some((d) => d.severity === "error") ? "errors" : "ok",
    tsc_kind: "local",
    tsc_path: path.join(root, "node_modules", ".bin", "tsc"),
    diagnostics,
    raw_output: raw,
    exit_code: diagnostics.some((d) => d.severity === "error") ? 1 : 0,
    duration_ms: 88,
    umi: { is_umi: false, framework: null, has_src_umi: false, setup_command: null },
    ...extra,
  };
}

async function main() {
  vite = await startVite();
  workDir = makeTempDir("features");
  const root = path.join(workDir, "mono");
  fs.mkdirSync(root, { recursive: true });
  writeFiles(root, {
    "package.json": JSON.stringify(
      {
        name: "mono-root",
        version: "1.0.0",
        scripts: { dev: "vite", build: "vite build", lint: "eslint ." },
      },
      null,
      2,
    ),
    "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
    "packages/web/package.json": JSON.stringify(
      {
        name: "web-app",
        version: "0.1.0",
        scripts: { dev: "vite", test: "vitest run" },
      },
      null,
      2,
    ),
    "packages/web/yarn.lock": "# yarn\n",
    "packages/admin/package.json": JSON.stringify(
      {
        name: "admin-app",
        version: "0.2.0",
        scripts: { start: "node server.js" },
      },
      null,
      2,
    ),
    "packages/admin/package-lock.json": "{}\n",
    "src/main.ts": "export const value: number = 1;\nexport const broken: number = 'oops';\n",
    "src/other.ts": "export const other = 2;\n",
    "README.md": "# Mono\n",
  });
  const umiRoot = path.join(workDir, "umi-app");
  writeFiles(umiRoot, {
    "package.json": JSON.stringify(
      {
        name: "umi-app",
        dependencies: { "@umijs/max": "^4.0.0" },
      },
      null,
      2,
    ),
    ".umirc.ts": "export default {};\n",
  });

  const { browser, page, backend, consoleErrors } = await launchApp(root);
  try {
    // configure tsc handler: reports the broken line in src/main.ts + one warning
    backend.setTscHandler(async (args) => {
      return tscResult(args.root, [
        { file: "src/main.ts", line: 2, column: 14, severity: "error", code: "TS2322", message: "Type 'string' is not assignable to type 'number'." },
        { file: "src/other.ts", line: 1, column: 1, severity: "warning", code: "TS6133", message: "'other' is declared but its value is never read." },
      ]);
    });

    await openProject(page, root);
    await waitIdle(page, 1000);

    // --- tsc status bar + problems panel ---
    r.check("状态栏显示 TS 1 错误 · 1 警告", (await page.locator("footer").innerText()).includes("TS 1 错误 · 1 警告"));
    await page.locator('button[title="打开问题面板"]').click();
    await waitForText(page, "TypeScript 检查发现 1 个错误");
    await waitIdle(page, 400);
    const panelText = await page.locator("section").last().innerText();
    r.check("问题面板显示分组文件与消息", panelText.includes("src/main.ts") && panelText.includes("Type 'string' is not assignable") && panelText.includes("TS2322"));
    r.check("问题面板显示警告条数", panelText.includes("错误 1") && panelText.includes("警告 1"));

    // filter by severity: hide warnings
    await page.locator('button:has-text("警告 1")').click();
    await waitIdle(page, 200);
    r.check("隐藏警告后问题列表只剩错误", (await page.locator("section").last().innerText()).includes("显示 1 条"));
    await page.locator('button:has-text("警告 1")').click();
    await waitIdle(page, 200);
    r.check("恢复警告后显示 2 条", (await page.locator("section").last().innerText()).includes("显示 2 条"));

    // jump from problem to editor
    await page.locator('section button[title*="src/main.ts:2:14"]').click();
    await waitIdle(page, 600);
    r.check("点击问题打开文件并跳转", (await page.locator('div[title="src/main.ts"]').count()) > 0);
    const cursorText = await page.locator("footer").innerText();
    r.check("状态栏光标定位到问题行", /行 2, 列 14/.test(cursorText), cursorText.replace(/\n/g, " "));
    // editor shows lint marker
    const lintCount = await page.locator(".cm-lintRange-error, .cm-lint-marker-error").count();
    r.check("编辑器显示 tsc 波浪线标记", lintCount > 0, `lint=${lintCount}`);

    // save triggers debounced re-check (mock checks call count)
    await page.locator(".cm-content").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" // edit");
    await page.keyboard.press("Control+s");
    await waitForText(page, "已保存 main.ts", 8000);
    await waitIdle(page, 3200);
    const tscCalls = backend.calls.filter((c) => c.cmd === "tsc_check").length;
    r.check("保存后防抖自动重新执行 tsc", tscCalls >= 2, `tsc_check calls=${tscCalls}`);

    // --- Umi prompt ---
    backend.setTscHandler(async (args) => ({
      status: "ok",
      tsc_kind: "local",
      tsc_path: path.join(args.root, "node_modules", ".bin", "tsc"),
      diagnostics: [],
      raw_output: "",
      exit_code: 0,
      duration_ms: 40,
      umi: {
        is_umi: true,
        framework: "max",
        has_src_umi: false,
        setup_command: "pnpm exec max setup",
      },
    }));
    await closeCurrentProject(page);
    await openProject(page, umiRoot);
    await waitIdle(page, 1000);
    await page.locator('button[title="打开问题面板"]').click();
    await waitIdle(page, 500);
    const umiText = await page.locator("section").last().innerText();
    r.check("Umi 项目缺少 src/.umi 显示提示横幅", umiText.includes("检测到 Umi 项目") && umiText.includes("缺少 src/.umi"));
    r.check("Umi 横幅提供一键 setup 命令", umiText.includes("在终端运行 setup"));
    await page.locator('button:has-text("在终端运行 setup")').click();
    await waitIdle(page, 900);
    const ptyCalls = backend.calls.filter((c) => c.cmd === "pty_create").length;
    const ptyWrites = backend.calls.filter((c) => c.cmd === "pty_write").map((c) => c.args.data);
    r.check("点击 setup 在终端中创建会话并执行命令", ptyCalls >= 1 && ptyWrites.some((d) => d.includes("pnpm exec max setup")), JSON.stringify(ptyWrites.slice(0, 3)));

    // --- monorepo scripts & PM detection ---
    await closeCurrentProject(page);
    await openProject(page, root);
    await waitIdle(page, 900);
    await page.locator('button[title="脚本运行 (Alt+4)"]').click();
    await waitIdle(page, 500);
    const scriptsText = await page.locator("aside").first().innerText();
    r.check("monorepo 扫描到 3 个 package", scriptsText.includes("mono-root") && scriptsText.includes("web-app") && scriptsText.includes("admin-app"));
    const scanned = await backend.dispatch("scan_packages", { root });
    const byName = Object.fromEntries(scanned.map((p) => [p.name, p]));
    r.check("根包按根 lockfile 识别 pnpm", byName["mono-root"].package_manager === "pnpm" && byName["mono-root"].pm_source === "lockfile");
    r.check("web 子包按自身 yarn.lock 识别 yarn", byName["web-app"].package_manager === "yarn" && byName["web-app"].pm_source === "lockfile");
    r.check("admin 子包按自身 package-lock.json 识别 npm", byName["admin-app"].package_manager === "npm" && byName["admin-app"].pm_source === "lockfile");
    r.check("脚本显示命令与运行按钮", scriptsText.includes("vite build") && scriptsText.includes("vitest run"));

    // manual PM override in UI
    const selects = page.locator("aside select");
    r.check("每个包显示包管理器下拉", (await selects.count()) === 3, `count=${await selects.count()}`);
    await selects.nth(1).selectOption("yarn");
    await waitIdle(page, 300);
    const scriptsText2 = await page.locator("aside").first().innerText();
    r.check("手动覆盖包管理器显示手动覆盖", scriptsText2.includes("手动覆盖"));
    // run script via play button -> terminal command uses overridden pm
    await page.locator('button[title^="运行 yarn run"]').first().click();
    await waitIdle(page, 1200);
    const writes = backend.calls.filter((c) => c.cmd === "pty_write").map((c) => c.args.data);
    r.check("覆盖后运行脚本使用 yarn run", writes.some((d) => d.includes("yarn run")), JSON.stringify(writes.slice(-4)));

    // --- external change hot refresh ---
    // open src/other.ts in editor (markdown defaults to preview, so use a ts file)
    await page.locator('button[title="项目 (Alt+1)"]').click();
    await waitIdle(page, 300);
    await page.locator('button[title="src"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="src/other.ts"]').click();
    await waitIdle(page, 600);
    r.check("打开 src/other.ts 显示内容", (await page.locator(".cm-content").innerText()).includes("export const other = 2;"));
    // external edit while not dirty -> auto hot refresh
    writeFiles(root, { "src/other.ts": "export const other = 3;\n" });
    await backend.emitEvent("fs-changed", { paths: [path.join(root, "src/other.ts")], git: false });
    await waitIdle(page, 700);
    r.check("外部修改未编辑文件自动热刷新", (await page.locator(".cm-content").innerText()).includes("export const other = 3;"));
    // external edit while dirty -> disk always wins: auto-refresh, no prompt banner
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" // local edit");
    await waitIdle(page, 300);
    writeFiles(root, { "src/other.ts": "export const other = 4;\n" });
    await backend.emitEvent("fs-changed", { paths: [path.join(root, "src/other.ts")], git: false });
    await waitIdle(page, 700);
    const bannerText = await page.locator("main").innerText();
    r.check("外部修改已编辑文件自动刷新到磁盘最新版", (await page.locator(".cm-content").innerText()).includes("export const other = 4;") && !(await page.locator(".cm-content").innerText()).includes("local edit"));
    r.check("外部修改不再显示冲突提示条", !bannerText.includes("该文件已在磁盘上被修改") && !bannerText.includes("载入磁盘版本") && !bannerText.includes("强制覆盖保存"));

    // save conflict: external write changes mtime; autosave suppression + Ctrl+S must sync to disk silently
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" // mine");
    await waitIdle(page, 200);
    // external write WITHOUT watcher event to force save-time mtime check
    writeFiles(root, { "src/other.ts": "export const other = 5;\n" });
    await page.keyboard.press("Control+s");
    await waitIdle(page, 1400);
    const afterSaveText = await page.locator("main").innerText();
    r.check("保存遇外部修改自动刷新到磁盘最新版且不覆盖磁盘", (await page.locator(".cm-content").innerText()).includes("export const other = 5;") && fs.readFileSync(path.join(root, "src/other.ts"), "utf8") === "export const other = 5;\n");
    r.check("保存冲突不再弹提示条或错误 toast", !afterSaveText.includes("文件冲突：") && !afterSaveText.includes("该文件已在磁盘上被修改"));

    // --- saving a file in the editor refreshes git working-tree status without .git events ---
    await closeCurrentProject(page);
    const repoDir = path.join(workDir, "gitrepo");
    fs.mkdirSync(repoDir, { recursive: true });
    writeFiles(repoDir, { "src/other.ts": "export const other = 1;\n" });
    git(repoDir, ["init", "-b", "main"]);
    git(repoDir, ["config", "user.name", "Balsa Tester"]);
    git(repoDir, ["config", "user.email", "tester@example.com"]);
    git(repoDir, ["add", "-A"]);
    git(repoDir, ["commit", "-m", "initial"]);
    await openProject(page, repoDir);
    await waitIdle(page, 900);
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitIdle(page, 500);
    r.check("干净仓库无待提交文件", (await page.locator("text=没有待提交的更改").count()) > 0);
    await page.locator('button[title="项目 (Alt+1)"]').click();
    await waitIdle(page, 300);
    await page.locator('button[title="src"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="src/other.ts"]').click();
    await waitIdle(page, 600);
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\nexport const changed = 2;");
    await waitIdle(page, 2200); // auto-save debounce
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitIdle(page, 900);
    const gitPanelAfterSave = await page.locator("aside").first().innerText();
    r.check("保存文件后待提交面板自动刷新并列出修改文件", gitPanelAfterSave.includes("更改 1 个文件") && gitPanelAfterSave.includes("other.ts"), gitPanelAfterSave.replace(/\s+/g, " ").slice(0, 160));
    // external edit + fs-changed event with git:false must also refresh working-tree status
    writeFiles(repoDir, { "src/other.ts": "export const other = 99;\n" });
    await backend.emitEvent("fs-changed", { paths: [path.join(repoDir, "src/other.ts")], git: false });
    await waitIdle(page, 900);
    r.check("工作区文件变更事件也刷新 Git 待提交面板", (await page.locator("aside").first().innerText()).includes("other.ts"));

    r.check("无控制台错误", consoleErrors.filter((e) => !e.includes("favicon")).length === 0, consoleErrors.filter((e) => !e.includes("favicon")).slice(0, 3).join(" | "));
  } finally {
    await browser.close();
    await vite.stop();
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
  const ok = r.summary();
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
