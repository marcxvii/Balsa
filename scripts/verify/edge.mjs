// Phase 0.7 verification: Git edge cases + remaining UI boundary paths.
// Covers: detached HEAD checkout & prompts, discard-changes close-tab confirm,
// tsc manual cancel/refresh, Markdown external hot refresh, empty repo,
// no-upstream push/pull, partial commit of rename/delete, binary diff page,
// multi-commit log pagination, tags/remote branches in graph, interrupted merge/rebase prompts.
import fs from "node:fs";
import path from "node:path";
import { closeCurrentProject, launchApp, openProject, results, startVite, waitForText, waitIdle } from "./harness.mjs";
import {
  cleanupFixture,
  cloneRemote,
  commitFile,
  git,
  headHash,
  makeGitFixture,
  makeTempDir,
  push,
  readFile,
  writeFiles,
} from "./fixtures.mjs";

const r = results();
let vite;
const tempDirs = [];
const fixtures = [];

async function reopenProject(page, root) {
  const input = page.locator('input[placeholder*="粘贴项目路径"]');
  await input.fill(root);
  await page.locator('form button[type="submit"]').click();
  await page.waitForSelector('button[title*="设置"]', { timeout: 15000 });
  if ((await page.locator("text=资源管理器").count()) === 0) {
    await page.locator('button[title="项目 (Alt+1)"]').click();
  }
  await page.waitForSelector("text=资源管理器", { timeout: 15000 });
}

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

  // ---------- Fixture A: git repo for main edge suite ----------
  const fx = makeGitFixture("edge", {
    "src/app.ts": "export const app = 1;\n",
    "remove-me.txt": "bye\n",
    "rename-me.txt": "rename body\n",
    "keep.txt": "keep\n",
    "docs/guide.md": "# Guide\n\nOriginal alpha paragraph.\n",
  });
  fixtures.push(fx);
  // give it a binary file in a commit
  fs.writeFileSync(path.join(fx.local, "bin.dat"), Buffer.from([0x41, 0x42, 0x00, 0x01, 0x02]));
  git(fx.local, ["add", "-A"]);
  git(fx.local, ["commit", "-m", "add binary file"]);
  push(fx.local);
  const { local, remote } = fx;

  const { browser, page, backend, consoleErrors } = await launchApp(local);
  try {
    // ---------- 1. Empty repo ----------
    const emptyBase = makeTempDir("edge-empty");
    tempDirs.push(emptyBase);
    const emptyRemote = path.join(emptyBase, "origin.git");
    const emptyLocal = path.join(emptyBase, "local");
    fs.mkdirSync(emptyRemote, { recursive: true });
    fs.mkdirSync(emptyLocal, { recursive: true });
    git(emptyRemote, ["init", "--bare", "-b", "main"]);
    git(emptyLocal, ["init", "-b", "main"]);
    git(emptyLocal, ["config", "user.name", "Balsa Tester"]);
    git(emptyLocal, ["config", "user.email", "tester@example.com"]);
    git(emptyLocal, ["remote", "add", "origin", emptyRemote]);
    await openProject(page, emptyLocal);
    await waitIdle(page, 900);
    r.check("空仓库顶栏显示分支 main", (await page.locator('button[title*="当前分支：main"]').count()) > 0);
    // log panel on empty repo should show the empty state, no errors
    await page.locator('button[title="Git 日志（底部工具窗口）"]').click();
    await waitIdle(page, 1000);
    r.check("空仓库日志面板显示没有提交记录", (await page.locator("text=当前分支没有提交记录").count()) > 0);
    await page.locator('button[title="关闭日志"]').click();
    await waitIdle(page, 300);
    // pull on empty repo gives a clear toast instead of raw failure
    await page.locator('button[title*="更新项目"]').click();
    await waitIdle(page, 700);
    r.check("空仓库 Pull 提示尚无提交", (await page.locator(".fixed.bottom-9").innerText()).includes("尚无提交"));
    // commit first file via UI
    writeFiles(emptyLocal, { "first.ts": "export const first = 1;\n" });
    if ((await page.locator('button[title="刷新文件树"]').count()) === 0) {
      await page.locator('button[title="项目 (Alt+1)"]').click();
      await waitIdle(page, 300);
    }
    await page.locator('button[title="刷新文件树"]').click();
    await waitIdle(page, 500);
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitForText(page, "未进行版本管理的文件 1 个文件", 8000);
    await page.locator('textarea[placeholder="提交消息"]').fill("first commit");
    await page.locator('button:has-text("提交 (I)")').click();
    await waitForText(page, "提交成功", 10000);
    await waitIdle(page, 700);
    r.check("空仓库首次提交成功", git(emptyLocal, ["log", "-1", "--pretty=%s"]) === "first commit");
    // push the first commit: no upstream -> push -u origin main
    await page.locator('button[title*="推送…"]').click();
    await waitForText(page, "first commit", 8000).catch(() => {});
    await waitIdle(page, 400);
    const pushDlgOpen = await page.locator('[role="dialog"][aria-label="推送提交"]').count();
    if (pushDlgOpen) {
      await page.locator('button:has-text("推送(P)")').click();
      await waitForText(page, "推送成功", 10000);
      await waitIdle(page, 800);
    }
    r.check("空仓库首次 Push 自动设置上游并成功", git(emptyRemote, ["rev-parse", "refs/heads/main"]) === headHash(emptyLocal));
    r.check("首次 Push 后顶栏显示上游分支", (await page.locator('button[title*="上游分支：origin/main"]').count()) > 0);
    await closeCurrentProject(page);

    // ---------- 2. Detached HEAD, no-upstream, interrupted prompts, edge diff ----------
    await reopenProject(page, local);
    await waitIdle(page, 900);
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitIdle(page, 500);

    // no-upstream branch: create via UI, pull refused, push sets upstream
    await page.locator('button[title*="当前分支：main"]').click();
    await waitForText(page, "新建分支…");
    await page.locator('button:has-text("新建分支…")').first().click();
    await page.locator('input[placeholder*="输入新分支名称"]').fill("feature/no-up");
    await page.locator('button:has-text("创建")').click();
    await waitForText(page, "已创建分支 feature/no-up", 10000);
    await waitIdle(page, 700);
    await page.locator('button[title*="更新项目"]').click();
    await waitIdle(page, 800);
    r.check("未设置上游分支 Pull 提示先 Push", (await page.locator(".fixed.bottom-9").innerText()).includes("未设置上游分支"));
    // push: PushDialog opens with branch feature/no-up; push -u origin feature/no-up
    await page.locator('button[title*="推送…"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="推送提交"]', { timeout: 8000 });
    await waitIdle(page, 400);
    await page.locator('button:has-text("推送(P)")').click();
    await waitForText(page, "推送成功", 10000);
    await waitIdle(page, 800);
    r.check("未设置上游分支推送自动建立 upstream", git(local, ["rev-parse", "--abbrev-ref", "feature/no-up@{u}"]) === "origin/feature/no-up");
    r.check("推送后顶栏显示新上游", (await page.locator('button[title*="上游分支：origin/feature/no-up"]').count()) > 0);
    // switch back to main via branch menu
    await page.locator('button[title*="当前分支：feature/no-up"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="main"]').first().click();
    await waitForText(page, "已切换到 main", 10000);
    await waitIdle(page, 700);

    // detached HEAD via "签出标记或修订…"
    await page.locator('button[title*="当前分支：main"]').click();
    await waitForText(page, "签出标记或修订…");
    await page.locator('button:has-text("签出标记或修订…")').click();
    await waitIdle(page, 600);
    await page.locator('button[title*="add binary file"]').first().click();
    await page.waitForSelector('[role="dialog"]');
    const revDlgText = await page.locator('[role="dialog"]').innerText();
    r.check("签出修订弹窗提示分离头指针", revDlgText.includes("签出修订？") && revDlgText.includes("分离头指针"));
    await page.locator('[role="dialog"] button:has-text("签出")').click();
    await waitForText(page, "已切换到", 10000);
    await waitIdle(page, 900);
    r.check("签出修订后进入 detached HEAD", git(local, ["rev-parse", "--abbrev-ref", "HEAD"]) === "HEAD");
    r.check("顶栏显示游离 HEAD", (await page.locator('button[title*="当前分支：游离 HEAD"]').count()) > 0 && (await page.locator("header").innerText()).includes("游离 HEAD"));
    // detached pull gives clear toast
    await page.locator('button[title*="更新项目"]').click();
    await waitIdle(page, 800);
    r.check("分离头指针 Pull 给出提示", (await page.locator(".fixed.bottom-9").innerText()).includes("分离头指针"));
    // detached push gives clear toast
    await page.locator('button[title*="推送…"]').click();
    await waitIdle(page, 500);
    r.check("分离头指针 Push 给出提示且不打开对话框", (await page.locator(".fixed.bottom-9").innerText()).includes("分离头指针") && (await page.locator('[role="dialog"][aria-label="推送提交"]').count()) === 0);
    // back to main from detached via branch menu
    await page.locator('button[title*="当前分支：游离 HEAD"]').click();
    await waitIdle(page, 500);
    await page.locator('button[title="main"]').first().click();
    await waitForText(page, "已切换到 main", 10000);
    await waitIdle(page, 800);
    r.check("从分离头指针切回 main 恢复分支", git(local, ["rev-parse", "--abbrev-ref", "HEAD"]) === "main");

    // interrupted merge state: repeated Pull shows explicit prompt; Push shows explicit prompt, state intact
    const other = cloneRemote(fx);
    commitFile(other, "src/app.ts", "export const app = 99;\n", "remote clash");
    push(other);
    writeFiles(local, { "src/app.ts": "export const app = 2;\n" });
    git(local, ["add", "-A"]);
    git(local, ["commit", "-m", "local clash"]);
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 700);
    await page.locator('button[title*="更新项目"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { timeout: 8000 });
    await waitIdle(page, 400);
    // cancel dialog keeps merge state, then retrigger pull while in interrupted merge
    await page.locator('[role="dialog"] button:has-text("3. 取消")').click();
    await waitIdle(page, 400);
    r.check("Pull 冲突后处于 merge 中断状态", git(local, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], { allowFail: true }).length > 0);
    await page.locator('button[title*="更新项目"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { timeout: 8000 });
    await waitIdle(page, 400);
    const rePullText = await page.locator('[role="dialog"][aria-label="处理 Git 冲突"]').innerText();
    r.check("merge 中断状态重复 Pull 给出合并中断提示", rePullText.includes("合并（merge）中断状态") && rePullText.includes("请先处理当前冲突"));
    await page.locator('[role="dialog"] button:has-text("3. 取消")').click();
    await waitIdle(page, 400);
    // push while in merge state: opens push dialog, then explicit prompt
    await page.locator('button[title*="推送…"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="推送提交"]', { timeout: 8000 });
    await waitIdle(page, 400);
    await page.locator('button:has-text("推送(P)")').click();
    await waitIdle(page, 800);
    r.check("merge 中断状态 Push 给出合并中断提示", (await page.locator(".fixed.bottom-9").innerText()).includes("合并（merge）中断状态"));
    r.check("merge 中断状态 Push 不改变仓库状态", git(local, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], { allowFail: true }).length > 0 && git(local, ["log", "-1", "--pretty=%s"]) === "local clash");
    // clean up: abort merge and reset to origin/main via git for next cases
    git(local, ["merge", "--abort"]);
    git(local, ["reset", "--hard", "origin/main"]);
    git(local, ["pull", "--no-rebase", "--no-edit"]);
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 700);

    // partial commit of staged deletion + rename + unselected unrelated change
    git(local, ["rm", "-q", "remove-me.txt"]);
    git(local, ["mv", "rename-me.txt", "renamed.txt"]);
    writeFiles(local, { "keep.txt": "keep changed\n", "untracked.ts": "export const u = 1;\n" });
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 800);
    const panelText = await page.locator("aside").first().innerText();
    r.check("待提交面板同时列出删除/重命名/修改/未跟踪", panelText.includes("remove-me.txt") && panelText.includes("renamed.txt") && panelText.includes("keep.txt") && panelText.includes("untracked.ts"));
    // exclude keep.txt and untracked.ts from commit
    // rows: titles carry full path
    await page.locator('[title^="keep.txt"]').first().locator('[title="从提交中排除该文件"]').click().catch(async () => {
      // fallback: toggle by row order using checkbox titles
      const rows = page.locator('div[title^="keep.txt"]').first();
      await rows.locator('[title="从提交中排除该文件"]').click();
    });
    await page.locator('[title^="untracked.ts"]').first().locator('[title="从提交中排除该文件"]').click();
    await waitIdle(page, 300);
    await page.locator('textarea[placeholder="提交消息"]').fill("partial delete and rename");
    await page.locator('button:has-text("提交 (I)")').click();
    await waitForText(page, "提交成功", 10000);
    await waitIdle(page, 800);
    const committedNames = git(local, ["show", "--name-status", "--format=", "HEAD"]);
    r.check("部分提交包含删除文件", committedNames.includes("D") && committedNames.includes("remove-me.txt"));
    r.check("部分提交包含重命名", committedNames.includes("renamed.txt") && committedNames.includes("rename-me.txt"));
    r.check("部分提交排除未勾选修改与未跟踪", !committedNames.includes("keep.txt") && !committedNames.includes("untracked.ts"));
    r.check("部分提交后未勾选文件仍留在工作区", readFile(local, "keep.txt") === "keep changed\n" && fs.existsSync(path.join(local, "untracked.ts")));

    // binary working diff
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 700);
    fs.writeFileSync(path.join(local, "bin.dat"), Buffer.from([0x41, 0x43, 0x00, 0x09, 0x07]));
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 700);
    await page.locator('[title^="bin.dat"]').first().click();
    await waitForText(page, "仓库差异: bin.dat", 8000);
    await waitIdle(page, 500);
    r.check("二进制文件工作区 Diff 显示无法比较提示", (await page.locator("main").innerText()).includes("二进制文件，无法显示文本差异"));

    // no console errors so far
    r.check("边界套件无控制台错误", consoleErrors.filter((e) => !e.includes("favicon")).length === 0, consoleErrors.filter((e) => !e.includes("favicon")).slice(0, 3).join(" | "));
  } finally {
    await browser.close();
  }

  // ---------- 3. Close tab with unsaved edits confirm (dedicated fixture) ----------
  const fx2 = makeGitFixture("edge-close", { "src/app.ts": "export const app = 1;\n" });
  fixtures.push(fx2);
  const app2 = await launchApp(fx2.local);
  try {
    await openProject(app2.page, fx2.local);
    await waitIdle(app2.page, 800);
    await app2.page.locator('button[title="src"]').click();
    await waitIdle(app2.page, 400);
    await app2.page.locator('button[title="src/app.ts"]').click();
    await waitIdle(app2.page, 700);
    // edit then close immediately (before auto-save fires)
    await app2.page.locator(".cm-content").click();
    await app2.page.keyboard.press("Control+End");
    await app2.page.keyboard.type(" // unsaved-close-test");
    await app2.page.locator('.tab-item, div[title="src/app.ts"]').first().locator('button[title="关闭标签页"]').click();
    await app2.page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    const dlg = await app2.page.locator('[role="dialog"]').innerText();
    r.check("关闭有未保存修改的标签弹出确认", dlg.includes("放弃未保存的修改") && dlg.includes("app.ts"));
    await app2.page.locator('[role="dialog"] button:has-text("取消")').click();
    await waitIdle(app2.page, 300);
    r.check("取消关闭后标签与编辑内容保留", (await app2.page.locator('div[title="src/app.ts"]').count()) > 0 && (await app2.page.locator(".cm-content").innerText()).includes("unsaved-close-test"));
    // make dirty again & close, confirm abandon (cancel auto-save via immediate confirmation; disk must not contain typed text)
    await app2.page.locator(".cm-content").click();
    await app2.page.keyboard.press("Control+End");
    await app2.page.keyboard.type(" second");
    await app2.page.locator('div[title="src/app.ts"] button[title="关闭标签页"]').first().click();
    await app2.page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    await app2.page.locator('[role="dialog"] button:has-text("关闭并放弃")').click();
    await waitIdle(app2.page, 500);
    r.check("确认放弃后标签关闭", (await app2.page.locator('div[title="src/app.ts"]').count()) === 0);
    r.check("放弃未保存修改不写入磁盘", readFile(fx2.local, "src/app.ts") === "export const app = 1;\n");
    r.check("关闭标签确认套件无控制台错误", app2.consoleErrors.filter((e) => !e.includes("favicon")).length === 0, app2.consoleErrors.slice(0, 3).join(" | "));
  } finally {
    await app2.browser.close();
  }

  // ---------- 4. Markdown external hot refresh + tsc manual cancel/refresh ----------
  const mdDir = makeTempDir("edge-md");
  tempDirs.push(mdDir);
  writeFiles(mdDir, {
    "package.json": JSON.stringify({ name: "md-demo" }, null, 2),
    "docs/guide.md": "# Start Title\n\nFirst paragraph.\n",
    "src/a.ts": "export const a = 1;\n",
  });
  const app3 = await launchApp(mdDir);
  try {
    app3.backend.setTscHandler(async (args) =>
      tscResult(args.root, [
        { file: "src/a.ts", line: 1, column: 1, severity: "error", code: "TS2322", message: "first run error" },
      ]),
    );
    await openProject(app3.page, mdDir);
    await waitIdle(app3.page, 1000);
    // Markdown external hot refresh while in preview
    await app3.page.locator('button[title="docs"]').click();
    await waitIdle(app3.page, 400);
    await app3.page.locator('button[title="docs/guide.md"]').click();
    await waitIdle(app3.page, 900);
    r.check("Markdown 预览加载原始内容", (await app3.page.locator("main").innerText()).includes("Start Title"));
    writeFiles(mdDir, { "docs/guide.md": "# Updated Externally\n\nFresh **content** here.\n" });
    await app3.backend.emitEvent("fs-changed", { paths: [path.join(mdDir, "docs/guide.md")], git: false });
    await waitIdle(app3.page, 900);
    const mdAfter = await app3.page.locator("main").innerText();
    r.check("Markdown 预览外部修改后实时刷新", mdAfter.includes("Updated Externally") && !mdAfter.includes("Start Title"));
    r.check("Markdown 实时刷新保留加粗渲染", (await app3.page.locator("main strong").count()) > 0);

    // tsc manual cancel/refresh via ProblemsPanel
    await app3.page.locator('button[title="打开问题面板"]').click();
    await waitIdle(app3.page, 600);
    r.check("tsc 首次检查完成显示错误", (await app3.page.locator("footer").innerText()).includes("TS 1 错误"));
    let tscRuns = 0;
    let pendingResolve = null;
    app3.backend.setTscHandler((args) => {
      tscRuns += 1;
      if (tscRuns === 1) {
        return new Promise((resolve) => {
          pendingResolve = () => resolve(tscResult(args.root, []));
        });
      }
      return Promise.resolve(
        tscResult(args.root, [
          { file: "src/a.ts", line: 1, column: 1, severity: "error", code: "TS2322", message: "refreshed error" },
        ]),
      );
    });
    // click refresh: now pending; check button shows checking + cancel button
    await app3.page.locator('button:has-text("重新检查")').click();
    await waitIdle(app3.page, 400);
    const duringChecking = await app3.page.locator("section").last().innerText();
    r.check("tsc 检查中显示检查中与取消按钮及待更新", duringChecking.includes("检查中…") && duringChecking.includes("取消") && duringChecking.includes("待更新"));
    const cancelBefore = app3.backend.calls.filter((c) => c.cmd === "tsc_cancel").length;
    await app3.page.locator('section button:has-text("取消")').click();
    await waitIdle(app3.page, 500);
    r.check("点击取消调用 tsc_cancel", app3.backend.calls.filter((c) => c.cmd === "tsc_cancel").length > cancelBefore);
    // resolve the pending request after cancel -> stale result must be ignored
    if (pendingResolve) pendingResolve();
    await waitIdle(app3.page, 500);
    const afterCancel = await app3.page.locator("footer").innerText();
    r.check("取消后恢复非检查态并保留旧诊断", !afterCancel.includes("待更新") && afterCancel.includes("TS 1 错误"));
    // refresh now returns updated diagnostics
    await app3.page.locator('button:has-text("重新检查")').click();
    await waitIdle(app3.page, 700);
    const sectionAfter = await app3.page.locator("section").last().innerText();
    r.check("手动重新检查刷新诊断内容", sectionAfter.includes("refreshed error") && !sectionAfter.includes("first run error"));
    r.check("手动刷新后状态栏仍显示 1 错误", (await app3.page.locator("footer").innerText()).includes("TS 1 错误"));
    r.check("Markdown/tsc 套件无控制台错误", app3.consoleErrors.filter((e) => !e.includes("favicon")).length === 0, app3.consoleErrors.slice(0, 3).join(" | "));
  } finally {
    await app3.browser.close();
  }

  // ---------- 5. Multi-commit log pagination + tags/remote branches in graph ----------
  const fx3 = makeGitFixture("edge-log", { "base.txt": "base\n" });
  fixtures.push(fx3);
  // create 205 commits total (already 1 initial push) so first page (200) has more
  for (let i = 1; i <= 204; i++) {
    git(fx3.local, ["commit", "--allow-empty", "-q", "-m", `bulk commit ${i}`]);
  }
  git(fx3.local, ["tag", "v1.0.0", "HEAD~10"]);
  git(fx3.local, ["branch", "feature/graph", "HEAD"]);
  git(fx3.local, ["checkout", "-q", "feature/graph"]);
  git(fx3.local, ["commit", "--allow-empty", "-q", "-m", "feature tip commit"]);
  git(fx3.local, ["push", "-q", "origin", "feature/graph"]);
  git(fx3.local, ["checkout", "-q", "main"]);
  const app4 = await launchApp(fx3.local);
  try {
    await openProject(app4.page, fx3.local);
    await waitIdle(app4.page, 900);
    await app4.page.locator('button[title="Git 日志（底部工具窗口）"]').click();
    await waitForText(app4.page, "加载更多", 10000);
    await waitIdle(app4.page, 600);
    const rowsFirst = await app4.page.locator("button.h-\\[34px\\] svg.block").count();
    r.check("日志首批加载 200 条并显示加载更多", rowsFirst === 200, `rows=${rowsFirst}`);
    const hasMoreBtn = await app4.page.locator('button:has-text("加载更多")').count();
    r.check("日志显示加载更多按钮", hasMoreBtn === 1);
    // scroll to the bottom of the log list: the onScroll handler triggers loadMoreLog
    await app4.page.evaluate(() => {
      const btn = Array.from(document.querySelectorAll("button")).find((b) => (b.textContent ?? "").includes("加载更多"));
      const scroller = btn?.closest(".overflow-auto");
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    });
    await waitForText(app4.page, "已显示全部 205 条提交", 10000);
    await waitIdle(app4.page, 500);
    const rowsAfter = await app4.page.locator("button.h-\\[34px\\] svg.block").count();
    r.check("滚动到底部自动加载剩余提交", rowsAfter === 205, `rows=${rowsAfter}`);
    // tag badge visible when scrolling to the tagged commit: search to filter? filter is server-side -> search "bulk commit 195"
    await app4.page.locator('input[placeholder="搜索提交信息…"]').fill("bulk commit 194");
    await waitIdle(app4.page, 900);
    const taggedRowText = await app4.page.locator("button.h-\\[34px\\]:has(svg.block)").first().innerText();
    r.check("日志提交行显示 tag 徽章", taggedRowText.includes("v1.0.0"), taggedRowText.replace(/\s+/g, " "));
    await app4.page.locator('input[placeholder="搜索提交信息…"]').fill("");
    await waitIdle(app4.page, 800);
    // switch branch filter to feature/graph: includes tag and remote branch ref
    const branchSelect = app4.page.locator('select[title="选择要查看历史的分支"]');
    await branchSelect.selectOption("feature/graph");
    await waitIdle(app4.page, 1000);
    const graphRow = await app4.page.locator("button.h-\\[34px\\]:has(svg.block)").first().innerText();
    r.check("远程分支过滤日志显示带 tag 与远程分支的提交", graphRow.includes("feature tip commit") && graphRow.includes("feature/graph") && graphRow.includes("origin/feature/graph"), graphRow.replace(/\s+/g, " "));
    const graphSvg = await app4.page.locator("button.h-\\[34px\\] svg.block").count();
    r.check("带分支/tag 的日志泳道图正常渲染", graphSvg > 0, `svg=${graphSvg}`);
    r.check("分页/泳道套件无控制台错误", app4.consoleErrors.filter((e) => !e.includes("favicon")).length === 0, app4.consoleErrors.slice(0, 3).join(" | "));
  } finally {
    await app4.browser.close();
  }

  for (const f of fixtures) cleanupFixture(f);
  for (const d of tempDirs) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
  await vite.stop();
  const ok = r.summary();
  process.exit(ok ? 0 : 1);
}

main().catch(async (e) => {
  console.error(e);
  try {
    for (const f of fixtures) cleanupFixture(f);
    for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
    if (vite) await vite.stop();
  } catch {
    // ignore
  }
  process.exit(1);
});
