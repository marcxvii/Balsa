# Balsa 路线图

> 给后续开发窗口的交接文档。V1（模块 A–G）已完成并推送，以下是待验证项、后续迭代方向和非目标。

## 当前状态

- **已完成**：模块 A 项目/文件/搜索/编辑器、B 按需 tsc 类型检查、C 内置 PTY 终端、D 包管理与脚本、E Git 提交/推送/Diff、F 冲突三选一处理、G 提交历史泳道图
- **已验证**：`tsc --noEmit`、`vite build`、`cargo check` / `cargo test`（4 个单测）/ `cargo build`、`tauri build` 产包；界面冒烟验证过打开项目、文件树、快速打开、编辑器、脚本面板、内置终端
- **尚未在真实界面里实测**：Git 提交面板、Log 泳道图、冲突处理对话框（含 `--force-with-lease` 被拒分支）、WebStorm 唤起、Umi 缺失 `src/.umi` 提示、monorepo 多 `package.json`、`setup.exe` 安装/卸载流程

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

### 必须守住的 V1 约束

- Git 一律走系统 `git` CLI 异步执行，**不引入 libgit2 / git2**
- 不常驻语言服务，`tsc --noEmit --pretty false` 按需运行后退出
- 终端输出走 `tauri::ipc::Channel` 原始字节 + 短间隔合帧，不用 `emit`
- Windows 后台子进程 `CREATE_NO_WINDOW = 0x08000000`；关闭/退出终止整棵 PTY 进程树
- 破坏性 Git 操作必须二次确认；错误不吞，展示完整原始输出
- 冲突处理不做三栏合并编辑器；不做持续 CSS/SVG 动画

### 非目标（除非重新立项，否则不要做）

LSP、Changelists、Shelf、交互式 Rebase、Submodule UI、GPG UI、三栏合并编辑器

---

## Phase 0：V1 收尾验证与修补（优先）

目标：把「写完但没实点」的路径逐个过一遍，发现 bug 就地修。

- [ ] 建一个临时测试仓库，走通：暂存/取消暂存/全选、工作区 Diff 与提交 Diff、提交、提交并推送、独立推送、Fetch、Pull（merge / rebase 两种）
- [ ] 制造一次合并冲突：验证冲突文件徽章、冲突对话框三个选项、取消后仓库状态不变；制造远端新提交验证 `--force-with-lease` 被拒后的二次确认流程
- [ ] 构造带 merge 的提交历史：验证 Log 泳道图分叉/合流、分支筛选、关键字/作者搜索、分页加载、点文件看 Diff
- [ ] 在带 TS 报错的项目里验证：波浪线、悬停提示、问题面板分组/过滤/跳转、保存后防抖重跑、手动取消/刷新、TS 7 原生输出
- [ ] 验证 Umi 项目缺失 `src/.umi` 时的提示与一键 `max setup` / `umi setup`
- [ ] 验证 monorepo 多 `package.json` 扫描、包管理器识别优先级与手动覆盖、脚本标签复用
- [ ] 验证外部修改磁盘文件时：未编辑标签自动刷新、已编辑标签的外部变更提示、文件树/Git 徽章热更新
- [ ] 实际跑一遍 `setup.exe` 安装 → 启动 → 卸载（确认开始菜单/桌面快捷方式、WebView2Loader.dll 齐全）
- [ ] 验证 WebStorm 唤起失败时的兜底（复制路径 + 提示）

## Phase 1：日常体验打磨（V1.1）

- [ ] **丢弃改动**：单文件/整个目录/全部「撤销工作区修改」，带危险确认
- [ ] **分支操作**：顶栏切换分支、新建分支、删除本地分支（带确认）
- [ ] **Stash**：保存/列表/应用/弹出（可选，看实际使用频率）
- [ ] **编辑器增强**：文件内查找替换（`@codemirror/search` 已装）、跳转行号、多光标/撤销体验检查、大文件性能
- [ ] **问题面板**：点击问题后编辑器滚动定位高亮、按严重级别筛选
- [ ] **终端**：退出码提示、命令历史/粘贴保护确认、终端内查找
- [ ] **搜索面板**：包含/排除路径模式、仅已打开文件过滤
- [ ] **设置面板**：默认 Shell、主题、tsc 自动检查默认值、字体大小
- [ ] 快捷键补齐：切换底部面板、切换侧栏 Tab、放大/缩小、关闭当前标签

## Phase 2：分发与自更新

- [ ] GitHub Actions：push tag / main 时自动 `tauri build`，把安装包附到 GitHub Release
- [ ] Tauri 官方 `updater` 插件：签名密钥、`latest.json` 指向 Release，应用内「检查更新 → 下载 → 重启」
- [ ] 版本号单一来源：`package.json`、`Cargo.toml`、`tauri.conf.json` 同步脚本
- [ ] CI 里跑 `npm run typecheck`、`cargo test`、`cargo clippy`

## Phase 3：进阶效率（按需）

- [ ] 多根目录工作区 / 最近项目快速切换优化
- [ ] 命令面板（统一入口：打开文件、搜索、跑脚本、切分支、切主题）
- [ ] 按 hunk 暂存/还原（解析 `git diff` 补丁块）
- [ ] 文件内「在提交历史中查看 / 逐行 Blame」
- [ ] 通知系统：脚本运行结束、tsc 检查完成的后台提示
- [ ] 可选的「内置 Agent 快捷命令」：把常用终端命令（如启动 AI CLI）做成一键面板

---

## 交接约定

- 每个方向单独开窗口推进，开工前先 `git pull`，完成后跑 `npm run typecheck` 与 `cargo test` 再提交推送
- 改动涉及新增 Tauri 命令时：在 `src-tauri/src/lib.rs` 注册，并同步更新 `src/lib/api.ts` 与 `src/types.ts`
- 界面改动优先用 `npm run app:dev` 实测，不要只看类型检查通过就收工
