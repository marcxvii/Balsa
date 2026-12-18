import { useMemo, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Folder,
  Loader2,
  Minus,
  Upload,
} from "lucide-react";
import { basename } from "../lib/fileActions";
import {
  doCommit,
  doPush,
  isPathSelected,
  openConflictFromStatus,
  openWorkingDiff,
} from "../lib/gitActions";
import { useApp } from "../lib/store";
import type { GitFile } from "../types";

type GroupKey = "conflict" | "staged" | "unstaged" | "untracked" | "deleted";

const GROUP_LABEL: Record<GroupKey, string> = {
  conflict: "冲突",
  staged: "已暂存",
  unstaged: "未暂存",
  untracked: "未跟踪",
  deleted: "已删除",
};

const GROUP_ORDER: GroupKey[] = ["conflict", "staged", "unstaged", "untracked", "deleted"];

function classify(f: GitFile): GroupKey {
  if (f.conflicted) return "conflict";
  if (f.untracked) return "untracked";
  if (f.index === "D" || f.worktree === "D") return "deleted";
  if (f.staged) return "staged";
  return "unstaged";
}

function badgeOf(f: GitFile): { letter: string; cls: string; title: string } {
  if (f.conflicted) return { letter: "C", cls: "text-danger", title: "冲突" };
  if (f.untracked) return { letter: "U", cls: "text-ok", title: "未跟踪" };
  const letter = f.status === "?" ? "U" : f.status;
  const cls =
    letter === "A" ? "text-ok" : letter === "D" ? "text-danger" : letter === "R" ? "text-accent" : "text-warn";
  const title = letter === "A" ? "新增" : letter === "D" ? "删除" : letter === "R" ? "重命名" : "修改";
  return { letter, cls, title };
}

interface DirNode {
  name: string;
  path: string;
  dirs: DirNode[];
  files: GitFile[];
}

function buildTree(files: GitFile[]): DirNode {
  const root: DirNode = { name: "", path: "", dirs: [], files: [] };
  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/");
    let node = root;
    let acc = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      let child = node.dirs.find((d) => d.name === part);
      if (!child) {
        child = { name: part, path: acc, dirs: [], files: [] };
        node.dirs.push(child);
      }
      node = child;
    }
    node.files.push(f);
  }
  const sortNode = (n: DirNode) => {
    n.dirs.sort((a, b) => a.name.localeCompare(b.name));
    n.files.sort((a, b) => basename(a.path).localeCompare(basename(b.path)));
    n.dirs.forEach(sortNode);
  };
  sortNode(root);
  return root;
}

function collectFiles(node: DirNode, out: GitFile[] = []): GitFile[] {
  out.push(...node.files);
  for (const d of node.dirs) collectFiles(d, out);
  return out;
}

function TriCheckbox({
  checked,
  indeterminate,
  onChange,
  title,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      title={title}
      className={`flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-[4px] border transition-colors ${
        checked || indeterminate
          ? "border-accent bg-accent text-white"
          : "border-border-strong bg-input hover:border-accent"
      }`}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      {indeterminate ? <Minus size={10} strokeWidth={3} /> : checked ? <Check size={10} strokeWidth={3} /> : null}
    </button>
  );
}

export function GitPanel() {
  const gitStatus = useApp((s) => s.gitStatus);
  const gitLoading = useApp((s) => s.gitLoading);
  const gitBusy = useApp((s) => s.gitBusy);
  const gitUnselected = useApp((s) => s.gitUnselected);
  const commitMessage = useApp((s) => s.commitMessage);
  const patch = useApp((s) => s.patch);
  const toggleGitUnselected = useApp((s) => s.toggleGitUnselected);
  const setGitUnselectedMany = useApp((s) => s.setGitUnselectedMany);
  const setAllGitUnselected = useApp((s) => s.setAllGitUnselected);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => {
    const buckets: Record<GroupKey, GitFile[]> = {
      conflict: [],
      staged: [],
      unstaged: [],
      untracked: [],
      deleted: [],
    };
    for (const f of gitStatus?.files ?? []) buckets[classify(f)].push(f);
    return GROUP_ORDER.map((key) => ({
      key,
      label: GROUP_LABEL[key],
      files: buckets[key],
      tree: buildTree(buckets[key]),
    })).filter((g) => g.files.length > 0);
  }, [gitStatus]);

  const st = gitStatus;
  const files = st?.files ?? [];
  const selectedCount = files.filter((f) => isPathSelected(f.path)).length;
  const allSelected = files.length > 0 && selectedCount === files.length;
  const busy = !!gitBusy;
  const isRepo = !!st?.is_repo;
  const canCommit = isRepo && !busy && commitMessage.trim().length > 0 && selectedCount > 0 && files.length > 0;

  const renderFile = (f: GitFile, depth: number) => {
    const selected = !gitUnselected[f.path];
    const badge = badgeOf(f);
    return (
      <div
        key={`f:${f.path}`}
        className="flex items-center gap-1.5 rounded py-[3px] pr-2 hover:bg-hover"
        style={{ paddingLeft: 6 + depth * 10 + 20 }}
      >
        <TriCheckbox
          checked={selected}
          onChange={() => toggleGitUnselected(f.path)}
          title={selected ? "取消勾选该文件" : "勾选该文件"}
        />
        <button
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          onClick={() => void openWorkingDiff(f)}
          title={`${f.path}\n点击查看工作区 Diff`}
        >
          <span className={`w-3 shrink-0 text-center font-mono text-[10.5px] font-bold ${badge.cls}`} title={badge.title}>
            {badge.letter}
          </span>
          <span className="truncate text-[12px] text-primary">
            {f.orig_path ? (
              <>
                <span className="text-muted line-through">{basename(f.orig_path)}</span>
                {" → "}
              </>
            ) : null}
            {basename(f.path)}
          </span>
          {f.staged && f.unstaged && !f.conflicted && (
            <span className="badge badge-muted h-[15px] shrink-0 px-1 text-[9.5px]">暂存+未暂存</span>
          )}
        </button>
      </div>
    );
  };

  const renderDir = (node: DirNode, depth: number, groupKey: GroupKey) => {
    const ck = `${groupKey}:${node.path}`;
    const isCollapsed = !!collapsed[ck];
    const all = collectFiles(node);
    const sel = all.filter((f) => !gitUnselected[f.path]).length;
    const allChecked = all.length > 0 && sel === all.length;
    const some = sel > 0 && !allChecked;
    return (
      <div key={ck}>
        <div
          className="flex items-center gap-1 rounded py-[3px] pr-2 hover:bg-hover"
          style={{ paddingLeft: 6 + depth * 10 }}
        >
          <button
            className="flex h-4 w-4 shrink-0 items-center justify-center text-muted"
            onClick={() => setCollapsed((c) => ({ ...c, [ck]: !c[ck] }))}
            title={isCollapsed ? "展开目录" : "折叠目录"}
          >
            {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
          </button>
          <TriCheckbox
            checked={allChecked}
            indeterminate={some}
            onChange={(v) => setGitUnselectedMany(all.map((f) => f.path), !v)}
            title="选择/取消该目录下全部文件"
          />
          <Folder size={13} className="shrink-0 text-warn" />
          <span className="truncate text-[12px] text-primary" title={node.path}>
            {node.name}
          </span>
          <span className="ml-auto text-[10.5px] text-muted">{all.length}</span>
        </div>
        {!isCollapsed && (
          <>
            {node.dirs.map((d) => renderDir(d, depth + 1, groupKey))}
            {node.files.map((f) => renderFile(f, depth + 1))}
          </>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col select-none">
      <div className="min-h-0 flex-1 overflow-auto pb-2">
        {!st ? (
          <div className="flex items-center gap-2 px-3 py-3 text-[12px] text-muted">
            {gitLoading && <Loader2 size={13} className="spin" />}
            正在读取 Git 状态…
          </div>
        ) : !isRepo ? (
          <div className="px-3 py-4 text-[12px] leading-relaxed text-muted">
            当前打开的项目目录不是 Git 仓库。初始化 Git 仓库后，这里会自动显示工作区变更、冲突处理与提交操作。
          </div>
        ) : (
          <>
            {(st.operation || st.conflicted.length > 0) && (
              <div className="mx-2.5 mt-2.5 rounded-lg border border-danger/50 bg-danger-bg px-2.5 py-2">
                <div className="flex items-start gap-1.5 text-[12px] leading-snug text-danger">
                  <CircleAlert size={14} className="mt-0.5 shrink-0" />
                  <span>
                    {st.operation === "merge"
                      ? "仓库正处于合并（merge）中断状态。"
                      : st.operation === "rebase"
                        ? "仓库正处于变基（rebase）中断状态。"
                        : st.operation === "cherry-pick"
                          ? "仓库正处于 cherry-pick 中断状态。"
                          : st.operation === "revert"
                            ? "仓库正处于 revert 中断状态。"
                            : "工作区存在未解决的冲突。"}
                  </span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] text-secondary" title={st.conflicted.join("\n")}>
                    {st.conflicted.length} 个冲突文件
                  </span>
                  <button className="btn btn-xs border-danger text-danger hover:bg-danger-bg" onClick={openConflictFromStatus}>
                    处理冲突…
                  </button>
                </div>
              </div>
            )}

            {files.length === 0 ? (
              <div className="px-3 py-5 text-center text-[12px] text-muted">
                工作区干净，没有待提交的更改
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 border-b border-border px-2.5 py-2">
                  <TriCheckbox
                    checked={allSelected}
                    indeterminate={selectedCount > 0 && !allSelected}
                    onChange={(v) => setAllGitUnselected(!v)}
                    title={allSelected ? "取消全选" : "全选"}
                  />
                  <span className="text-[11.5px] text-secondary">
                    已选 {selectedCount} / {files.length} 个文件
                  </span>
                  <button
                    className="ml-auto text-[11px] text-muted hover:text-primary"
                    onClick={() => setAllGitUnselected(!allSelected)}
                  >
                    {allSelected ? "取消全选" : "全选"}
                  </button>
                </div>
                {groups.map((g) => (
                  <div key={g.key}>
                    <div className="flex items-center gap-1.5 px-2.5 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
                      <span className={g.key === "conflict" ? "text-danger" : ""}>{g.label}</span>
                      <span className="text-[10px] font-normal">{g.files.length}</span>
                    </div>
                    {g.tree.dirs.map((d) => renderDir(d, 0, g.key))}
                    {g.tree.files.map((f) => renderFile(f, 0))}
                  </div>
                ))}
              </>
            )}
          </>
        )}
      </div>

      {isRepo && (
        <div className="shrink-0 border-t border-border bg-panel p-2.5">
          <textarea
            className="field mb-2 font-mono text-[12px]"
            rows={3}
            style={{ resize: "none" }}
            placeholder="Commit Message（必填）"
            value={commitMessage}
            onChange={(e) => patch({ commitMessage: e.target.value })}
            spellCheck={false}
          />
          <div className="flex gap-1.5">
            <button
              className="btn btn-primary btn-sm flex-1"
              disabled={!canCommit}
              onClick={() => void doCommit(false)}
              title={commitMessage.trim() ? "git commit" : "请先输入 Commit Message"}
            >
              {gitBusy === "commit" && <Loader2 size={12} className="spin" />}
              提交
            </button>
            <button
              className="btn btn-sm flex-1"
              disabled={!canCommit}
              onClick={() => void doCommit(true)}
              title="git commit && git push"
            >
              {gitBusy === "commit-push" && <Loader2 size={12} className="spin" />}
              提交并推送
            </button>
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={() => void doPush()}
              title="git push（推送当前分支）"
            >
              {gitBusy === "push" ? <Loader2 size={12} className="spin" /> : <Upload size={12} />}
              推送
            </button>
          </div>
          {gitBusy && (
            <div className="mt-1.5 text-[11px] text-muted">
              {gitBusy === "commit"
                ? "正在提交…"
                : gitBusy === "commit-push"
                  ? "正在提交并推送…"
                  : gitBusy === "push"
                    ? "正在推送…"
                    : gitBusy === "pull"
                      ? "正在拉取…"
                      : "正在获取远端…"}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
