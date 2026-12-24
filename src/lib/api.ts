import { invoke } from "@tauri-apps/api/core";
import type {
  CommitDetail,
  DiffResult,
  DirEntryInfo,
  DiscardItem,
  GitBranches,
  GitOpResult,
  GitStatus,
  CommitInfo,
  LaunchTarget,
  PackageInfo,
  PtyInfo,
  ReadFileResult,
  ReplaceResult,
  RepoSnapshot,
  SearchResult,
  ShellInfo,
  TsCheckResult,
  WriteFileResult,
} from "../types";

export const api = {
  listDir: (root: string, rel: string) => invoke<DirEntryInfo[]>("list_dir", { root, rel }),
  readFile: (root: string, rel: string) => invoke<ReadFileResult>("read_file", { root, rel }),
  writeFile: (
    root: string,
    rel: string,
    content: string,
    eol: "lf" | "crlf",
    bom = false,
    expectedMtime: number | null = null,
  ) => invoke<WriteFileResult>("write_file", { root, rel, content, eol, bom, expectedMtime }),
  createFile: (root: string, rel: string) => invoke<string>("create_file", { root, rel }),
  createDir: (root: string, rel: string) => invoke<string>("create_dir", { root, rel }),
  renamePath: (root: string, rel: string, newRel: string) => invoke<string>("rename_path", { root, rel, newRel }),
  deletePath: (root: string, rel: string) => invoke<void>("delete_path", { root, rel }),
  copyPath: (root: string, srcRel: string, destRel: string) =>
    invoke<string>("copy_path", { root, srcRel, destRel }),
  copyAbsPath: (root: string, srcAbs: string, destRel: string) =>
    invoke<{ path: string; is_dir: boolean }>("copy_abs_path", { root, srcAbs, destRel }),
  listFiles: (root: string) => invoke<string[]>("list_files", { root }),
  searchText: (
    root: string,
    query: string,
    regex: boolean,
    caseSensitive: boolean,
    include: string | null = null,
    exclude: string | null = null,
  ) => invoke<SearchResult>("search_text", { root, query, regex, caseSensitive, include, exclude }),
  replaceInText: (
    root: string,
    query: string,
    replacement: string,
    regex: boolean,
    caseSensitive: boolean,
    include: string | null = null,
    exclude: string | null = null,
  ) =>
    invoke<ReplaceResult>("replace_in_text", {
      root,
      query,
      replacement,
      regex,
      caseSensitive,
      include,
      exclude,
    }),
  watchProject: (root: string) => invoke<void>("watch_project", { root }),
  unwatchProject: () => invoke<void>("unwatch_project"),
  openProjectWindow: (root: string, filePath: string | null = null) =>
    invoke<void>("open_project_window", { root, filePath }),
  focusProjectWindow: (root: string, filePath: string | null = null) =>
    invoke<boolean>("focus_project_window", { root, filePath }),
  registerWindowProject: (root: string) => invoke<void>("register_window_project", { root }),
  unregisterWindowProject: () => invoke<void>("unregister_window_project"),
  takeWindowProject: () => invoke<string | null>("take_window_project"),
  setWindowTitle: (title: string) => invoke<void>("set_window_title", { title }),

  scanPackages: (root: string) => invoke<PackageInfo[]>("scan_packages", { root }),

  gitStatus: (root: string) => invoke<GitStatus>("git_status", { root }),
  gitFetch: (root: string) => invoke<GitOpResult>("git_fetch", { root }),
  gitPull: (root: string, mode: "merge" | "rebase") => invoke<GitOpResult>("git_pull", { root, mode }),
  gitCommit: (root: string, message: string, paths: string[] | null, stageAll: boolean, amend = false) =>
    invoke<GitOpResult>("git_commit", { root, message, paths, stageAll, amend }),
  gitPush: (root: string) => invoke<GitOpResult>("git_push", { root }),
  gitCommitAndPush: (root: string, message: string, paths: string[] | null, stageAll: boolean, amend = false) =>
    invoke<GitOpResult>("git_commit_and_push", { root, message, paths, stageAll, amend }),
  gitPreviewDiscardAll: (root: string) =>
    invoke<[GitStatus["files"], string]>("git_preview_discard_all", { root }),
  gitDiscardAll: (root: string, token: string) => invoke<GitOpResult>("git_discard_all", { root, token }),
  gitDiscard: (root: string, items: DiscardItem[], expected: RepoSnapshot | null = null) =>
    invoke<GitOpResult>("git_discard", { root, items, expected }),
  gitCheckout: (root: string, target: string, remote = false) =>
    invoke<GitOpResult>("git_checkout", { root, target, remote }),
  gitCreateBranch: (root: string, name: string, checkout = true) =>
    invoke<GitOpResult>("git_create_branch", { root, name, checkout }),
  gitDeleteBranch: (root: string, name: string, force = false) =>
    invoke<GitOpResult>("git_delete_branch", { root, name, force }),
  gitResolveTakeRemote: (root: string, expected: RepoSnapshot | null = null) =>
    invoke<GitOpResult>("git_resolve_take_remote", { root, expected }),
  gitResolveTakeLocal: (
    root: string,
    expected: RepoSnapshot | null = null,
    expectedRemoteSha: string | null = null,
  ) => invoke<GitOpResult>("git_resolve_take_local", { root, expected, expectedRemoteSha }),
  gitLog: (
    root: string,
    opts: { branch?: string; search?: string; author?: string; skip?: number; limit?: number },
  ) =>
    invoke<CommitInfo[]>("git_log", {
      root,
      branch: opts.branch || null,
      search: opts.search || null,
      author: opts.author || null,
      skip: opts.skip ?? 0,
      limit: opts.limit ?? 200,
    }),
  gitBranches: (root: string) => invoke<GitBranches>("git_branches", { root }),
  gitShowCommit: (root: string, hash: string) => invoke<CommitDetail>("git_show_commit", { root, hash }),
  gitCommitDiff: (root: string, hash: string, path: string, oldPath: string | null) =>
    invoke<DiffResult>("git_commit_diff", { root, hash, path, oldPath }),
  gitWorkingDiff: (root: string, path: string, origPath: string | null) =>
    invoke<DiffResult>("git_working_diff", { root, path, origPath }),

  ptyListShells: () => invoke<ShellInfo[]>("pty_list_shells"),
  ptyWrite: (id: string, data: string) => invoke<void>("pty_write", { id, data }),
  ptyResize: (id: string, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows }),
  ptyKill: (id: string) => invoke<void>("pty_kill", { id }),
  ptyAck: (id: string, bytes: number) => invoke<void>("pty_ack", { id, bytes }),

  tscCheck: (root: string) => invoke<TsCheckResult>("tsc_check", { root }),
  tscCancel: () => invoke<void>("tsc_cancel"),

  openInWebstorm: (root: string) =>
    invoke<{ opened: boolean; method: string | null; message: string }>("open_in_webstorm", { root }),

  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  openInExplorer: (root: string, rel: string, isDir: boolean) =>
    invoke<void>("open_in_explorer", { root, rel, isDir }),
  copyPathsToClipboard: (root: string, rels: string[]) =>
    invoke<void>("copy_paths_to_clipboard", { root, rels }),
  readClipboardFiles: () => invoke<string[]>("read_clipboard_files"),

  syncJumpList: (projects: string[]) => invoke<void>("sync_jump_list", { projects }),

  takeLaunchTargets: () => invoke<LaunchTarget[]>("take_launch_targets"),

  ptyCreate: (args: {
    id: string;
    cwd: string;
    cols: number;
    rows: number;
    shell: string | null;
    onEvent: unknown;
  }) => invoke<PtyInfo>("pty_create", args),
};
