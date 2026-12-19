// Phase 0 verification 2: conflict dialog (take remote / take local / cancel) + force-with-lease rejection.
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

async function openConflictDialog(page) {
  await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { timeout: 8000 });
}

async function main() {
  vite = await startVite();
  fixture = makeGitFixture("conflict", {
    "src/app.ts": "export const app = 1;\n",
    "README.md": "# Demo\n",
  });
  const { local, remote } = fixture;
  const { browser, page, backend, consoleErrors } = await launchApp(local);
  try {
    await openProject(page, local);
    await waitIdle(page, 800);

    // --- Scenario A: pull conflict -> cancel keeps repo state untouched ---
    const other = cloneRemote(fixture);
    commitFile(other, "src/app.ts", "export const app = 'remote';\n", "remote change");
    push(other);
    writeFiles(local, { "src/app.ts": "export const app = 'local';\n" });
    git(local, ["add", "-A"]);
    git(local, ["commit", "-m", "local change"]);

    await page.locator('button[title*="更新项目"]').click();
    await openConflictDialog(page);
    await waitIdle(page, 500);
    const dlgText = await page.locator('[role="dialog"][aria-label="处理 Git 冲突"]').innerText();
    r.check("Pull 冲突弹出三选一对话框", dlgText.includes("Pull 更新产生冲突") && dlgText.includes("用远程文件全盘覆盖本地") && dlgText.includes("用本地文件全盘覆盖远程"));
    r.check("冲突对话框列出冲突文件", dlgText.includes("src/app.ts"));
    r.check("冲突对话框提供 WebStorm 按钮", dlgText.includes("在 WebStorm 中打开项目"));

    // choose cancel (option 3 card)
    await page.locator('[role="dialog"] button:has-text("3. 取消")').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { state: "detached", timeout: 5000 });
    await waitIdle(page, 500);
    r.check("取消后仓库仍保持合并冲突现场", git(local, ["rev-parse", "--verify", "MERGE_HEAD"]).length > 0 && readFile(local, "src/app.ts").includes("<<<<<<<"));

    // existing conflict banner + re-open via 处理冲突…
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitForText(page, "处理冲突…", 8000);
    r.check("顶栏显示冲突徽章", (await page.locator('button[title*="存在冲突文件"]').count()) > 0);
    await page.locator('button:has-text("处理冲突…")').click();
    await openConflictDialog(page);
    await waitIdle(page, 400);
    r.check("从冲突状态可再次打开对话框", (await page.locator('[role="dialog"]').innerText()).includes("仓库已处于冲突 / 中断状态"));
    await page.locator('[role="dialog"] button[title="取消（不改动仓库）"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { state: "detached", timeout: 5000 });

    // --- Scenario B: pull conflict -> take remote ---
    // trigger pull again (already in conflict; pull fails again with conflict)
    await page.locator('button[title*="更新项目"]').click();
    await openConflictDialog(page);
    await waitIdle(page, 500);
    await page.locator('[role="dialog"] button:has-text("1. 用远程文件全盘覆盖本地")').click();
    await waitIdle(page, 300);
    r.check("选择覆盖本地进入二次确认", (await page.locator('[role="dialog"]').innerText()).includes("再次确认：用远程文件全盘覆盖本地"));
    await page.locator('[role="dialog"] button:has-text("确认：用远程覆盖本地")').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { state: "detached", timeout: 10000 });
    await waitIdle(page, 900);
    r.check("覆盖本地后显示成功提示", (await page.locator(".fixed.bottom-9").innerText()).includes("重置为 origin/main 的版本"));
    r.check("覆盖本地后工作区等于远端内容", readFile(local, "src/app.ts") === "export const app = 'remote';\n");
    r.check("覆盖本地后 HEAD 与远端一致", headHash(local) === git(remote, ["rev-parse", "refs/heads/main"]));
    r.check("覆盖本地后不再处于合并状态", !git(local, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], { allowFail: true }));

    // --- Scenario C: push rejected (non fast-forward) -> take local (force-with-lease) ---
    commitFile(other, "README.md", "# Remote ahead\n", "remote ahead commit");
    push(other);
    writeFiles(local, { "README.md": "# Local override\n" });
    git(local, ["add", "-A"]);
    git(local, ["commit", "-m", "local diverge"]);
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 600);
    await page.locator('button[title*="推送…"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="推送提交"]', { timeout: 8000 });
    await waitIdle(page, 400);
    await page.locator('button:has-text("推送(P)")').click();
    await openConflictDialog(page);
    await waitIdle(page, 500);
    r.check("非快进推送弹出冲突对话框（Push 被拒绝）", (await page.locator('[role="dialog"]').innerText()).includes("Push 被远端拒绝"));
    await page.locator('[role="dialog"] button:has-text("2. 用本地文件全盘覆盖远程")').click();
    await waitIdle(page, 300);
    const confirmText = await page.locator('[role="dialog"]').innerText();
    r.check("覆盖远程二次确认包含 force-with-lease 说明", confirmText.includes("--force-with-lease") && confirmText.includes("再次确认：用本地文件全盘覆盖远程"));
    await page.locator('[role="dialog"] button:has-text("确认：用本地覆盖远端")').click();
    // Remote moved since the local tracking ref was last updated -> lease rejected, prompt to fetch.
    await page.waitForSelector('[role="dialog"]:has-text("--force-with-lease 被拒绝")', { timeout: 10000 });
    await waitIdle(page, 400);
    r.check("未 Fetch 时强推被 lease 拒绝并提示核对", (await page.locator('[role="dialog"]').innerText()).includes("Fetch 并核对"));
    await page.locator('[role="dialog"] button:has-text("Fetch 并核对")').click();
    await waitForText(page, "已完成 Fetch", 10000);
    await waitIdle(page, 600);
    r.check("Fetch 并核对后返回选择步骤", (await page.locator('[role="dialog"]').innerText()).includes("用本地文件全盘覆盖远程"));
    await page.locator('[role="dialog"] button:has-text("2. 用本地文件全盘覆盖远程")').click();
    await waitIdle(page, 300);
    await page.locator('[role="dialog"] button:has-text("确认：用本地覆盖远端")').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { state: "detached", timeout: 10000 });
    await waitIdle(page, 900);
    r.check("本地覆盖远程后远端 HEAD 等于本地 HEAD", git(remote, ["rev-parse", "refs/heads/main"]) === headHash(local));
    r.check("本地覆盖远程后远端内容为本地版本", git(remote, ["show", "main:README.md"]).includes("Local override"));

    // --- Scenario D: force-with-lease rejected because remote changes AFTER confirmation ---
    git(other, ["fetch", "origin"]);
    git(other, ["reset", "--hard", "origin/main"]);
    fetch(local);
    commitFile(local, "README.md", "# Local force push\n", "local force");
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 600);
    // Make the push look non-fast-forward by moving remote first, then fetch so the dialog has a fresh expected sha.
    commitFile(other, "src/other.ts", "export const other = 1;\n", "other pre-commit");
    push(other);
    fetch(local);
    await page.locator('button[title="刷新 Git 状态"]').click();
    await waitIdle(page, 600);
    await page.locator('button[title*="推送…"]').click();
    await page.waitForSelector('[role="dialog"][aria-label="推送提交"]', { timeout: 8000 });
    await waitIdle(page, 400);
    await page.locator('button:has-text("推送(P)")').click();
    await openConflictDialog(page);
    await waitIdle(page, 400);
    await page.locator('[role="dialog"] button:has-text("2. 用本地文件全盘覆盖远程")').click();
    await waitIdle(page, 300);
    // Simulate another developer pushing between confirmation and execution.
    const otherHead = headHash(other);
    let injected = false;
    backend.on("git_resolve_take_local", async (args) => {
      if (!injected) {
        injected = true;
        writeFiles(other, { "src/late.ts": "export const late = 1;\n" });
        git(other, ["add", "-A"]);
        git(other, ["commit", "-m", "late remote commit"]);
        git(other, ["push", "origin", "main"]);
      }
      backend.overrides.delete("git_resolve_take_local");
      try {
        return { __ok: true, value: await backend.dispatch("git_resolve_take_local", args) };
      } catch (e) {
        return { __err: String(e?.message ?? e) };
      }
    });
    await page.locator('[role="dialog"] button:has-text("确认：用本地覆盖远端")').click();
    await page.waitForSelector('[role="dialog"]:has-text("--force-with-lease 被拒绝")', { timeout: 10000 });
    await waitIdle(page, 500);
    const rejectedText = await page.locator('[role="dialog"]').innerText();
    r.check("远端变化时 --force-with-lease 被拒绝并进入核对步骤", rejectedText.includes("远端分支已有新提交") && rejectedText.includes("Fetch 并核对"));
    r.check("被拒后远端保留他人的新提交", git(remote, ["show", "main:src/late.ts"]).includes("late") && git(remote, ["rev-parse", "refs/heads/main"]) !== headHash(local));
    r.check("被拒后本地 HEAD 未被改动", git(local, ["log", "-1", "--pretty=%s"]) === "local force");
    r.check("注入的他人提交确实发生在确认之后", injected && otherHead !== git(remote, ["rev-parse", "refs/heads/main"]));

    // Fetch 并核对 -> returns to choose with refreshed remote sha
    await page.locator('[role="dialog"] button:has-text("Fetch 并核对")').click();
    await waitForText(page, "已完成 Fetch", 10000);
    await waitIdle(page, 700);
    r.check("Fetch 并核对后返回选择步骤", (await page.locator('[role="dialog"]').innerText()).includes("用本地文件全盘覆盖远程"));
    // choose again and confirm: now expected sha is the fresh remote head
    await page.locator('[role="dialog"] button:has-text("2. 用本地文件全盘覆盖远程")').click();
    await waitIdle(page, 300);
    await page.locator('[role="dialog"] button:has-text("确认：用本地覆盖远端")').click();
    await page.waitForSelector('[role="dialog"][aria-label="处理 Git 冲突"]', { state: "detached", timeout: 10000 });
    await waitIdle(page, 900);
    r.check("重新确认后强推成功覆盖远端", git(remote, ["rev-parse", "refs/heads/main"]) === headHash(local));

    r.check("无控制台错误", consoleErrors.filter((e) => !e.includes("favicon")).length === 0, consoleErrors.filter((e) => !e.includes("favicon")).slice(0, 3).join(" | "));
  } finally {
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
