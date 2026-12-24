// Phase 0 verification 1: Git daily flow (stage/commit/push/fetch/pull merge+rebase/branch/discard/amend/log).
import fs from "node:fs";
import path from "node:path";
import { launchApp, openProject, results, startVite, waitForText, waitIdle } from "./harness.mjs";
import {
  cleanupFixture,
  cloneRemote,
  commitFile,
  fetch,
  git,
  headHash,
  makeGitFixture,
  push,
  readFile,
  writeFiles,
} from "./fixtures.mjs";

const r = results();
let fixture;
let vite;

async function main() {
  vite = await startVite();
  fixture = makeGitFixture("gitflow", {
    "README.md": "# Demo\n",
    "src/app.ts": "export const app = 1;\n",
  });
  const { local, remote } = fixture;
  const { browser, page, backend, consoleErrors } = await launchApp(local);
  try {
    await openProject(page, local);
    await waitIdle(page, 800);
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitIdle(page, 500);

    // --- status & change tree ---
    r.check("打开项目后顶栏显示分支 main", await page.locator('button[title*="当前分支：main"]').count() > 0);
    writeFiles(local, {
      "src/app.ts": "export const app = 2;\n",
      "src/new.ts": "export const fresh = true;\n",
    });
    // Wait for debounced git refresh via watcher (mock watcher does nothing, so click refresh)
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitForText(page, "更改 1 个文件");
    r.check("Git 面板显示更改 1 个文件与未跟踪文件", (await page.locator("text=未进行版本管理的文件 1 个文件").count()) > 0);

    // --- Git panel open in explorer context menu ---
    backend.explorer = null;
    await page.locator('[title*="src/app.ts"]').first().click({ button: "right" });
    await waitIdle(page, 200);
    r.check("Git 待提交文件菜单提供从资源管理器打开", (await page.locator('button:has-text("从资源管理器打开")').count()) > 0);
    await page.locator('button:has-text("从资源管理器打开")').click();
    await waitIdle(page, 400);
    r.check(
      "Git 待提交文件从资源管理器打开定位文件",
      backend.explorer?.rel === "src/app.ts" && backend.explorer?.isDir === false,
      JSON.stringify(backend.explorer),
    );
    // blank area in git commit panel opens project root
    backend.explorer = null;
    const listBox = await page.locator("div.min-h-0.flex-1.overflow-auto.pb-2").first().boundingBox();
    await page.mouse.click(listBox.x + listBox.width - 10, listBox.y + listBox.height - 30, { button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("从资源管理器打开")').click();
    await waitIdle(page, 400);
    r.check(
      "Git 待提交面板空白处从资源管理器打开项目根目录",
      backend.explorer?.rel === "" && backend.explorer?.isDir === true,
      JSON.stringify(backend.explorer),
    );
    // group-by-dir directory row and dir right-click
    await page.locator('button[title="按目录分组显示"]').click();
    await waitIdle(page, 400);
    await page.locator('span[title="src"]').first().click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("从资源管理器打开")').click();
    await waitIdle(page, 400);
    r.check(
      "Git 待提交面板目录行从资源管理器打开目录",
      backend.explorer?.rel === "src" && backend.explorer?.isDir === true,
      JSON.stringify(backend.explorer),
    );
    await page.locator('button[title="按文件平铺显示"]').click();
    await waitIdle(page, 300);

    // open diff of modified file
    await page.locator('[title*="src/app.ts"]').first().click();
    await waitForText(page, "仓库差异: app.ts");
    await waitIdle(page, 300);
    r.check("点击文件打开工作区 Diff 标签", (await page.locator("text=仓库差异: app.ts").count()) > 0);
    await page.locator('.tab-item, [title="src/app.ts"]').first().click().catch(() => {});
    // close diff tab via close button
    const diffClose = page.locator('div[title="src/app.ts"] button[title="关闭标签页"]').first();
    if (await diffClose.count()) await diffClose.click();

    // --- partial commit: uncheck untracked file (rendered in the unversioned group last) ---
    await page.locator('button[title="从提交中排除该文件"]').last().click();
    await page.locator('textarea[placeholder="提交消息"]').fill("partial commit");
    await waitIdle(page, 100);
    const commitBtn = page.locator('button:has-text("提交 (I)")');
    r.check("部分提交时提交按钮可用", await commitBtn.isEnabled());
    await commitBtn.click();
    await waitForText(page, "提交成功", 10000);
    await waitIdle(page, 800);
    r.check("部分提交后未跟踪文件仍保留在工作区", (await page.locator("text=未进行版本管理的文件 1 个文件").count()) > 0);
    r.check("部分提交未提交未勾选文件", !git(local, ["log", "-1", "--name-only", "--pretty=format:"]).includes("new.ts"));

    // --- commit + push the untracked file ---
    await page.locator('button[title="包含该文件"]').first().click();
    await page.locator('textarea[placeholder="提交消息"]').fill("add new file");
    await page.locator('button:has-text("提交并推送 (P)")').click();
    await page.waitForSelector('[role="dialog"][aria-label="推送提交"]', { timeout: 8000 });
    await waitIdle(page, 500);
    r.check("提交并推送打开推送预览对话框", (await page.locator('[role="dialog"][aria-label="推送提交"]').count()) > 0);
    r.check("推送预览显示待推送提交", (await page.locator('[role="dialog"][aria-label="推送提交"]').innerText()).includes("add new file"));
    await page.locator('button:has-text("推送(P)")').click();
    await waitForText(page, "提交并推送成功", 10000);
    await waitIdle(page, 800);
    r.check("提交并推送后远端包含新文件", git(remote, ["show", "main:src/new.ts"]).includes("fresh"));

    const preview = page.getByRole("dialog", { name: "推送提交" });
    const pushButton = preview.locator('button:has-text("推送(P)")');
    const checkPreview = async (label, message, enabled, excluded) => {
      await page.locator('button[title*="推送…"]').click();
      await preview.getByText(message, { exact: false }).first().waitFor({ timeout: 8000 });
      r.check(label, (await pushButton.isEnabled()) === enabled && !(await preview.innerText()).includes(excluded));
      await preview.locator('button:has-text("取消")').click();
    };
    await checkPreview("同步后不再显示上次提交且禁止重复推送", "已与远程跟踪分支同步", false, "add new file");

    // --- independent push ---
    commitFile(local, "src/third.ts", "export const third = 3;\n", "third commit");
    await checkPreview("打开时重新读取外部提交且只显示新增提交", "third commit", true, "add new file");
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 600);
    r.check("独立提交后顶栏显示领先 1", (await page.locator('span[title="领先远端 1 个提交"]').count()) > 0);
    await page.locator('button[title*="推送…"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="推送提交"]', { timeout: 8000 });
    await waitIdle(page, 500);
    await page.locator('button:has-text("推送(P)")').click();
    await waitForText(page, "推送成功", 10000);
    await waitIdle(page, 800);
    r.check("独立推送成功且远端 HEAD 与本地一致", git(remote, ["rev-parse", "refs/heads/main"]) === headHash(local));

    // --- fetch: other dev pushes, local fetch updates behind ---
    const other = cloneRemote(fixture);
    commitFile(other, "src/remote.ts", "export const remote = 1;\n", "remote work");
    push(other);
    await page.locator('button[title*="当前分支：main"]').click();
    await waitForText(page, "获取所有远端…");
    await page.locator('button:has-text("获取所有远端…")').click();
    await waitForText(page, "Fetch 完成", 10000);
    await waitIdle(page, 800);
    r.check("Fetch 后顶栏显示落后远端 1", (await page.locator('span[title="落后远端 1 个提交"]').count()) > 0);

    await checkPreview("仅落后时不显示已推送提交", "当前分支落后于上游", false, "third commit");

    // --- pull merge ---
    await page.locator('button[title*="更新项目"]').click();
    await waitForText(page, "更新完成", 10000);
    await waitIdle(page, 800);
    r.check("Pull(merge) 后远端文件出现", fs.existsSync(path.join(local, "src/remote.ts")));

    // --- pull rebase ---
    commitFile(other, "src/remote2.ts", "export const remote2 = 1;\n", "remote work 2");
    push(other);
    commitFile(local, "src/local2.ts", "export const local2 = 1;\n", "local work 2");
    await page.locator('button[title*="当前分支：main"]').click();
    await waitForText(page, "更新项目方式：Merge");
    await page.locator('button:has-text("更新项目方式：Merge")').click();
    await page.waitForSelector('button:has-text("更新项目方式：Rebase")');
    await page.locator('.fixed.inset-0.z-40').click({ position: { x: 5, y: 5 } });
    await waitIdle(page, 200);
    await page.locator('button[title*="更新项目"]').click();
    await waitForText(page, "更新完成", 10000);
    await waitIdle(page, 800);
    const logAfterRebase = git(local, ["log", "--oneline", "-3"]);
    r.check("Pull(rebase) 后本地提交位于远端提交之上", logAfterRebase.split("\n")[0].includes("local work 2") && logAfterRebase.includes("remote work 2"));

    // --- branches: create / checkout / delete ---
    await page.locator('button[title*="当前分支：main"]').click();
    await waitForText(page, "新建分支…");
    await page.locator('button:has-text("新建分支…")').first().click();
    await page.locator('input[placeholder*="输入新分支名称"]').fill("feature/demo");
    await page.locator('button:has-text("创建")').click();
    await waitForText(page, "已创建分支 feature/demo", 10000);
    await waitIdle(page, 800);
    r.check("新建分支并签出成功", git(local, ["rev-parse", "--abbrev-ref", "HEAD"]) === "feature/demo");

    await checkPreview("未关联上游的新分支仍可首次推送", "尚未关联上游分支", true, "已与远程跟踪分支同步");

    // checkout back to main
    await page.locator('button[title*="当前分支：feature/demo"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="main"]').first().click();
    await waitForText(page, "已切换到 main", 10000);
    await waitIdle(page, 800);
    r.check("切换回 main 成功", git(local, ["rev-parse", "--abbrev-ref", "HEAD"]) === "main");

    // delete feature branch
    await page.locator('button[title*="当前分支：main"]').click();
    await waitIdle(page, 400);
    const delBtn = page.locator('button[title="删除本地分支 feature/demo…"]');
    await delBtn.hover();
    await delBtn.click();
    await page.waitForSelector('[role="dialog"]');
    await page.locator('[role="dialog"] button:has-text("删除分支")').click();
    await waitForText(page, "已删除分支 feature/demo", 10000);
    await waitIdle(page, 600);
    r.check("删除本地分支成功", !git(local, ["branch", "--list", "feature/demo"]).includes("feature/demo"));

    // --- amend ---
    writeFiles(local, { "README.md": "# Demo amended\n" });
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 500);
    await page.locator('button:has-text("修正(M)")').click();
    await waitIdle(page, 400);
    const msgBox = page.locator('textarea[placeholder*="修正上次提交的消息"]');
    r.check("勾选修正后自动填入上次提交消息", (await msgBox.inputValue()).length > 0);
    await msgBox.fill("initial commit (amended)");
    await page.locator('button:has-text("提交 (I)")').click();
    await waitForText(page, "已修正上次提交", 10000);
    await waitIdle(page, 700);
    r.check("amend 修改了 HEAD 提交消息", git(local, ["log", "-1", "--pretty=%s"]) === "initial commit (amended)");

    // --- discard ---
    writeFiles(local, { "src/app.ts": "export const app = 999;\n" });
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 500);
    const appRow = page.locator('[title*="src/app.ts"]').first();
    await appRow.click();
    await waitIdle(page, 300);
    await page.locator('button[title*="回滚 app.ts"]').click();
    await page.waitForSelector('[role="dialog"]');
    await page.locator('[role="dialog"] button:has-text("撤销更改")').click();
    await waitForText(page, "已撤销 1 个文件的更改", 10000);
    await waitIdle(page, 700);
    r.check("丢弃修改恢复工作区文件", readFile(local, "src/app.ts") === "export const app = 2;\n");

    // --- Log tool window ---
    await page.locator('button[title="Git 日志（底部工具窗口）"]').click();
    await waitForText(page, "已显示全部", 10000);
    await waitIdle(page, 600);
    r.check("日志面板加载提交历史", (await page.locator("text=remote work 2").count()) > 0);
    const svgCount = await page.locator('aside + div button svg').count();
    r.check("日志泳道图 SVG 渲染", svgCount > 0, `svg=${svgCount}`);
    // filter by search
    await page.locator('input[placeholder="搜索提交信息…"]').fill("remote work");
    await waitIdle(page, 700);
    r.check("日志搜索过滤生效", (await page.locator("text=remote work 2").count()) > 0 && (await page.locator("text=initial commit (amended)").count()) === 0);
    await page.locator('input[placeholder="搜索提交信息…"]').fill("");
    await waitIdle(page, 600);
    // click commit and view detail
    await page.locator('button[title*="remote work 2"]').first().click();
    await waitIdle(page, 500);
    r.check("点击提交显示变更文件详情", (await page.locator("text=变更文件").count()) > 0 && (await page.locator("text=remote2.ts").count()) > 0);
    // open commit file diff
    await page.locator('button[title*="src/remote2.ts"]').first().click();
    await waitForText(page, "提交: remote2.ts", 8000);
    await waitIdle(page, 400);
    r.check("点击提交文件打开提交 Diff", (await page.locator("text=提交: remote2.ts").count()) > 0);

    // --- log auto refresh on git changes (no manual close/reopen) ---
    const logCallsBefore = backend.calls.filter((c) => c.cmd === "git_log").length;
    const detailCallsBefore = backend.calls.filter((c) => c.cmd === "git_show_commit").length;
    const branchCallsBefore = backend.calls.filter((c) => c.cmd === "git_branches").length;
    commitFile(local, "src/auto.ts", "export const auto = 1;\n", "external auto refresh commit");
    git(local, ["branch", "auto-log-branch"]);
    await backend.emitEvent("fs-changed", { paths: [], git: true });
    await waitIdle(page, 1300);
    r.check(
      "仓库变更后日志自动刷新出新提交",
      (await page.locator("text=external auto refresh commit").count()) > 0 && backend.calls.filter((c) => c.cmd === "git_log").length > logCallsBefore,
    );
    r.check(
      "仓库变更后分支列表自动刷新",
      backend.calls.filter((c) => c.cmd === "git_branches").length > branchCallsBefore &&
        (await page.locator('aside button[title="auto-log-branch"]').count()) > 0,
    );
    r.check(
      "日志自动刷新时同步重载提交详情",
      backend.calls.filter((c) => c.cmd === "git_show_commit").length > detailCallsBefore,
    );
    await page.locator('button[title*="external auto refresh commit"]').first().click();
    await waitIdle(page, 500);
    const detailAfterRefresh = await page.locator("aside").last().innerText();
    r.check("日志自动刷新后提交详情同步更新", detailAfterRefresh.includes("auto.ts"));
    // non-git fs change must not trigger log reload
    const logCallsStable = backend.calls.filter((c) => c.cmd === "git_log").length;
    await backend.emitEvent("fs-changed", { paths: [path.join(local, "src/auto.ts")], git: false });
    await waitIdle(page, 900);
    r.check("非 Git 文件变更不触发日志刷新", backend.calls.filter((c) => c.cmd === "git_log").length === logCallsStable);

    // --- merge commit log (build a merge and reload log) ---
    await page.locator('button[title="关闭日志"]').click();
    git(local, ["checkout", "-b", "side"]);
    commitFile(local, "src/side.ts", "export const side = 1;\n", "side branch commit");
    git(local, ["checkout", "main"]);
    commitFile(local, "src/mainline.ts", "export const mainline = 1;\n", "mainline commit");
    git(local, ["merge", "--no-ff", "side", "-m", "merge side into main"]);
    git(local, ["branch", "-D", "auto-log-branch"]);
    await page.locator('button[title="Git 日志（底部工具窗口）"]').click();
    await waitForText(page, "merge side into main", 10000);
    await waitIdle(page, 600);
    r.check("带 merge 的历史中显示合并提交", (await page.locator("text=merge side into main").count()) > 0);
    const graphWidths = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll("button.h-\\[34px\\] svg.block"));
      return rows.slice(0, 6).map((s) => Number(s.getAttribute("width")));
    });
    r.check("合并提交泳道图出现多列宽度", graphWidths.some((w) => w >= 30), JSON.stringify(graphWidths));
    await page.locator('button[title*="merge side into main"]').first().click();
    await waitIdle(page, 600);
    r.check("合并提交详情包含变更文件", (await page.locator("text=side.ts").count()) > 0 || (await page.locator("text=mainline.ts").count()) > 0);

    r.check("无控制台错误", consoleErrors.filter((e) => !e.includes("favicon")).length === 0, consoleErrors.filter((e) => !e.includes("favicon")).slice(0, 3).join(" | "));  } finally {
    await browser.close();
    if (fixture) cleanupFixture(fixture);
    await vite.stop();
  }
  const ok = r.summary();
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
