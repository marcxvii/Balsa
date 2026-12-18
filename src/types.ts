export interface DirEntryInfo {
  name: string;
  path: string;
  is_dir: boolean;
}

export interface ReadFileResult {
  path: string;
  content: string;
  mtime: number;
  eol: string;
  size: number;
  bom: boolean;
}

export interface WriteFileResult {
  path: string;
  mtime: number;
}

export interface SearchMatch {
  path: string;
  line: number;
  column: number;
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  truncated: boolean;
  engine: string;
  cancelled: boolean;
}

export interface ReplaceResult {
  replacements: number;
  files_changed: string[];
}

export interface SearchPopupState {
  open: boolean;
  replace: boolean;
}

export interface GitFile {
  path: string;
  orig_path: string | null;
  index: string;
  worktree: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
  status: string;
}

export type GitOperation = "merge" | "rebase" | "cherry-pick" | "revert" | null;

export interface GitStatus {
  is_repo: boolean;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  operation: GitOperation;
  has_remote: boolean;
  remote_name: string | null;
  files: GitFile[];
  conflicted: string[];
  head: string | null;
  upstream_sha: string | null;
}

export interface RepoSnapshot {
  head: string | null;
  upstream: string | null;
  operation: GitOperation;
  conflicted: string[];
}

export interface GitOpResult {
  ok: boolean;
  output: string;
  conflict: boolean;
  non_fast_forward: boolean;
  lease_rejected: boolean;
  message: string | null;
  conflict_files: string[];
  operation: GitOperation;
  commit_hash: string | null;
  stage: string | null;
}

export interface CommitInfo {
  hash: string;
  short_hash: string;
  parents: string[];
  author: string;
  email: string;
  date: string;
  subject: string;
  refs: string[];
}

export interface CommitFile {
  status: string;
  path: string;
  old_path: string | null;
}

export interface CommitDetail {
  info: CommitInfo;
  body: string;
  files: CommitFile[];
}

export interface BranchInfo {
  name: string;
  current: boolean;
  remote: boolean;
  upstream: string | null;
}

export interface GitBranches {
  current: string | null;
  branches: BranchInfo[];
}

export interface DiffResult {
  path: string;
  old_path: string | null;
  original: string;
  modified: string;
  binary: boolean;
  old_label: string;
  new_label: string;
}

export interface DiscardItem {
  path: string;
  origPath?: string | null;
  untracked?: boolean;
}

export interface DiffNavInfo {
  commit: CommitInfo;
  files: CommitFile[];
  index: number;
}

export interface PackageScript {
  name: string;
  command: string;
  line: number;
}

export interface PackageInfo {
  dir: string;
  rel_dir: string;
  name: string;
  version: string;
  scripts: PackageScript[];
  package_manager: string;
  pm_source: string;
  is_root: boolean;
}

export interface Diagnostic {
  file: string;
  line: number;
  column: number;
  severity: string;
  code: string;
  message: string;
}

export interface UmiInfo {
  is_umi: boolean;
  framework: string | null;
  has_src_umi: boolean;
  setup_command: string | null;
}

export interface TsCheckResult {
  status: string;
  tsc_kind: string;
  tsc_path: string | null;
  diagnostics: Diagnostic[];
  raw_output: string;
  exit_code: number | null;
  duration_ms: number;
  umi: UmiInfo;
}

export interface ShellInfo {
  id: string;
  label: string;
  path: string;
}

export interface PtyInfo {
  id: string;
  shell: string;
  shell_label: string;
  pid: number | null;
}

export interface LaunchTarget {
  path: string;
  is_dir: boolean;
}
