// Phase 0 verification 4: file tree ops, non-UTF-8 protection, terminal, search filters,
// settings panel, shortcuts, WebStorm fallback, Markdown preview.
import fs from "node:fs";
import path from "node:path";
import { launchApp, openProject, results, startVite, waitForText, waitIdle } from "./harness.mjs";
import { makeTempDir, writeFiles } from "./fixtures.mjs";

const r = results();
let vite;
let workDir;

async function main() {
  vite = await startVite();
  workDir = makeTempDir("editor");
  const root = path.join(workDir, "app");
  fs.mkdirSync(root, { recursive: true });
  writeFiles(root, {
    "package.json": JSON.stringify({ name: "demo", scripts: { dev: "vite" } }, null, 2),
    "src/main.ts": "export const a = 1;\nexport const b = 2;\n",
    "src/extra.ts": "export const c = 3;\n",
    "docs/guide.md":
      "# Guide\n\nHello **world**\n\nAlpha alpha ALPHA one.\n\n## Section\n\nAlpha again here.\n\n[local](../src/main.ts)\n",
    "old.txt": "delete me\n",
  });
  fs.writeFileSync(path.join(root, "gbk.txt"), Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a]));
  fs.writeFileSync(path.join(root, "utf16.txt"), Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42, 0x00]));
  fs.writeFileSync(path.join(root, "bin.dat"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00]));

  const { browser, page, backend, consoleErrors } = await launchApp(root);
  try {
    await openProject(page, root);
    await waitIdle(page, 800);

    // --- file tree: create / rename / delete ---
    r.check("文件树显示根目录条目", (await page.locator('button[title="src"]').count()) > 0 && (await page.locator('button[title="old.txt"]').count()) > 0);
    // new file at root
    await page.locator('button[title="新建文件"]').click();
    await page.locator('input[placeholder="文件名称"]').fill("created.ts");
    await page.keyboard.press("Enter");
    await waitIdle(page, 700);
    r.check("新建文件落盘并打开标签", fs.existsSync(path.join(root, "created.ts")) && (await page.locator('div[title="created.ts"]').count()) > 0);
    // new folder at root
    await page.locator('button[title="新建文件夹"]').click();
    await page.locator('input[placeholder="文件夹名称"]').fill("empty-dir");
    await page.keyboard.press("Enter");
    await waitIdle(page, 700);
    r.check("新建文件夹落盘", fs.existsSync(path.join(root, "empty-dir")) && (await page.locator('button[title="empty-dir"]').count()) > 0);

    // rename src/extra.ts via context menu
    await page.locator('button[title="src"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="src/extra.ts"]').click({ button: "right" });
    await waitForText(page, "重命名");
    await page.locator('button:has-text("重命名")').click();
    const renameInput = page.locator('input[placeholder="文件名称"]');
    await renameInput.fill("renamed.ts");
    await page.keyboard.press("Enter");
    await waitIdle(page, 800);
    r.check("重命名文件同步磁盘与文件树", fs.existsSync(path.join(root, "src/renamed.ts")) && !fs.existsSync(path.join(root, "src/extra.ts")) && (await page.locator('button[title="src/renamed.ts"]').count()) > 0);

    // rename while tab open updates tab path
    await page.locator('button[title="src/renamed.ts"]').click();
    await waitIdle(page, 500);
    await page.locator('button[title="src/renamed.ts"]').click({ button: "right" });
    await page.locator('button:has-text("重命名")').click();
    await page.locator('input[placeholder="文件名称"]').fill("renamed2.ts");
    await page.keyboard.press("Enter");
    await waitIdle(page, 800);
    r.check("重命名已打开文件同步标签路径", (await page.locator('div[title="src/renamed2.ts"]').count()) > 0 && (await page.locator('div[title="src/renamed.ts"]').count()) === 0);

    // delete with confirm (cancel first, then confirm)
    await page.locator('button[title="old.txt"]').click({ button: "right" });
    await page.locator('button:has-text("删除")').click();
    await page.waitForSelector('[role="dialog"]');
    await page.locator('[role="dialog"] button:has-text("取消")').click();
    await waitIdle(page, 400);
    r.check("删除确认取消后文件保留", fs.existsSync(path.join(root, "old.txt")));
    await page.locator('button[title="old.txt"]').click({ button: "right" });
    await page.locator('button:has-text("删除")').click();
    await page.locator('[role="dialog"] button:has-text("永久删除")').click();
    await waitIdle(page, 700);
    r.check("确认删除后文件移除", !fs.existsSync(path.join(root, "old.txt")) && (await page.locator('button[title="old.txt"]').count()) === 0);

    // --- open in file explorer context menu ---
    backend.explorer = null;
    await page.locator('button[title="src/renamed2.ts"]').click({ button: "right" });
    await waitIdle(page, 200);
    r.check("文件右键菜单提供从资源管理器打开", (await page.locator('button:has-text("从资源管理器打开")').count()) > 0);
    await page.locator('button:has-text("从资源管理器打开")').click();
    await waitIdle(page, 400);
    r.check(
      "文件从资源管理器打开调用 /select 定位",
      backend.explorer?.rel === "src/renamed2.ts" && backend.explorer?.isDir === false,
      JSON.stringify(backend.explorer),
    );
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("从资源管理器打开")').click();
    await waitIdle(page, 400);
    r.check(
      "文件夹从资源管理器打开直接打开目录",
      backend.explorer?.rel === "src" && backend.explorer?.isDir === true,
      JSON.stringify(backend.explorer),
    );
    backend.explorer = null;
    const treeBox = await page.locator('aside').first().boundingBox();
    await page.mouse.click(treeBox.x + treeBox.width - 20, treeBox.y + treeBox.height - 20, { button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("从资源管理器打开")').click();
    await waitIdle(page, 400);
    r.check(
      "空白处从资源管理器打开项目根目录",
      backend.explorer?.rel === "" && backend.explorer?.isDir === true,
      JSON.stringify(backend.explorer),
    );

    // --- file tree copy / paste ---
    await page.locator('button[title="src/renamed2.ts"]').click({ button: "right" });
    await waitIdle(page, 200);
    r.check("文件右键菜单提供复制与粘贴", (await page.locator('button:has-text("复制")').count()) > 0 && (await page.locator('button:has-text("粘贴")').count()) > 0);
    r.check("未复制时粘贴按钮禁用", await page.locator('button:has-text("粘贴")').isDisabled());
    await page.locator('button:has-text("复制")').click();
    await waitIdle(page, 300);
    r.check("复制文件给出提示", (await page.locator(".fixed.bottom-9").innerText()).includes("已复制 renamed2.ts"));
    r.check(
      "复制同步写入系统剪贴板（CF_HDROP 路径）",
      Array.isArray(backend.clipboardFiles) &&
        backend.clipboardFiles.length === 1 &&
        backend.clipboardFiles[0].replace(/\\/g, "/").endsWith("src/renamed2.ts"),
      JSON.stringify(backend.clipboardFiles),
    );
    // paste into src (same name exists -> numbered copy)
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 800);
    r.check(
      "同目录粘贴同名文件自动追加副本序号",
      fs.existsSync(path.join(root, "src", "renamed2 (副本).ts")) && (await page.locator('button[title="src/renamed2 (副本).ts"]').count()) > 0,
    );
    r.check("复制文件内容一致", fs.readFileSync(path.join(root, "src", "renamed2 (副本).ts"), "utf8") === fs.readFileSync(path.join(root, "src", "renamed2.ts"), "utf8"));
    // paste into root via blank area
    const treeBox2 = await page.locator('aside').first().boundingBox();
    await page.mouse.click(treeBox2.x + treeBox2.width - 20, treeBox2.y + treeBox2.height - 20, { button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 800);
    r.check("空白处粘贴到项目根目录", fs.existsSync(path.join(root, "renamed2.ts")) && (await page.locator('button[title="renamed2.ts"]').count()) > 0);
    // paste again -> second copy in root
    await page.mouse.click(treeBox2.x + treeBox2.width - 20, treeBox2.y + treeBox2.height - 20, { button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 800);
    r.check("重复粘贴生成第二份副本", fs.existsSync(path.join(root, "renamed2 (副本).ts")));

    // copy directory and paste into another directory
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("复制")').click();
    await waitIdle(page, 300);
    await page.locator('button[title="empty-dir"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 1000);
    r.check(
      "复制文件夹递归粘贴到目标目录",
      fs.existsSync(path.join(root, "empty-dir", "src", "renamed2.ts")) && fs.existsSync(path.join(root, "empty-dir", "src", "renamed2 (副本).ts")),
    );
    // pasting a directory into itself is rejected
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("复制")').click();
    await waitIdle(page, 300);
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 700);
    r.check("不能把目录粘贴到它自身内部", !fs.existsSync(path.join(root, "src", "src")));
    // keyboard shortcuts: right-click selects without opening; close menu then Ctrl+C / Ctrl+V
    await page.locator('button[title="created.ts"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator(".fixed.inset-0.z-40").click({ position: { x: 5, y: 5 } });
    await waitIdle(page, 200);
    await page.keyboard.press("Control+c");
    await waitIdle(page, 300);
    await page.locator('button[title="docs"]').click();
    await waitIdle(page, 300);
    await page.keyboard.press("Control+v");
    await waitIdle(page, 900);
    r.check("Ctrl+C / Ctrl+V 快捷键复制粘贴到选中目录", fs.existsSync(path.join(root, "docs", "created.ts")) && (await page.locator('button[title="docs/created.ts"]').count()) > 0);
    // collapse docs again so later steps can expand it as before
    await page.locator('button[title="docs"]').click();
    await waitIdle(page, 300);

    // Ctrl+C while an editable editor has focus must copy the tree entry, not editor text
    await page.locator('button[title="docs"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="docs/guide.md"]').click();
    await waitIdle(page, 700);
    // guide.md defaults to preview; switch to source so the editor becomes focusable
    await page.locator('button:has-text("源码")').click();
    await waitIdle(page, 500);
    await page.locator(".cm-content").click();
    await waitIdle(page, 200);
    // select a tree file first (right-click selects without opening), then focus editor and press Ctrl+C
    await page.locator('button[title="created.ts"]').click({ button: "right" });
    await waitIdle(page, 200);
    await page.locator(".fixed.inset-0.z-40").click({ position: { x: 5, y: 5 } });
    await waitIdle(page, 200);
    await page.locator(".cm-content").click();
    await waitIdle(page, 200);
    await page.keyboard.press("Control+c");
    await waitIdle(page, 300);
    const treeToast = await page.locator(".fixed.bottom-9").innerText();
    r.check("编辑器聚焦且无选区时 Ctrl+C 复制树中选中文件", treeToast.includes("已复制 created.ts"), treeToast);
    // editor still editable: typing works and Ctrl+Z is not hijacked
    await page.keyboard.type("X");
    await waitIdle(page, 200);
    r.check("复制文件后编辑器仍可继续输入", (await page.locator(".cm-content").innerText()).includes("X"));
    await page.locator('button:has-text("预览")').click();
    await waitIdle(page, 400);
    await page.locator('button[title="docs"]').click();
    await waitIdle(page, 300);

    // --- non-UTF-8 protection ---
    await page.locator('button[title="gbk.txt"]').click();
    await waitForText(page, "无法以文本方式打开文件");
    await waitIdle(page, 400);
    const gbkText = await page.locator("main").innerText();
    r.check("GBK 文件显示只读提示卡片", gbkText.includes("不是 UTF-8 编码") && gbkText.includes("GBK / ANSI"));
    r.check("非 UTF-8 文件不进入编辑模式", gbkText.includes("只读保护状态"));
    await page.locator('button[title="utf16.txt"]').click();
    await waitIdle(page, 600);
    r.check("UTF-16 文件提示具体编码", (await page.locator("main").innerText()).includes("UTF-16 LE"));
    await page.locator('button[title="bin.dat"]').click();
    await waitIdle(page, 600);
    r.check("二进制文件提示无法预览", (await page.locator("main").innerText()).includes("二进制文件"));
    // ensure original bytes untouched
    r.check("非 UTF-8 原文件字节未被改动", fs.readFileSync(path.join(root, "gbk.txt")).equals(Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a])));

    // --- editor save & EOL ---
    await page.locator('button[title="src/main.ts"]').click();
    await waitIdle(page, 600);
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\nexport const d = 4;");
    // Ctrl+Z undo then Ctrl+Shift+Z redo must work in the editor
    const beforeUndo = await page.locator(".cm-content").innerText();
    await page.keyboard.press("Control+z");
    await waitIdle(page, 250);
    const afterUndo = await page.locator(".cm-content").innerText();
    await page.keyboard.press("Control+Shift+z");
    await waitIdle(page, 250);
    const afterRedo = await page.locator(".cm-content").innerText();
    r.check("编辑器 Ctrl+Z 撤销生效", beforeUndo.includes("export const d = 4;") && !afterUndo.includes("export const d = 4;"));
    r.check("编辑器 Ctrl+Shift+Z 重做恢复已撤销内容", afterRedo.includes("export const d = 4;"));
    await page.keyboard.press("Control+s");
    await waitForText(page, "已保存 main.ts", 8000);
    await waitIdle(page, 500);
    r.check("编辑后 Ctrl+S 保存落盘", fs.readFileSync(path.join(root, "src/main.ts"), "utf8").includes("export const d = 4;"));

    // --- external clipboard paste into file tree (system clipboard holds paths outside the project) ---
    const outsideDir = path.join(workDir, "external");
    fs.mkdirSync(path.join(outsideDir, "ext-folder", "nested"), { recursive: true });
    fs.writeFileSync(path.join(outsideDir, "ext-file.ts"), "export const ext = 1;\n");
    fs.writeFileSync(path.join(outsideDir, "ext-folder", "nested", "deep.ts"), "export const deep = 2;\n");
    backend.clipboardFiles = [path.join(outsideDir, "ext-file.ts"), path.join(outsideDir, "ext-folder")];
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 350);
    r.check("系统剪贴板有文件时粘贴按钮可用", !(await page.locator('button:has-text("粘贴")').isDisabled()));
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 900);
    r.check(
      "粘贴系统剪贴板中的外部文件与文件夹到项目",
      fs.existsSync(path.join(root, "src", "ext-file.ts")) &&
        fs.existsSync(path.join(root, "src", "ext-folder", "nested", "deep.ts")) &&
        fs.readFileSync(path.join(root, "src", "ext-file.ts"), "utf8").includes("export const ext = 1;"),
    );
    // paste again into same dir -> duplicates with copy suffix
    await page.locator('button[title="src"]').click({ button: "right" });
    await waitIdle(page, 350);
    await page.locator('button:has-text("粘贴")').click();
    await waitIdle(page, 900);
    r.check(
      "外部同名文件重复粘贴追加副本序号",
      fs.existsSync(path.join(root, "src", "ext-file (副本).ts")) && fs.existsSync(path.join(root, "src", "ext-folder (副本)")),
    );
    // Ctrl+V with external clipboard when tree area focused (not editor): select docs then paste
    backend.clipboardFiles = [path.join(outsideDir, "ext-folder")];
    await page.locator('button[title="docs"]').click({ button: "right" });
    await page.locator(".fixed.inset-0.z-40").click({ position: { x: 5, y: 5 } });
    await waitIdle(page, 250);
    await page.keyboard.press("Control+v");
    await waitIdle(page, 900);
    r.check("Ctrl+V 粘贴外部文件夹到选中目录", fs.existsSync(path.join(root, "docs", "ext-folder", "nested", "deep.ts")));
    // pasteInto expanded docs; collapse it again so the later Markdown section sees it closed
    await page.locator('button[title="docs"]').click();
    await waitIdle(page, 300);
    // restore clipboard to empty content (no CF_HDROP) so later tree tests see disabled paste
    backend.clipboardFiles = null;

    // --- auto save ---
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("\nexport const autosaved = 5;");
    await waitIdle(page, 2200);
    r.check("编辑后自动保存落盘", fs.readFileSync(path.join(root, "src/main.ts"), "utf8").includes("export const autosaved = 5;"));
    r.check("自动保存后标签不再显示未保存", !(await page.locator("main").innerText()).includes("● 未保存"));
    // auto save must respect external-change protection
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" // autosave-mine");
    await page.keyboard.press("Control+s");
    await waitIdle(page, 900);
    writeFiles(root, { "src/main.ts": "export const external = 1;\n" });
    // trigger autosave without a watcher event: type more, wait for the debounce
    await page.keyboard.type(" more");
    await waitIdle(page, 2200);
    const conflictShot = await page.locator("main").innerText();
    r.check("自动保存遇到磁盘外部修改不静默覆盖", fs.readFileSync(path.join(root, "src/main.ts"), "utf8") === "export const external = 1;\n");
    r.check("自动保存遇外部修改显示冲突横幅", conflictShot.includes("该文件已在磁盘上被修改"));
    await page.locator('button:has-text("强制覆盖保存")').click();
    await waitIdle(page, 800);
    r.check("确认强制覆盖后写入编辑器内容", fs.readFileSync(path.join(root, "src/main.ts"), "utf8").includes("autosave-mine more"));
    // CRLF roundtrip
    fs.writeFileSync(path.join(root, "crlf.ts"), "const x = 1;\r\nconst y = 2;\r\n");
    await page.locator('button[title="刷新文件树"]').click();
    await waitIdle(page, 500);
    await page.locator('button[title="crlf.ts"]').click();
    await waitIdle(page, 600);
    r.check("状态栏显示 CRLF", (await page.locator("main").innerText()).includes("CRLF"));
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("const z = 3;");
    await page.keyboard.press("Control+s");
    await waitIdle(page, 800);
    const rawCrlf = fs.readFileSync(path.join(root, "crlf.ts"), "utf8");
    r.check("保存后保持 CRLF 换行", rawCrlf.includes("\r\n") && rawCrlf.includes("const z = 3;"));

    // read-only toggle Ctrl+E
    await page.keyboard.press("Control+e");
    await waitIdle(page, 400);
    r.check("Ctrl+E 切换为只读模式", (await page.locator("main").innerText()).includes("只读"));
    await page.keyboard.press("Control+e");
    await waitIdle(page, 400);
    r.check("再按 Ctrl+E 回到编辑模式", (await page.locator("main").innerText()).includes("编辑模式"));

    // word wrap Alt+Z
    const beforeWrap = await page.evaluate(() => localStorage.getItem("balsa.settings"));
    await page.keyboard.press("Alt+z");
    await waitIdle(page, 300);
    const afterWrap = await page.evaluate(() => localStorage.getItem("balsa.settings"));
    r.check("Alt+Z 切换自动换行并持久化", afterWrap.includes('"wordWrap":true') && !beforeWrap?.includes('"wordWrap":true'));

    // --- search filters ---
    await page.keyboard.press("Control+Shift+f");
    await waitIdle(page, 500);
    const searchInput = page.locator('input[placeholder*="搜索"], input[placeholder*="查找"]').first();
    await searchInput.fill("export const");
    await page.keyboard.press("Enter");
    await waitIdle(page, 900);
    r.check("全局搜索返回匹配结果", (await page.locator('[role="dialog"]').innerText()).includes("main.ts") || (await page.locator("body").innerText()).includes("个结果"));
    const dlg = page.locator('[role="dialog"]').first();
    const dlgText = await dlg.innerText();
    r.check("搜索弹窗显示结果数量", /结果|匹配/.test(dlgText));
    await page.keyboard.press("Escape");
    await waitIdle(page, 300);

    // --- terminal ---
    await page.locator('button[title="终端工具窗口"]').first().click();
    await waitIdle(page, 1000);
    r.check("打开终端面板自动创建会话", (await page.locator(".xterm").count()) > 0 && backend.calls.some((c) => c.cmd === "pty_create"));
    await page.locator(".xterm textarea").focus();
    await page.keyboard.type("echo hello-balsa");
    await page.keyboard.press("Enter");
    await waitIdle(page, 600);
    r.check("终端输入命令并回显输出", (await page.locator(".xterm").innerText()).includes("hello-balsa"));
    // exit code display
    await page.keyboard.type("exit 7");
    await page.keyboard.press("Enter");
    await waitIdle(page, 800);
    r.check("终端进程退出显示退出码", (await page.locator("section").last().innerText()).includes("退出码 7"));
    // multi-line paste protection: new terminal first (previous one exited)
    await page.locator('button[title="新建终端"]').click();
    await waitIdle(page, 800);
    await page.evaluate(() => navigator.clipboard.writeText("line1\nline2"));
    await page.locator(".xterm textarea").last().focus();
    await page.keyboard.press("Control+v");
    await waitIdle(page, 500);
    r.check("多行粘贴弹出确认提示", (await page.locator('[role="dialog"]').count()) > 0 && (await page.locator('[role="dialog"]').innerText()).includes("粘贴多行内容到终端"));
    await page.locator('[role="dialog"] button:has-text("取消")').click();
    await waitIdle(page, 300);
    // terminal find
    await page.locator('button[title="在终端中查找 (Ctrl+F)"]').click();
    await page.locator('input[placeholder="在终端中查找…"]').fill("hello-balsa");
    await waitIdle(page, 300);
    r.check("终端内查找无报错并显示查找框", (await page.locator('input[placeholder="在终端中查找…"], input[placeholder="无匹配"]').count()) > 0);
    await page.keyboard.press("Escape");
    await waitIdle(page, 200);
    // close terminal kills pty
    await page.locator('button[title="关闭终端（结束进程树）"]').first().click();
    await waitIdle(page, 500);
    r.check("关闭终端调用 pty_kill", backend.calls.some((c) => c.cmd === "pty_kill"));

    // --- settings panel ---
    await page.locator('button[title*="设置"]').click();
    await waitIdle(page, 400);
    const settingsText = await page.locator('[role="dialog"]').innerText();
    r.check("设置面板包含主题/Shell/tsc/字号", settingsText.includes("主题") && settingsText.includes("Shell") && settingsText.includes("字号"));
    // change font size
    const fontBefore = await page.evaluate(() => document.documentElement.style.getPropertyValue("--editor-font-size"));
    await page.locator('button[title*="增大"], button:has-text("+")').first().click().catch(() => {});
    await waitIdle(page, 300);
    await page.keyboard.press("Escape");
    await waitIdle(page, 300);
    await page.keyboard.press("Control+=");
    await waitIdle(page, 300);
    const fontAfter = await page.evaluate(() => document.documentElement.style.getPropertyValue("--editor-font-size"));
    r.check("字号缩放快捷键生效", fontAfter !== fontBefore, `${fontBefore} -> ${fontAfter}`);

    // --- WebStorm fallback ---
    backend.webstorm = { opened: false, method: null, message: "未找到 WebStorm" };
    await page.keyboard.press("Control+k");
    await waitIdle(page, 400);
    await page.locator('button[title="提交 (Alt+2)"]').click();
    await waitIdle(page, 300);
    // open topbar project menu -> WebStorm entry
    await page.locator('header button[title]:has(span.truncate.font-medium)').first().click();
    await page.locator('button:has-text("在 WebStorm 中打开")').click();
    await waitIdle(page, 500);
    const toast = await page.locator(".fixed.bottom-9").innerText();
    r.check("WebStorm 唤起失败给出提示并复制路径", toast.includes("未找到 WebStorm") && toast.includes("路径已复制"), toast);

    // --- Markdown preview ---
    await page.locator('button[title="项目 (Alt+1)"]').click();
    await waitIdle(page, 300);
    await page.locator('button[title="docs"]').click();
    await waitIdle(page, 400);
    await page.locator('button[title="docs/guide.md"]').click();
    await waitIdle(page, 1000);
    const mdText = await page.locator("main").innerText();
    r.check("Markdown 默认预览渲染", mdText.includes("Guide") && mdText.includes("Section") && (await page.locator("main h1, main h2").count()) >= 2);
    r.check("Markdown 预览渲染加粗与链接", (await page.locator("main strong").count()) > 0 && (await page.locator("main a").count()) > 0);
    // preview text search: Ctrl+F opens find bar, highlights matches, navigates, toggle case, Esc closes
    await page.locator("article.md-preview").click({ position: { x: 10, y: 10 } });
    await page.keyboard.press("Control+f");
    await waitIdle(page, 300);
    const findInput = page.locator('input[placeholder="在预览中查找…"]');
    r.check("Markdown 预览 Ctrl+F 打开查找框", (await findInput.count()) === 1);
    await findInput.fill("alpha");
    await waitIdle(page, 400);
    const findBarText = await page.locator('[aria-label="Markdown 查找"]').innerText();
    r.check("Markdown 预览查找统计不区分大小写匹配", findBarText.includes("1/4"), findBarText.replace(/\s+/g, " "));
    const highlightCount = await page.evaluate(() => CSS.highlights.get("md-find")?.size ?? 0);
    r.check("Markdown 预览高亮全部匹配", highlightCount === 4, `count=${highlightCount}`);
    await findInput.press("Enter");
    await waitIdle(page, 200);
    r.check("Enter 跳转到下一个匹配", (await page.locator('[aria-label="Markdown 查找"]').innerText()).includes("2/4"));
    await findInput.press("Shift+Enter");
    await waitIdle(page, 200);
    r.check("Shift+Enter 跳转到上一个匹配", (await page.locator('[aria-label="Markdown 查找"]').innerText()).includes("1/4"));
    await page.locator('[aria-label="Markdown 查找"] button[title="上一个匹配 (Shift+Enter)"]').click();
    await waitIdle(page, 200);
    r.check("环绕跳转到最后一个匹配", (await page.locator('[aria-label="Markdown 查找"]').innerText()).includes("4/4"));
    await page.locator('[aria-label="Markdown 查找"] label:has-text("Aa")').click();
    await waitIdle(page, 300);
    r.check("区分大小写后只匹配大写", (await page.locator('[aria-label="Markdown 查找"]').innerText()).includes("1/1"));
    const currentCount = await page.evaluate(() => CSS.highlights.get("md-find-current")?.size ?? 0);
    r.check("当前匹配单独高亮", currentCount === 1, `current=${currentCount}`);
    await findInput.fill("zzz-no-match");
    await waitIdle(page, 300);
    r.check("无匹配显示 0/0", (await page.locator('[aria-label="Markdown 查找"]').innerText()).includes("0/0"));
    await findInput.press("Escape");
    await waitIdle(page, 300);
    r.check("Esc 关闭预览查找框并清除高亮", (await page.locator('[aria-label="Markdown 查找"]').count()) === 0 && (await page.evaluate(() => CSS.highlights.get("md-find")?.size ?? 0)) === 0);
    // relative link opens project file
    await page.locator('main a:has-text("local")').click();
    await waitIdle(page, 600);
    r.check("Markdown 相对链接打开项目文件", (await page.locator('div[title="src/main.ts"]').count()) > 0);
    // back to md, toggle source
    await page.locator('div[title="docs/guide.md"]').click();
    await waitIdle(page, 500);
    await page.locator('button:has-text("源码")').click();
    await waitIdle(page, 500);
    r.check("Markdown 可切换回源码编辑", (await page.locator(".cm-content").innerText()).includes("# Guide"));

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
