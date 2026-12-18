# Balsa

轻量级前端项目工作台，面向「配合 AI Coding Agent 日常写业务代码」的场景，替代重型 IDE 的高频操作：看文件、搜代码、跑终端、查类型错误、跑脚本、提交代码、处理分支冲突、看提交历史。

基于 **Tauri v2 + React + TypeScript + Tailwind CSS + CodeMirror 6**，安装包小、启动快、内存占用低。

> 产品愿景、6 项核心体验与防偏离红线见 [VISION.md](VISION.md)，开发前必读。

## 功能模块

### 项目与文件（A）
- 打开本地目录 / 仓库，记录最近项目
- 可折叠文件树：Git 变更标记、冲突标记、TypeScript 错误红点数量（文件及目录聚合）
- 识别 `node_modules/.bin/tsc`、`package.json`、`src/.umi` 等前端目录与配置
- `Ctrl/Cmd + P` 模糊跳转文件
- 全局文本搜索：优先调用系统 `rg`（ripgrep），无 `rg` 时使用 Rust 内置回退实现；默认排除 `node_modules`、`.git`、`dist`、`build`、`src/.umi`
- 多标签 CodeMirror 6 编辑器：行号、语法高亮、JSX 标签自动闭合
- 默认只读预览，一键切换编辑 / 保存（`Ctrl/Cmd + S`）
- 外部磁盘改动自动刷新未修改的标签页；已编辑文件检测外部变更并提示

### TypeScript 类型检查（B）
- 优先使用项目本地 `node_modules/.bin/tsc`（Windows 兼容 `.cmd`），回退全局 `tsc`，缺失时给出安装提示
- 以 `tsc --noEmit --pretty false` 按需执行后退出，不常驻语言服务；兼容 TS ≤ 6 与原生 TS 7 输出格式
- 打开项目时异步检查（可在状态栏关闭自动检查），保存 TS/TSX/JS/JSX/配置文件后防抖重跑，新检查开始前自动取消上一次
- 解析 `文件路径(行,列): error TSxxxx: 描述`，兼容 Windows 盘符路径、反斜杠与多行续写
- 编辑器内波浪线 + 悬停提示；底部「问题」面板支持分组、过滤、点击跳转到具体行列
- 检测 Umi 项目：`src/.umi` 缺失时在问题面板提示，一键在终端执行 `max setup` / `umi setup`

### 内置终端（C）
- Rust 侧基于 `portable-pty` 管理多会话（创建 / 输入 / 调整大小 / 关闭）
- Tauri v2 `tauri::ipc::Channel` 传输原始字节并按短间隔（12ms / 48KB）合帧，不经过事件系统
- 底部可拖拽调整高度、可折叠；折叠不销毁 PTY，切换标签保留会话
- 新建 / 切换 / 重命名 / 关闭 / 清屏；默认工作目录为项目根目录；支持 Shell 检测与切换
- ANSI 色彩、`Ctrl+C`、复制粘贴、防抖 resize；`scrollback` 固定 4000
- 关闭标签或退出应用时终止整棵 PTY 进程树（Windows `taskkill /T /F`）；子进程统一 `CREATE_NO_WINDOW`
- 可选 WebGL 渲染（`@xterm/addon-webgl`），上下文丢失时自动回退

### 包管理器与脚本（D）
- 递归扫描所有 `package.json`（跳过 `node_modules`/`.git`/`dist`/`build`，根目录优先，支持 monorepo），热更新
- 包管理器识别：优先 `packageManager` 字段，否则按锁文件优先级 `pnpm-lock.yaml` → `yarn.lock` → `bun.lock`/`bun.lockb` → `package-lock.json` → 默认 `npm`；支持手动覆盖
- 脚本面板按 package 分组（定义顺序 / 字母排序）、过滤、运行、跳转到源码行
- `package.json` 的 `scripts` 行左侧提供播放按钮
- 运行脚本复用内置终端：同名同目录脚本标签复用（先 `Ctrl+C` 中断），否则新建

### Git 日常操作（E）
- WebStorm New UI 风格布局：顶栏项目切换器 + 分支弹层（搜索分支和操作、最近/本地/远程分组、切换/新建/删除分支、签出修订、更新/提交/推送入口）与 VCS 更新/提交/推送按钮
- 左侧提交工具窗口：「更改 / 未进行版本管理的文件」分组、三态复选框、按目录/平铺两种视图、工具栏刷新/查看差异/回滚改动/切换分组
- 底部提交区：修正（amend）、上次提交选择、提交信息、提交 / 提交并推送、提交选项菜单
- 丢弃工作区改动（单文件/分组/全部，二次确认）、修正上次提交、推送前预览对话框（分支映射、提交列表、变更文件树）
- 点击文件查看基于 `@codemirror/merge` 的 Diff：支持并排/统一视图切换、差异上下跳转、提交内文件切换、差异数量
- 「日志: <分支>」底部工具窗口：左侧 HEAD/本地/远程分支树，中间提交泳道图表格 + 分支/用户/日期筛选，右侧变更文件树与提交详情
- 原生 `git` CLI 异步调用（不使用 libgit2），所有错误原始输出完整展示

### 分支冲突处理（F）
检测到冲突或进行中的合并 / 变基时提供三选一对话框（附受影响文件列表）：

1. **用远端覆盖本地**：二次确认后中止当前合并/变基 → `git fetch` → `git reset --hard origin/<branch>`（或跟踪上游）
2. **用本地覆盖远端**：二次确认后中止当前合并/变基 → `git push --force-with-lease`（绝不使用裸 `--force`）；若远端有新提交被拒绝，引导先 Fetch 核对再确认
3. **取消**：保持仓库原状，不执行任何中止操作

对话框中附带「在 WebStorm 中打开项目」按钮：自动探测 Windows `webstorm64.exe` / Toolbox 脚本、macOS `webstorm` / Toolbox 脚本 / `open -na "WebStorm.app"`；未找到时复制项目路径并提示。

### 提交历史（G）
- 底部「日志」工具窗口：左侧 HEAD / 本地 / 远程分支树，SVG 分支泳道图 + 提交表格（标题、分支/标签徽章、作者、`YYYY/M/D HH:mm` 日期）
- 分支选择、关键字 / 作者搜索、日期筛选、每页 200 条分页
- 右侧详情面板展示变更文件目录树与作者/时间/完整哈希/提交说明，点击文件打开提交 Diff 并可在文件间切换

### 分发与更新
- 版本号单一来源：`npm run version:sync <version>` 同步 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`；`npm run version:check` 校验一致
- `.github/workflows/ci.yml`：push main / PR 时跑版本校验、`typecheck`、`build`、`cargo test`、`cargo clippy -- -D warnings`
- `.github/workflows/release.yml`：推送 `v*` tag 用 `tauri-action` 构建 NSIS 安装包并发布 GitHub Release 与 `latest.json`；push main 构建滚动开发版 `main-latest`（不上传更新清单）
- Tauri 官方 `updater` 插件：设置面板中「检查更新 → 下载并安装 → 自动重启」，签名校验基于 `~/.tauri/balsa.key`（CI 使用仓库 Secret `TAURI_SIGNING_PRIVATE_KEY`）

## 技术栈

| 层 | 技术 |
| --- | --- |
| 桌面壳 | Tauri v2（`tauri` 2.x / `@tauri-apps/cli` 2.x） |
| 前端 | React 19、TypeScript、Vite、Tailwind CSS v4、zustand |
| 编辑器 | CodeMirror 6（`@codemirror/lint`、`@codemirror/merge` 等，统一去重到单一 `@codemirror/view`） |
| 终端 | `@xterm/xterm` 6 + `@xterm/addon-fit` + 可选 `@xterm/addon-webgl` |
| 后端 | Rust、`portable-pty`、`notify`、`tokio::process`、`serde` |

## 环境要求

- Node.js 20+ 与 npm
- Rust 稳定版工具链（`rustup`）
- 系统原生 `git`（Git 功能依赖命令行）
- 平台构建依赖参考 [Tauri v2 文档](https://v2.tauri.app/start/prerequisites/)：
  - Windows：MSVC 或 GNU 工具链 + WebView2
  - macOS：Xcode Command Line Tools
  - Linux：`webkit2gtk-4.1` 等
- 可选：`rg`（ripgrep，全局搜索加速）

## 开发与构建

```bash
npm install
npm run app:dev       # 开发模式：Vite 热更新 + 自动编译并启动桌面窗口
npm run app:build     # 构建发布包：NSIS 安装程序(.exe)
```

构建产物位置：

- 安装包：`src-tauri/target/release/bundle/nsis/Balsa_<version>_x64-setup.exe`
- 免安装可执行文件：`src-tauri/target/release/balsa.exe`

安装向导会提供默认勾选的集成选项：将“通过 Balsa 打开”添加到文件/文件夹右键菜单，并将 Balsa 设为 `.txt`、`.json`、`.md` 等常见文本文件的默认打开方式（Windows 10/11 的默认应用若被系统锁定，可在“设置 → 默认应用”中选择 Balsa）。

### 日常开发：实时更新并测试

`npm run app:dev` 同时负责两件事：

- **前端实时更新**：启动 Vite 开发服务器（`http://localhost:1420`），修改 `src/` 下的 React / CSS 代码后窗口内立即热更新（HMR），不用重启
- **Rust 自动重编**：修改 `src-tauri/` 下的 Rust 代码时，Tauri CLI 自动重新编译并重启调试窗口

日常节奏：

1. 写代码：保持 `npm run app:dev` 的终端开着，保存即生效
2. 调试窗口（`src-tauri/target/debug/balsa.exe`）与已安装的正式版相互独立，随便折腾不影响日常使用
3. 想更新日常使用的版本时，执行 `npm run app:build`，运行新生成的 `-setup.exe` 覆盖安装（最近项目、主题等本地配置保留）

其他脚本：

```bash
npm run typecheck      # 前端 TypeScript 类型检查
npm run build          # 仅构建前端（tsc --noEmit && vite build）
cargo test --manifest-path src-tauri/Cargo.toml   # 运行 Rust 单元测试
```

> 说明：`scripts/run-tauri.mjs` 只是在调用 Tauri CLI 前把本机 `~/.cargo/bin` 和 `~/.local/mingw/mingw64/bin`（若存在）加入 `PATH`，保证在没配置过 Rust 环境变量的终端里也能直接跑；其他机器上等价于直接运行 `npx tauri dev` / `npx tauri build`。

## 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl/Cmd + P` | 模糊查找并打开文件 |
| `Ctrl/Cmd + S` | 保存当前编辑中的文件 |
| `Ctrl/Cmd + B` | 显示 / 隐藏侧边栏 |
| `Ctrl/Cmd + K` | 打开提交面板并聚焦提交信息 |
| `Ctrl/Cmd + Shift + K` | 打开推送预览对话框 |
| `Ctrl/Cmd + T` | 更新项目（Pull，merge 或 rebase） |
| `Ctrl/Cmd + Alt + N` | 新建分支 |
| `Esc` | 关闭快速打开、弹窗 |
| 终端内 `Ctrl+Shift+C` / `Cmd+C` | 复制选中内容 |
| 终端内 `Ctrl/Cmd + V` | 粘贴 |

## 目录结构

```
balsa/
├── src/                      # 前端
│   ├── App.tsx               # 布局、全局快捷键、主题
│   ├── components/           # 顶栏、活动栏、侧边栏、编辑器、终端、Git/Log、对话框等
│   ├── lib/                  # api 封装、zustand store、终端管理、文件/tsc/git/包脚本动作、CodeMirror 辅助
│   └── index.css             # Tailwind v4 主题与组件样式
└── src-tauri/                # Rust 后端
    ├── src/
    │   ├── fs_ops.rs         # 目录读取、文件读写、项目列表
    │   ├── search.rs         # rg 优先 + 内置回退搜索
    │   ├── pty.rs            # portable-pty 会话与 Channel 分帧
    │   ├── tsc.rs            # tsc 查找、执行、输出解析
    │   ├── scripts.rs        # package.json 扫描、包管理器识别、scripts 行定位
    │   ├── git.rs            # 原生 git CLI 封装与 porcelain v2 / log 解析
    │   ├── watcher.rs        # notify 文件监听
    │   ├── webstorm.rs       # WebStorm 探测与启动
    │   └── lib.rs            # Tauri 命令注册与退出清理
    └── tauri.conf.json
```

## 设计约束

完整愿景与防偏离约束见 [VISION.md](VISION.md)（最高优先级，冲突时以其为准）：

- 技术栈锁死：Tauri v2 稳定版 + Rust + React/TS/Tailwind + CodeMirror 6 + `@xterm/xterm`
- Git 操作全部通过系统 `git` CLI 异步执行，不引入 libgit2 / git2
- 不常驻 TypeScript 语言服务，按需运行 `tsc` 后立即退出
- 终端字节流走 `tauri::ipc::Channel`，短间隔合帧，不使用 `emit`；默认 DOM 渲染器并限制 `scrollback`；关闭/退出清理整棵进程树
- 冲突处理不提供三栏合并编辑器
- 不做：常驻 `tsserver` / 重型 LSP、代码补全、跳转到定义、智能重构、断点调试器；Changelists、Shelf、交互式 Rebase、Submodule、GPG UI；过度抽象层、插件系统、复杂配置中心；复古密排 UI
- 错误不吞：Git / tsc 等命令的完整原始输出直接展示

## 路线图

后续迭代方向与交接说明见 [ROADMAP.md](ROADMAP.md)，产品愿景与红线见 [VISION.md](VISION.md)。

## 备注

- `src-tauri/Cargo.toml` 中库的 `crate-type` 为 `["staticlib", "rlib"]`：在 Windows GNU 工具链下构建 `cdylib` 会触发 `export ordinal too large` 链接错误，桌面应用构建无需 `cdylib`。
