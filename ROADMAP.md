# Balsa 路线图

> 给后续开发窗口的交接文档。**动手前必读 [VISION.md](VISION.md)**（核心愿景与防偏离约束，优先级高于本路线图）。V1（模块 A–G）已完成，以下是待验证项、后续迭代方向和非目标；本路线图不得偏离 `VISION.md` 的 6 项核心体验与红线。

## 当前状态

- **已完成**：模块 A 项目/文件/搜索/编辑器、B 按需 tsc 类型检查、C 内置 PTY 终端、D 包管理与脚本、E Git 提交/推送/Diff、F 冲突三选一处理、G 提交历史泳道图；Git 界面按 WebStorm New UI 重构（左侧提交工具窗口、顶栏项目/分支弹层与 VCS 按钮、推送预览对话框、底部 Git/日志工具窗口、Diff 工具栏与并排/统一视图）；新增丢弃改动、修正上次提交（amend）、分支切换/新建/删除/签出修订；V1.1 日常体验：问题面板严重级别筛选与跳转高亮、终端退出码提示/多行粘贴保护/终端内查找、搜索包含与排除 glob 及仅已打开文件过滤、轻量设置面板（主题/默认 Shell/tsc 自动检查/编辑器字号）、字号缩放与常用快捷键；V1 收尾（Git 后端）：新增 `git_tests.rs` 集成测试，用真实临时仓库 + bare 远端覆盖状态/部分提交/amend/丢弃/提交推送/fetch/pull(merge、rebase)/冲突与 force-with-lease/日志筛选分页/分支与远端跟踪/提交详情与 Diff（合并提交、重命名、二进制）；修复合并提交详情文件列表为空、部分提交已暂存删除或重命名旧路径报 pathspec 错误（重命名只提交新文件）、远端嵌套分支（`origin/feature/x`）签出被拒；编辑器语法高亮按细粒度标签分色（关键词/标签/属性/类型/常量等，参考 WebStorm 的区分方式），Claude 主题配色取自 Anthropic 品牌色系（暖纸底 + 陶土/橄榄/牛皮纸/天蓝/仙人掌青/石楠灰）；编辑器打开文件默认进入编辑模式（仍可用 `Ctrl+E` 切回只读），只读状态输入时给出提示；编辑器调整：读写文件统一归一化换行符并按原 EOL（CRLF/LF）保存还原，状态栏显示 EOL 与自动检测的缩进（Tab/空格宽度），支持 `Alt+Z` 或状态栏按钮切换自动换行并持久化
- **已验证**：`tsc --noEmit`、`vite build`、`cargo test`（19 个单测，含 7 个 Git 集成测试与 2 个 EOL 单测）通过；界面冒烟验证过打开项目、文件树、快速打开、编辑器、脚本面板、内置终端；WebStorm 风格 Git 界面已在实际 dev 窗口里确认浅色主题下的提交面板、顶栏与 Diff 工具栏正常渲染（日志底部工具窗口、分支弹层、推送对话框、丢弃/分支操作尚未实点）
- **尚未在真实界面里实测**：底部日志工具窗口、分支弹层、推送对话框、丢弃改动/新建删除分支/amend、Log 泳道图、冲突处理对话框（含 `--force-with-lease` 被拒分支，后端流程已由集成测试覆盖）、WebStorm 唤起、Umi 缺失 `src/.umi` 提示、monorepo 多 `package.json`、V1.1 新增的设置面板/终端查找与退出码/搜索过滤/快捷键、`setup.exe` 安装/卸载流程

## 开发速查

```powershell
npm run app:dev     # Vite HMR + Rust 自动重编，弹出调试窗口（与正式版互不干扰）
npm run app:build   # 重新打包，产物在 src-tauri/target/release/bundle/ 与 release/
npm run typecheck   # 前端类型检查
cargo test --manifest-path src-tauri/Cargo.toml
```

- Rust 工具链为本机 `stable-x86_64-pc-windows-gnu` + `~/.local/mingw/mingw64/bin`，`scripts/run-tauri.mjs` 会自动补 `PATH`
- `src-tauri/Cargo.toml` 的 `crate-type` 必须是 `["staticlib", "rlib"]`，加回 `cdylib` 会在 GNU ld 下报 `export ordinal too large`
- 绿色版 `balsa.exe` 需要与 `WebView2Loader.dll` 同目录（安装包会自动带上）
- 调试窗口与安装版各自独立存储（localStorage 按 origin 隔离）

### 必须守住的约束（与 `VISION.md` 同步）

- 技术栈锁死：Tauri v2 稳定版 + Rust + React/TS/Tailwind + CodeMirror 6 + `@xterm/xterm`
- Git 一律走系统 `git` CLI 异步执行，**不引入 libgit2 / git2**
- 不常驻语言服务，`tsc --noEmit --pretty false` 按需运行后退出
- 终端输出走 `tauri::ipc::Channel` 原始字节 + 短间隔合帧，不用 `emit`；默认 DOM 渲染器，限制 `scrollback`；关闭/退出清理整棵 PTY 进程树
- Windows 后台子进程 `CREATE_NO_WINDOW = 0x08000000`
- 破坏性 Git 操作必须二次确认；错误不吞，展示完整原始输出
- 不加持续的无意义 CSS/SVG 动画
- `src-tauri/Cargo.toml` 的 `crate-type` 必须是 `["staticlib", "rlib"]`（见开发速查）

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

- [ ] **文件树文件操作**：新建文件 / 目录、重命名、删除（破坏性操作二次确认，完成后刷新文件树与 Git 状态，已打开标签同步路径或给出提示）
- [ ] **非 UTF-8 保护**：读取文件严格校验 UTF-8，不再用 `from_utf8_lossy` 静默替换；检测到 GBK / UTF-16 等非 UTF-8 内容时明确提示并禁止编辑保存，避免把原文件写坏
- [ ] **编辑器真机验证**：自动换行 / EOL / 缩进状态栏、tsc 波浪线悬停与跳转、外部修改提示与热刷新

## Phase 0：V1 收尾验证与修补（优先）

目标：把「写完但没实点」的路径逐个过一遍，发现 bug 就地修。

- [ ] 建一个临时测试仓库，走通：暂存/取消暂存/全选、工作区 Diff 与提交 Diff、提交、提交并推送、独立推送、Fetch、Pull（merge / rebase 两种）（后端已由 `git_tests.rs` 覆盖，待界面实点）
- [ ] 制造一次合并冲突：验证冲突文件徽章、冲突对话框三个选项、取消后仓库状态不变；制造远端新提交验证 `--force-with-lease` 被拒后的二次确认流程（后端流程已由 `git_tests.rs` 覆盖，待界面实点）
- [ ] 构造带 merge 的提交历史：验证 Log 泳道图分叉/合流、分支筛选、关键字/作者搜索、分页加载、点文件看 Diff（后端日志/筛选/分页/合并提交详情已由 `git_tests.rs` 覆盖，待界面实点）
- [ ] 在带 TS 报错的项目里验证：波浪线、悬停提示、问题面板分组/过滤/跳转、保存后防抖重跑、手动取消/刷新、TS 7 原生输出
- [ ] 验证 Umi 项目缺失 `src/.umi` 时的提示与一键 `max setup` / `umi setup`
- [ ] 验证 monorepo 多 `package.json` 扫描、包管理器识别优先级与手动覆盖、脚本标签复用
- [ ] 验证外部修改磁盘文件时：未编辑标签自动刷新、已编辑标签的外部变更提示、文件树/Git 徽章热更新
- [ ] 实际跑一遍 `setup.exe` 安装 → 启动 → 卸载（确认开始菜单/桌面快捷方式、WebView2Loader.dll 齐全）
- [ ] 验证 WebStorm 唤起失败时的兜底（复制路径 + 提示）

## Phase 1：日常体验打磨（V1.1，全部限定在 6 项核心体验内）

- [x] **丢弃改动**：单文件/整个目录/全部「撤销工作区修改」，带危险确认（提交面板工具栏回滚按钮 + 右键菜单 → `git_discard`）
- [x] **分支操作**：顶栏分支弹层搜索、切换本地/远程分支、新建分支、删除本地分支、签出修订（带确认），更新项目/提交/推送/获取全部远端快捷入口
- [x] **编辑器增强**：文件内查找替换（`@codemirror/search` 已装）、跳转行号、多光标/撤销体验检查、大文件性能
- [x] **问题面板**：点击问题后编辑器滚动定位高亮、按严重级别筛选
- [x] **终端**：退出码提示、粘贴保护确认、终端内查找
- [x] **搜索面板**：包含/排除路径模式、仅已打开文件过滤
- [x] **设置面板**：仅保留与核心体验相关的轻量项（默认 Shell、主题、tsc 自动检查默认值、字体大小）；不做复杂配置中心
- [x] 快捷键补齐：切换底部面板、切换侧栏 Tab、放大/缩小、关闭当前标签

## Phase 2：分发与发布维护（不新增产品模块）

- [ ] GitHub Actions：push tag / main 时自动 `tauri build`，把安装包附到 GitHub Release
- [ ] Tauri 官方 `updater` 插件：签名密钥、`latest.json` 指向 Release，应用内「检查更新 → 下载 → 重启」
- [ ] 版本号单一来源：`package.json`、`Cargo.toml`、`tauri.conf.json` 同步脚本
- [ ] CI 里跑 `npm run typecheck`、`cargo test`、`cargo clippy`

## Phase 3：候选探索（不在 6 项核心体验内，动手前必须先向用户确认并重新立项）

以下条目只是候选想法，**不得自行推进**；用户确认立项前不要开始实现：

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
