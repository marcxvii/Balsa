# Balsa 路线图

> 给后续开发窗口的交接文档。**动手前必读 [VISION.md](VISION.md)**（核心愿景与防偏离约束，优先级高于本路线图）。V1（模块 A–G）已完成，以下是待验证项、后续迭代方向和非目标；本路线图不得偏离 `VISION.md` 的 6 项核心体验与红线。

## 当前推进方向：验证 + 度量 + 修补 → 收尾（2026-12-19 起，暂停新功能）

6 项核心体验均已实现，当前主要风险已从「功能缺失」转为「边界场景未验证」与「轻量化目标未实测」。**暂停一切新功能**，按以下顺序推进，每步结束停下看结果再决定下一步：

1. ~~**Phase 0 真机验证与修补**~~（已完成）：界面路径由 `scripts/verify/` 无头套件覆盖；`setup.exe` 安装/卸载、WebStorm 真实唤起、真实 Rust 后端抽检已由用户在真实桌面确认。
2. ~~**Phase 0.5 性能基线度量**~~（已完成）：Release 构建实测记录在下方，全部指标达标（空工作台专用工作集仅超 1.7%，已确认不立项优化）。
3. ~~**Phase 0.6 用户实测反馈修补**~~（已完成）：自动保存、Git 日志自动刷新、文件树从资源管理器打开、Markdown 预览查找、文件树复制/粘贴、Git 待提交面板从资源管理器打开及跟随实测反馈的修复均已落地并通过 `scripts/verify/` 回归。
4. ~~**Phase 0.7 最终 Git 专项 bug 测试与收尾**~~（已完成）：补齐未覆盖的 Git / 界面边界路径（`edge.mjs` 48 项 + `git_tests.rs` 5 个边界用例）并全量回归；Phase 0 系列验证/修补/度量全部结束，后续想法等用户补充。

> 验证方式：界面路径用独立端口的 headless 浏览器 + mock IPC 自动化（`scripts/` 下沉淀可复用脚本），后端路径用 `cargo test`；涉及真实桌面交互的项（安装包、WebStorm 唤起）以用户手动确认结果为准，不抢占用户桌面。

## 当前状态

- **已完成**：模块 A 项目/文件/搜索/编辑器、B 按需 tsc 类型检查、C 内置 PTY 终端、D 包管理与脚本、E Git 提交/推送/Diff、F 冲突三选一处理、G 提交历史泳道图；Git 界面按 WebStorm New UI 重构（左侧提交工具窗口、顶栏项目/分支弹层与 VCS 按钮、推送预览对话框、底部 Git/日志工具窗口、Diff 工具栏与并排/统一视图）；新增丢弃改动、修正上次提交（amend）、分支切换/新建/删除/签出修订；V1.1 日常体验：问题面板严重级别筛选与跳转高亮、终端退出码提示/多行粘贴保护/终端内查找、搜索包含与排除 glob 及仅已打开文件过滤、轻量设置面板（主题/默认 Shell/tsc 自动检查/编辑器字号）、字号缩放与常用快捷键；V1 收尾（Git 后端）：新增 `git_tests.rs` 集成测试，用真实临时仓库 + bare 远端覆盖状态/部分提交/amend/丢弃/提交推送/fetch/pull(merge、rebase)/冲突与 force-with-lease/日志筛选分页/分支与远端跟踪/提交详情与 Diff（合并提交、重命名、二进制）；修复合并提交详情文件列表为空、部分提交已暂存删除或重命名旧路径报 pathspec 错误（重命名只提交新文件）、远端嵌套分支（`origin/feature/x`）签出被拒；编辑器语法高亮按细粒度标签分色（关键词/标签/属性/类型/常量等，参考 WebStorm 的区分方式），Claude 主题配色取自 Anthropic 品牌色系（暖纸底 + 陶土/橄榄/牛皮纸/天蓝/仙人掌青/石楠灰）；编辑器打开文件默认进入编辑模式（仍可用 `Ctrl+E` 切回只读），只读状态输入时给出提示；编辑器调整：读写文件统一归一化换行符并按原 EOL（CRLF/LF）保存还原，状态栏显示 EOL 与自动检测的缩进（Tab/空格宽度），支持 `Alt+Z` 或状态栏按钮切换自动换行并持久化；T0 文件树文件操作（工具栏/右键菜单新建文件与文件夹、行内重命名、删除二次确认、打开标签路径同步、刷新文件树与 Git 状态）；T0 非 UTF-8 保护（`read_file` 严格 UTF-8 校验，识别 UTF-16/UTF-32 BOM 与无 BOM UTF-16、GBK/ANSI，非 UTF-8 或二进制文件只读提示卡片并禁止编辑/保存，错误/加载中标签禁止保存与切换编辑）；T0 编辑器验证并修复切换标签后复用缓存 `EditorState` 导致编辑回调失效（改动不同步、保存写旧内容）的丢数据 bug；Markdown 预览（`marked` + `DOMPurify` 渲染 GFM 并净化 HTML，状态栏切换预览/源码且按标签保持，标题锚点与项目内相对链接跳转，外部链接复制地址提示，本地图片无法加载时显示占位提示）；Windows 资源管理器右键菜单“通过 Balsa 打开”与默认文件查看关联（安装向导中默认勾选：写入 HKCU 文件/文件夹/文件夹背景右键菜单，注册常见文本文件 .txt/.json/.md 等关联与 Balsa 默认应用能力，卸载时恢复原关联；单实例复用并以命令行参数打开文件夹或定位文件）
- **已验证**：`tsc --noEmit`、`vite build`、`cargo test`（24 个单测，含 7 个 Git 集成测试、4 个文件操作集成测试、2 个 EOL 单测与启动参数解析测试）通过；界面冒烟验证过打开项目、文件树（含新建/重命名/删除/取消/错误提示）、非 UTF-8 只读提示、快速打开、编辑器、脚本面板、内置终端；无头浏览器（mock 后端 + 真实 CodeMirror 渲染）实测编辑器状态栏（EOL/缩进/Alt+Z 自动换行）、tsc 波浪线与悬停提示、问题面板跳转高亮、外部修改热刷新/已编辑提示/载入磁盘版本/保留编辑、切标签后编辑并保存；Markdown 预览无头浏览器实测（标题/重复标题锚点、表格、任务列表、代码块、引用、相对链接打开项目文件、外部链接提示、XSS 脚本与事件属性被净化、编辑后立即预览含未保存内容、预览态保存、磁盘外部更新实时刷新、Ctrl+E 从只读预览进入编辑、浅色与深色主题截图）；WebStorm 风格 Git 界面已在实际 dev 窗口里确认浅色主题下的提交面板、顶栏与 Diff 工具栏正常渲染（日志底部工具窗口、分支弹层、推送对话框、丢弃/分支操作尚未实点）；Phase 2 分发与发布：版本号同步脚本、GitHub Actions（CI + Release）、Tauri updater 插件与设置页更新入口（无头浏览器 mock IPC 实测：非桌面禁用态、最新版本、检查/安装失败、发现新版本、下载进度、重开重置；本地 `app:build` 已生成 `.sig` 签名产物；真实 GitHub Actions 运行待首次推送验证）
- **尚未在真实界面里实测**：底部日志工具窗口、分支弹层、推送对话框、丢弃改动/新建删除分支/amend、Log 泳道图、冲突处理对话框（含 `--force-with-lease` 被拒分支，后端流程已由集成测试覆盖）、WebStorm 唤起、Umi 缺失 `src/.umi` 提示、monorepo 多 `package.json`、V1.1 新增的设置面板/终端查找与退出码/搜索过滤/快捷键、`setup.exe` 安装/卸载流程
  - 2026-12-19 更新：上述界面路径大部分已通过 `scripts/verify/` 无头验证套件（mock 后端）实测通过；`setup.exe` 安装/卸载、WebStorm 真实唤起与真实 Rust 后端抽检已由用户在真实桌面完成实测。

## 开发速查

```powershell
npm run app:dev     # Vite HMR + Rust 自动重编，弹出调试窗口（与正式版互不干扰）
npm run app:build   # 重新打包，产物在 src-tauri/target/release/bundle/ 与 release/
npm run typecheck   # 前端类型检查
cargo test --manifest-path src-tauri/Cargo.toml
npm run version:sync 0.2.0   # 同步 package.json / Cargo.toml / tauri.conf.json 版本
npm run version:check        # 校验版本一致（CI 使用）
```

- Rust 工具链为本机 `stable-x86_64-pc-windows-gnu` + `~/.local/mingw/mingw64/bin`，`scripts/run-tauri.mjs` 会自动补 `PATH`
- updater 签名私钥保存在本机 `~/.tauri/balsa.key`（`npm run app:build` 自动读取）；GitHub Actions 需配置仓库 Secrets：`TAURI_SIGNING_PRIVATE_KEY`（私钥文件全文）与可选 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- 发布流程：推送到 `main` 后 `.github/workflows/release.yml` 自动递增补丁版本（`scripts/plan-release-version.mjs`）→ `version:sync` → 构建/测试 → 发布 GitHub Release + `latest.json` → 回推版本提交与 `v<version>` tag；应用内「检查更新」即可下载安装
- `src-tauri/Cargo.toml` 的 `crate-type` 必须是 `["staticlib", "rlib"]`，加回 `cdylib` 会在 GNU ld 下报 `export ordinal too large`
- 绿色版 `balsa.exe` 需要与 `WebView2Loader.dll` 同目录（安装包会自动带上）
- 调试窗口与安装版各自独立存储（localStorage 按 origin 隔离）

### 必须守住的约束（与 `VISION.md` 同步）

- 技术栈锁死：Tauri v2 稳定版 + Rust + React/TS/Tailwind + Zustand + CodeMirror 6 + `@xterm/xterm`
- Rust 耗时文件操作、扫描、搜索与子进程调用必须走 `async` + `spawn_blocking` / 专用线程，不阻塞主线程；长任务支持取消与版本号防覆盖
- 前端复用 `EditorView`、`EditorState` 缓存设 LRU 上限与撤销历史限制，高频数据（终端输出、编辑全文）不持续写入全局状态；重型模块运行期按需初始化
- 终端输出走 `tauri::ipc::Channel` 原始字节 + 短间隔合帧 + 有界队列/背压，不用 `emit`；默认 DOM 渲染器，默认 `scrollback` 4000 行；Windows 优先 Job Object 绑定进程树（`taskkill /T /F` 兜底）
- 不常驻语言服务，`tsc --noEmit --pretty false` 按需运行后退出，防抖 2–5 秒，单项目并发上限为 1
- Git 一律走系统 `git` CLI 异步执行，**不引入 libgit2 / git2**；同仓库写操作后端串行化；`--porcelain=v2`/`-z` 结构化解析、`--git-path` 兼容 Worktree；强推显式绑定 `--force-with-lease=<ref>:<expected-sha>`；破坏性操作前重检状态并二次确认；错误不吞，展示完整原始输出
- 外部 AI Agent 协作安全：保存前校验磁盘版本防覆盖外部写入，保留原编码/BOM/EOL/光标与滚动位置
- Windows 后台子进程 `CREATE_NO_WINDOW = 0x08000000`；不加持续的无意义 CSS/SVG 动画
- `src-tauri/Cargo.toml` 的 `crate-type` 必须是 `["staticlib", "rlib"]`（见开发速查）
- 每个 Milestone 除 `npm run typecheck`、`npm run build`、`cargo test` 外，核查内存泄漏、CPU 异常占用与子进程残留

### 非目标（硬性红线，除非用户明确重新立项，否则严禁自行实现）

- 三栏冲突合并编辑器
- 常驻 `tsserver` / 重型 LSP、代码补全、跳转到定义、智能重构、断点调试器
- Changelists、Shelf（含 Stash 类暂存功能）、交互式 Rebase、Submodule 管理、GPG 图形化配置
- 为“未来扩展性”提前堆砌的过度抽象层、插件系统、复杂配置中心
- 界面复古化（照搬 WebStorm 老旧灰框密排风格）；保持现代、克制、高可读性

### 动手前自检（防跑偏 3 问，详见 `VISION.md` 第 5 节）

1. 这个改动是否直接服务于 6 项核心体验？
2. 它会不会明显增加内存占用、常驻进程、编译复杂度或维护成本？
3. 它有没有撞上非目标红线？

第 1 题为“否”，或第 2、3 题为“是”——**立刻停下，先征求用户确认，不要自行实现**。大需求按 Milestone 分阶段推进，每阶段通过检查后停下等确认。

---

## T0：基本可用（最高优先级，先于一切打磨项）

目标：保证编辑器能安全承担日常文件操作，不丢数据、不把文件写坏。任何花哨增强与体验打磨一律排在 T0 之后。

- [x] **文件树文件操作**：新建文件 / 目录、重命名、删除（破坏性操作二次确认，完成后刷新文件树与 Git 状态，已打开标签同步路径或给出提示）
- [x] **非 UTF-8 保护**：读取文件严格校验 UTF-8，不再用 `from_utf8_lossy` 静默替换；检测到 GBK / UTF-16 等非 UTF-8 内容时明确提示并禁止编辑保存，避免把原文件写坏
- [x] **编辑器真机验证**：自动换行 / EOL / 缩进状态栏、tsc 波浪线悬停与跳转、外部修改提示与热刷新

### T0.5：性能与安全专项治理（当前最高优先级，按 M1 → M2 → M3 分阶段实施）

目标：对照 `VISION.md` 第 3 节消除现存主线程阻塞、外部变更失效 bug、内存无上限、终端无背压与 Git 并发/强推隐患。每阶段完成后必须通过 `npm run typecheck`、`npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml` 并停下等待验收。

- [x] **M1 · 外部协作修复 + Rust 异步防阻塞**：
  - 修复 `src-tauri/src/watcher.rs` 发送相对路径而 `src/lib/projectActions.ts` 用 `toRel(root, abs)` 按绝对路径过滤导致外部文件热刷新/文件树/tsc 触发失效的 bug
  - `watcher.rs` 的 `is_noise` 复用 `util::IGNORED_DIRS`，过滤 `dist`/`build`/`.next`/`.umi`/`target`/`coverage`/`.turbo`/`.cache` 等构建产物目录
  - 将同步阻塞的 Tauri 命令改为 `async` + `tokio::task::spawn_blocking`：`fs_ops.rs`（`list_dir`、`read_file`、`write_file`、`create_file`、`create_dir`、`rename_path`、`delete_path`、`list_files`）、`search.rs`（`search_text`、`replace_in_text`）、`scripts.rs`（`scan_packages`）、`pty.rs`（`pty_list_shells`、`pty_create`、`pty_kill`），以及 `tsc.rs` 内 `detect_umi`/`find_tsc`/`kill_pid_tree` 的同步阻塞调用
  - `search_text` 支持取消与任务版本号（新搜索取消旧搜索 `rg` 进程，防止过期结果覆盖）
  - 保存前磁盘版本校验与 BOM 保留：`write_file` 支持传入 `expected_mtime`（或校验磁盘变更），若磁盘文件已被外部 AI Agent 修改则拒绝静默覆盖并提示冲突；`read_file`/`write_file` 保留 UTF-8 BOM
- [x] **M2 · 编辑器复用与内存收口 + PTY 背压与 Job Object**：
  - 复用 CodeMirror `EditorView`（切换标签不再销毁重建 DOM 与视图），保存/恢复每标签的滚动位置与选区
  - `cm.ts` 为 `editorCache` 增加 LRU 容量上限（如最多缓存 12–20 个非脏标签状态，严禁淘汰未保存脏标签）并限制 `history({ minDepth })` 深度
  - 解除编辑期高频写入 Zustand：不再每 140ms 把整份 `doc.toString()` 写入全局 `tabs` 数组（编辑态仅维护轻量的 `dirty` 标记，保存/切换预览/关闭前按需从 `EditorView` 读取全文），光标位置改为轻量局部/节流更新
  - PTY 端到端背压：`pty.rs` 引入有界缓冲队列（防止 reader 无限 `extend_from_slice`），结合 `terminals.ts` 的 `term.write(data, callback)` 消费确认调节读取节奏，并对未挂载前的 `pendingOut` 设容量上限
  - Windows 进程树绑定：`pty.rs`（及 `tsc.rs` 如适用）在 Windows 上接入 Win32 Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`），保留 `taskkill /T /F` 作为兜底，确保应用异常崩溃也不留孤儿进程
- [x] **M3 · Git 安全加固 + 启动与按需加载收敛**：
  - `git.rs` 增加按仓库粒度的异步写操作互斥锁（`tokio::sync::Mutex`），防止应用内部并发写冲突
  - `git.rs` 的 `detect_operation` 改用 `git rev-parse --git-path` 兼容 Git Worktree
  - `git_resolve_take_local` 改用显式绑定远端 SHA 的 `--force-with-lease=<ref>:<expected-sha>`；破坏性操作（`git_resolve_take_remote`、`git_resolve_take_local`、`git_discard`）前重新校验 HEAD/upstream/冲突状态并在 `git_tests.rs` 补齐单测
  - 启动与按需加载优化：`projectActions.ts` 延迟 `ensureFileList` 到打开 QuickOpen 时触发；`BottomPanel` 仅在首次切换到对应 Tab 时挂载（隐藏终端仍保持后台运行）；`DiffView` / `MarkdownPreview` / `LogView` 等重型模块按需加载；`tsc` 保存与外部变更防抖调整为 2000–3000ms，支持根目录 `references`（`tsc -b --noEmit`）且检查期间在 UI 标记旧诊断为“待更新”

## Phase 0：V1 收尾验证与修补（优先）

目标：把「写完但没实点」的路径逐个过一遍，发现 bug 就地修。

**验证底座（2026-12-19 已建）**：`scripts/verify/` 提供可复用的无头验证脚本，基于真实 Vite 前端 + headless Chrome + Node 侧 mock 后端（真实文件系统与真实 `git` CLI，命令契约对齐 `src-tauri/src`）。运行 `node scripts/verify/all.mjs` 跑全部套件；单个套件：`git-flow.mjs`（Git 日常流）、`conflict.mjs`（冲突三选一/强推/lease 被拒）、`features.mjs`（tsc/热刷新/Umi/monorepo）、`editor.mjs`（文件树/编码保护/终端/搜索/设置/快捷键/Markdown）、`edge.mjs`（空仓库/分离头指针/无上游/中断状态/部分提交删除重命名/二进制 Diff/日志分页与 tag 泳道/关闭未保存标签/tsc 取消刷新/Markdown 热刷新）。注意：mock 后端无法替代真实 Rust 命令路径，涉及真实进程/安装包的项仍需单独确认。

- [x] **Git 日常流界面实测（`git-flow.mjs`，29/29）**：暂存/部分提交（排除未跟踪文件）、工作区 Diff、提交并推送预览、独立推送、Fetch 落后计数、Pull(merge)、Pull(rebase)、新建/切换/删除分支、amend（自动填入上次消息）、丢弃改动、日志面板加载/搜索/详情/提交 Diff、merge 提交泳道图多列与详情
- [x] **冲突三选一与强推实测（`conflict.mjs`，24/24）**：Pull 冲突对话框三选项与二次确认、取消保持现场、覆盖本地（重置为远端）、非快进推送拒绝、未 Fetch 时 lease 拒绝→Fetch 并核对→重新确认、确认后远端被他人推送导致 `--force-with-lease` 被拒且他人提交保留、重新 Fetch 后强推成功
- [x] **TS 诊断 / 热刷新 / Umi / monorepo 实测（`features.mjs`，27/27）**：状态栏错误/警告计数、问题面板分组/过滤/跳转并定位光标、编辑器波浪线、保存后防抖重跑 tsc；Umi 缺少 `src/.umi` 横幅与一键 setup 在终端执行；monorepo 3 个 package 扫描、lockfile 识别（pnpm/yarn/npm）与手动覆盖后运行脚本；外部修改未编辑文件热刷新、已编辑文件冲突提示/不静默覆盖/载入磁盘版本、保存前 mtime 校验冲突提示
- [x] **编辑器/终端/搜索/设置/WebStorm/Markdown 实测（`editor.mjs`，34/34）**：文件树新建/重命名/删除（含取消与已打开标签同步）、GBK/UTF-16/二进制只读保护且原字节未变、Ctrl+S 保存、CRLF 保持、Ctrl+E 只读切换、Alt+Z 自动换行持久化、全局搜索、终端会话/回显/退出码/多行粘贴确认/查找/关闭 `pty_kill`、设置面板、字号快捷键、WebStorm 失败提示并复制路径、Markdown 预览渲染与相对链接
- [x] 真实 Rust 后端路径复核：`cargo test`（47 项）全绿；用户已在 `npm run app:dev` 真实后端下抽检打开项目 → 编辑保存 → Git 提交/推送
- [x] 实际跑一遍 `setup.exe` 安装 → 启动 → 卸载：用户已在真实桌面完成实测
- [x] 补充：分支签出修订（detached HEAD）界面路径、放弃未保存修改关闭标签确认、tsc 手动取消/刷新按钮、Markdown 外部更新实时刷新（已并入 Phase 0.7 的 `edge.mjs` 覆盖）

## Phase 0.5：性能基线度量（Phase 0 之后）

目标：在 Release 构建下对照 `VISION.md` 第 3 节参考目标做一次真实测量，记录硬件与项目规模；只优化实测超标的项，不预先重构。

**实测记录（2026-12-19，`scripts/perf/` 可复用脚本；隐藏桌面 + 临时 WebView2 profile 启动 Release `src-tauri/target/release/balsa.exe`，不干扰真实桌面）**

- 硬件：Intel Core Ultra 9 285H（16 逻辑核）/ 31.4 GB / Windows 11 家庭版 10.0.26300 / WebView2 159.0.4402.55
- 测试项目：`D:\projects\data-share-platform-web`（Umi/React + AntD，`main_lanzhou_bank` 分支）：源码 401 个文件、排除 `node_modules`/`.git` 共 1390 个文件、`node_modules` 2.47 GB、Git 提交 528 个、跟踪文件 289 个
- 方法：内存统计含 `balsa.exe` + WebView2 进程组全部子进程（Working Set、Private Working Set、Private Bytes 三个口径；CDP 驱动组与无调试端口静默组各跑一遍，数值一致）；空闲 CPU 为静置 60s 采样（`PercentProcessorTime / 逻辑核数`），同时给出占单核口径；冷启动为进程创建时刻（`CreateProcessW` 前）到欢迎页按钮完成首帧渲染（3 次）；标签切换为 10 个已缓存源码文件三轮共 30 次 DOM 点击到状态栏路径与 CodeMirror 内容就绪的耗时；Git Log 为点击日志按钮到 200 行提交行与详情“变更文件”出现

| 指标 | 参考目标 | 实测 | 结论 |
|---|---:|---:|---|
| 空工作台内存（工作集 / 专用工作集 / 专用字节） | ≤150 MB | 467 MB / **152.6 MB** / 212 MB | 专用工作集约超 2.6 MB（约 1.7%），工作集口径明显偏高 |
| 正常项目空闲内存（工作集 / 专用工作集 / 专用字节） | ≤300 MB | 537 MB / **218.7 MB** / 277.9 MB | 达标（专用工作集） |
| 空闲 CPU 平均占用（60s） | ≤0.5% | **0.042%** 整机（占单核 0.67%） | 整机口径达标；主要为 WebView2 browser 进程空闲唤醒 |
| 应用冷启动（双击到可交互） | ≤1.5 秒 | **540 ms**（557/540/516） | 达标 |
| 已缓存文件切换（10 标签×3 轮均值） | ≤50 ms | **10 ms**（最大 12 ms） | 达标 |
| 本地 Git Log 首批加载（200 条 + 详情） | ≤500 ms | **356 ms** | 达标 |
| 常驻 Node.js 进程 | 0 个 | **0 个** | 达标 |
| WebView 实例 | 1 个 | **1 个**（browser 1 + renderer 1） | 达标 |
| 进程总数（诊断参考） | — | 7 个（balsa 1 + msedgewebview2 browser/crashpad/gpu/utility×2/renderer） | — |

- 正常项目打开（从提交路径到顶栏出现项目名）43 ms；打开后 `tsc` 首检 6.0 s（项目自身有 27 个既有 TS 错误，非 Balsa 问题）
- 空工作台主要内存来自 WebView2 进程组（专用工作集：browser 25.3 MB、gpu-process 83.0 MB、renderer 26.4 MB、utility 7.2+3.0 MB、crashpad 1.6 MB），Balsa 自身 Rust 主进程仅 6.1 MB；`gpu-process` 占专用工作集一半以上
- 参考 `dist/` 打包：`index-*.js` 1.5 MB（含 CodeMirror 语言包与 xterm 主包），启动时一次性加载
- 空工作台专用工作集（152.6 MB）较参考目标高 2.6 MB（约 1.7%）；经用户确认暂不单独立项优化（超出主要来自 WebView2 固定底盘，可压缩空间有限；后续若有启动路径改造或回归对比，直接复用 `scripts/perf/baseline.mjs` 复测）

- [x] 记录测试机硬件（CPU/内存/系统）与测试项目规模（文件数、`node_modules` 体积、Git 提交数）
- [x] 空工作台内存占用（含 WebView2 进程组）：467 MB WS / 152.6 MB 专用工作集 / 212 MB Private Bytes
- [x] 正常项目空闲内存占用（含 WebView2 进程组）：537 MB WS / 218.7 MB 专用工作集 / 277.9 MB Private Bytes
- [x] 空闲 CPU 平均占用（打开项目静置 60s 采样）：0.042% 整机（0.67% 单核口径）
- [x] 应用冷启动耗时（双击到可交互）：中位数 540 ms
- [x] 已缓存文件切换耗时（连续切换 10 个已打开标签取均值）：10 ms（30 次）
- [x] 本地 Git Log 首批加载耗时：356 ms（200 条 + 详情）
- [x] 常驻 Node.js 进程数（应为 0）与 WebView 实例数（应为 1）：0 / 1
- [x] 根据实测结果定位超标项并单独立项优化（不改动功能面）——已确认：空工作台专用工作集仅高 1.7%（主要来自 WebView2 底盘），暂不立项优化

## Phase 0.6：用户实测反馈修补（下一步，仅修以下 4 项）

目标：修掉用户在真实使用中反馈的 4 个问题，不扩展任何其他功能；每项修完补入 `scripts/verify/` 回归断言并跑 `node scripts/verify/all.mjs` + `npm run typecheck` + `cargo test`。

- [x] **自动保存**：编辑文件后自动保存（不再只靠手动 Ctrl+S 保存；需保留现有外部修改冲突保护，不能静默覆盖磁盘上被外部改过的内容）
- [x] **Git 日志自动刷新**：当前 Git 日志面板不会随仓库变化自动刷新，需要关闭再打开才更新；改为监听文件/仓库变更（复用 `fs-changed` 的 `git` 标记）自动重载日志、分支列表与提交详情
- [x] **文件树「从资源管理器打开」**：左侧文件管理界面中，右键文件、文件夹或空白处均提供「从资源管理器打开」；点击后调用系统默认文件管理器（Windows 用 `explorer.exe`，文件用 `/select,` 定位、目录直接打开），与常见 IDE 行为一致
- [x] **Markdown 预览文本搜索**：Markdown 预览模式下支持最基本的文本查找（至少 Ctrl+F 打开查找框、高亮匹配与上下跳转；不要求替换）
- [x] **文件树复制/粘贴（2026-12-19 补充，用户实测反馈）**：左侧资源管理器中右键文件、文件夹或空白处提供「复制」「粘贴」（未复制时粘贴禁用）；支持文件与文件夹递归复制，粘贴到同名位置自动追加 `(副本)` / `(副本 N)` 序号，禁止复制到自身或自身内部，禁止操作 `.git`；支持 `Ctrl+C` / `Ctrl+V` 快捷键（编辑区/输入框/终端内不拦截）；后端新增 `copy_path` 命令（`async` + `spawn_blocking`），`editor.mjs` 补 10 项断言、`cargo test` 新增 `copy_file_and_dir_tree` 单测
- [x] **Git 待提交面板「从资源管理器打开」（2026-12-19 补充，用户实测反馈）**：提交面板中右键文件行、目录行（按目录分组时）或空白处均提供「从资源管理器打开」；文件用 `explorer.exe /select,` 定位，已删除文件定位其所在目录，目录行/空白处直接打开对应目录（目录行打开该目录，空白处打开项目根目录）；复用 `open_in_explorer` 命令，`git-flow.mjs` 补 4 项断言
- [x] **实测反馈三项修复（2026-12-19 补充）**：文件树 `Ctrl+C`/`Ctrl+V` 改为捕获阶段处理，编辑器聚焦且无选区时复制树选中项、不抢编辑器文本复制与粘贴；保存文件后主动刷新 Git 状态，`fs-changed` 工作区路径变更（即使 `git:false`）也触发 `scheduleGitRefresh`，待提交面板随保存自动刷新；`features.mjs` 补 3 项、`editor.mjs` 补 2 项断言。另注：本机 `release/` 最新安装包为 0.1.4，需重新打包或使用 v0.1.6+ 才能看到新菜单入口
  - 2026-12-19 真机复测沉淀：新增 `scripts/verify/real-app.mjs`，用独立 identifier 构建的 Release 程序 + 真实 Rust 后端 + 隔离隐藏桌面 + CDP 真实键鼠事件验证（`Ctrl+C` 复制/`Ctrl+V` 粘贴/自动保存后 Git 面板自动刷新/右键菜单），11/11 通过。根因核对：用户当时安装的 `D:\Balsa\balsa.exe` 为 v0.1.7（18:25 构建），而 Ctrl+C 与保存后刷新修复随 `49a9d0f` 进入 v0.1.8（18:41 构建），并非代码未生效
  - 2026-12-19 用户反馈「已复制但去任意目录粘贴无效」根因：文件树复制此前只写入应用内内存剪贴板，未写入系统剪贴板。已新增 `copy_paths_to_clipboard` 命令（Windows 用 `CF_HDROP` 写入 UTF-16 路径列表，支持资源管理器/其他程序粘贴），复制时同时写入系统剪贴板；`system.rs` 加 `hdrop_encodes_header_and_wide_paths` 单测，`editor.mjs` 加系统剪贴板路径断言，`real-app.mjs` 用真实 PowerShell `Clipboard::GetFileDropList()` 验证真实剪贴板内容（12/12）

## Phase 0.7：最终 Git 专项 bug 测试与收尾（2026-12-19 已完成，本阶段收尾）

目标：对尚未覆盖的 Git 与界面边界路径做一次集中补测与修补，完成后本阶段结束，不再新增功能。

- [x] 补入 `scripts/verify/` 未覆盖界面路径：分支签出修订（detached HEAD）、放弃未保存修改关闭标签确认、tsc 手动取消/刷新按钮、Markdown 外部更新实时刷新——新增 `scripts/verify/edge.mjs`（48 项）并接入 `all.mjs`
- [x] Git 专项边界测试（后端 `git_tests.rs` + 界面套件）：空仓库/尚无提交、detached HEAD 下各操作提示、未设置 upstream 的分支推送/拉取、重命名与删除文件的部分提交、二进制文件 Diff、多提交分页加载、带 tag/远程分支的泳道图、仓库处于 merge/rebase 中断状态时重复触发 Pull/Push 的提示
  - 修复/增强：`git_log` 空仓库返回空列表不再报错；`git_pull` / `git_push` 在分离头指针、未设置上游、空仓库尚无提交、merge/rebase/cherry-pick/revert 中断状态下返回明确提示（不再落到裸报错）；`git_checkout` 签出修订进入分离头指针时提示「已签出修订 …（分离头指针）」；`mock-backend.mjs` 同步上述契约
  - `git_tests.rs` 新增 5 个边界测试（`empty_repo_edge_cases`、`detached_head_and_no_upstream_edges`、`interrupted_merge_or_rebase_blocks_pull_and_push`、`partial_commit_staged_delete_and_rename_old_side`、`log_refs_tags_remote_branches_and_pagination_bounds`），`cargo test` 55 项全绿
- [x] 全量验证通过：`node scripts/verify/all.mjs`（git-flow 38 + conflict 24 + features 30 + editor 72 + edge 48 共 212 项）、`npm run typecheck`、`cargo test`（55 项）、`npm run build`
- [x] 本阶段收尾：更新路线图状态并提交推送，Phase 0 系列验证/修补/度量全部结束，后续想法等用户补充

## Phase 1：日常体验打磨（V1.1，全部限定在 6 项核心体验内）

- [x] **丢弃改动**：单文件/整个目录/全部「撤销工作区修改」，带危险确认（提交面板工具栏回滚按钮 + 右键菜单 → `git_discard`）
- [x] **分支操作**：顶栏分支弹层搜索、切换本地/远程分支、新建分支、删除本地分支、签出修订（带确认），更新项目/提交/推送/获取全部远端快捷入口
- [x] **编辑器增强**：文件内查找替换（`@codemirror/search` 已装）、跳转行号、多光标/撤销体验检查、大文件性能
  - 2026-12-19 实测反馈补充：CodeMirror `historyKeymap` 在 Windows 只绑定了 `Mod-z` / `Mod-y`，补齐 `Ctrl+Shift+Z` 重做绑定（同时保留 `Ctrl+Y`），`editor.mjs` 与 `real-app.mjs` 各加撤销/重做断言
  - 同一轮补齐**系统剪贴板文件粘贴**：新增 `read_clipboard_files`（Windows `CF_HDROP` 读取）与 `copy_abs_path`（`async` + `spawn_blocking` 把外部文件/文件夹递归复制进项目），文件树右键「粘贴」与 `Ctrl+V` 不再依赖应用内内存剪贴板，可直接粘贴从资源管理器/其他程序复制的任意文件或文件夹，同名自动追加副本序号；`fs_ops.rs` 加单测、`editor.mjs` 加 4 项断言、`real-app.mjs` 用真实 PowerShell 剪贴板验证（16/16）
- [x] **问题面板**：点击问题后编辑器滚动定位高亮、按严重级别筛选
- [x] **终端**：退出码提示、粘贴保护确认、终端内查找
- [x] **搜索面板**：包含/排除路径模式、仅已打开文件过滤
- [x] **设置面板**：仅保留与核心体验相关的轻量项（默认 Shell、主题、tsc 自动检查默认值、字体大小）；不做复杂配置中心
- [x] 快捷键补齐：切换底部面板、切换侧栏 Tab、放大/缩小、关闭当前标签

## Phase 2：分发与发布维护（不新增产品模块）

- [x] GitHub Actions：push main 自动递增补丁版本并 `tauri build`，把安装包与 `latest.json` 附到 GitHub Release（文档改动跳过）
- [x] Tauri 官方 `updater` 插件：签名密钥、`latest.json` 指向 Release，应用内「检查更新 → 下载 → 重启」
- [x] 版本号单一来源：`package.json`、`Cargo.toml`、`tauri.conf.json` 同步脚本
- [x] CI 里跑 `npm run typecheck`、`cargo test`、`cargo clippy`

## Phase 3：候选探索（不在 6 项核心体验内，动手前必须先向用户确认并重新立项）

以下条目只是候选想法，**不得自行推进**；用户确认立项前不要开始实现。当前阶段（Phase 0.6 → 0.7）完成前也不启动本阶段，后续想法等用户补充：

- [ ] 多根目录工作区（可能增加复杂度，需先确认）
- [ ] 命令面板（统一入口：打开文件、搜索、跑脚本、切分支、切主题；需先确认）
- [ ] 按 hunk 暂存/还原（解析 `git diff` 补丁块；需先确认）
- [ ] 文件内「在提交历史中查看 / 逐行 Blame」（需先确认）
- [ ] 通知系统：脚本运行结束、tsc 检查完成的后台提示（需先确认）
- [ ] 可选的「内置 Agent 快捷命令」：把常用终端命令（如启动 AI CLI）做成一键面板（需先确认）

---

## 交接约定

- 每个方向单独开窗口推进，开工前先读 `VISION.md` 并 `git pull`，完成后跑 `npm run typecheck` 与 `cargo test` 再提交推送
- 改动涉及新增 Tauri 命令时：在 `src-tauri/src/lib.rs` 注册，并同步更新 `src/lib/api.ts` 与 `src/types.ts`
- 界面改动优先用后台无窗口方式实测（独立端口的 headless 浏览器/测试），严禁使用 `windows-mcp` 等抢占用户鼠标、键盘或窗口焦点的工具；不要只看类型检查通过就收工
- 新需求先过 `VISION.md` 第 5 节自检 3 问；命中红线或超出 6 项核心体验时先停下征求用户确认
