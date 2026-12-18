# Balsa 项目约定

开工前先读 [VISION.md](VISION.md)（核心愿景与防偏离约束）和 [ROADMAP.md](ROADMAP.md)；与路线图或其他想法冲突时，以 `VISION.md` 为准。

- 功能只围绕 `VISION.md` 第 2 节的 6 项核心体验推进；按 Roadmap 小步走，每阶段构建/测试验证后停下等用户确认，不要一口气做完所有模块。
- 严守住 `VISION.md` 第 4 节红线：不做三栏冲突合并、常驻 tsserver/LSP/补全/跳转定义/重构/调试器、Changelists/Shelf/交互式 Rebase/Submodule/GPG UI、过度抽象/插件系统/复杂配置中心、复古密排 UI。
- 技术栈与资源红线：Tauri v2 + Rust + React/TS/Tailwind + Zustand + CodeMirror 6 + xterm；Rust 耗时命令走 `async` + `spawn_blocking` 不阻塞主线程；编辑器优先复用 `EditorView` 且高频数据不写全局状态；保存前校验磁盘版本防覆盖外部修改；终端走 `Channel` + 有界背压 + DOM 默认渲染 + Windows Job Object 清理进程树；Git 走原生 `git` CLI（禁止 libgit2/git2）+ 写操作串行锁 + `--git-path` + 显式 `--force-with-lease=<ref>:<expected-sha>`；不常驻语言服务；不吞原始报错。
- 新增模块、依赖或大幅调整结构前，先过 `VISION.md` 第 5 节自检 3 问；任一项不过关就停下先问用户。
- 完成标准与构建命令见 [ROADMAP.md](ROADMAP.md)（`npm run typecheck`、`npm run build`、`cargo test --manifest-path src-tauri/Cargo.toml` 为基本验证，每个 Milestone 同步核查内存泄漏、CPU 异常占用与子进程残留；Release 性能参考口径见 `VISION.md` 第 3 节）。
- 界面/功能验证严禁使用 `windows-mcp` 或任何会抢占用户真实鼠标、键盘、窗口焦点的桌面自动化工具；必须走后台无窗口方式（headless 浏览器、自动化测试、日志或独立端口），不得干扰用户正常使用电脑。
