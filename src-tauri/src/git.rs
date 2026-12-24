use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use tokio::process::Command;

use crate::util::{decode_output, hide_console_tokio, is_binary, normalize_rel, rel_to_abs};

#[derive(Serialize, Clone, Debug, Default)]
pub struct GitFile {
    pub path: String,
    pub orig_path: Option<String>,
    pub index: String,
    pub worktree: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
    pub conflicted: bool,
    pub status: String,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    pub head: Option<String>,
    pub upstream_sha: Option<String>,
    pub ahead: i32,
    pub behind: i32,
    pub detached: bool,
    pub operation: Option<String>,
    pub has_remote: bool,
    pub remote_name: Option<String>,
    pub files: Vec<GitFile>,
    pub conflicted: Vec<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct GitOpResult {
    pub ok: bool,
    pub output: String,
    pub conflict: bool,
    pub non_fast_forward: bool,
    pub lease_rejected: bool,
    pub message: Option<String>,
    pub conflict_files: Vec<String>,
    pub operation: Option<String>,
    pub commit_hash: Option<String>,
    pub stage: Option<String>,
}

#[derive(Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct RepoSnapshot {
    #[serde(default)]
    pub head: Option<String>,
    #[serde(default)]
    pub upstream: Option<String>,
    #[serde(default)]
    pub operation: Option<String>,
    #[serde(default)]
    pub conflicted: Vec<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct CommitInfo {
    pub hash: String,
    pub short_hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub date: String,
    pub subject: String,
    pub refs: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct CommitFile {
    pub status: String,
    pub path: String,
    pub old_path: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct CommitDetail {
    pub info: CommitInfo,
    pub body: String,
    pub files: Vec<CommitFile>,
}

#[derive(Serialize, Clone, Debug)]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct GitBranches {
    pub current: Option<String>,
    pub branches: Vec<BranchInfo>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct DiffResult {
    pub path: String,
    pub old_path: Option<String>,
    pub original: String,
    pub modified: String,
    pub binary: bool,
    pub old_label: String,
    pub new_label: String,
}

struct GitOut {
    success: bool,
    stdout: String,
    stderr: String,
    stdout_bytes: Vec<u8>,
}

fn combined(out: &GitOut) -> String {
    let mut parts: Vec<&str> = Vec::new();
    let so = out.stdout.trim_end();
    let se = out.stderr.trim_end();
    if !so.is_empty() {
        parts.push(so);
    }
    if !se.is_empty() {
        parts.push(se);
    }
    parts.join("\n")
}

fn sv(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

async fn run_git(root: &Path, args: &[String]) -> Result<GitOut, String> {
    run_git_input(root, args, None).await
}

async fn run_git_input(root: &Path, args: &[String], input: Option<Vec<u8>>) -> Result<GitOut, String> {
    use std::process::Stdio;
    use tokio::io::AsyncWriteExt;

    let mut cmd = Command::new("git");
    cmd.current_dir(root)
        .args([
            "-c",
            "core.quotepath=false",
            "-c",
            "i18n.logOutputEncoding=UTF-8",
            "-c",
            "core.pager=cat",
        ])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("LC_ALL", "C")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console_tokio(&mut cmd);
    let mut child = cmd.spawn()
        .map_err(|e| format!("无法执行 git 命令，请确认已安装 Git 并加入 PATH: {}", e))?;
    let stdin = child.stdin.take();
    let (written, output) = tokio::join!(async move {
        if let (Some(mut pipe), Some(data)) = (stdin, input) {
            pipe.write_all(&data).await?;
        }
        Ok::<_, std::io::Error>(())
    }, child.wait_with_output());
    let output = output.map_err(|e| e.to_string())?;
    if output.status.success() {
        written.map_err(|e| e.to_string())?;
    }
    Ok(GitOut {
        success: output.status.success(),
        stdout: decode_output(&output.stdout),
        stderr: decode_output(&output.stderr),
        stdout_bytes: output.stdout,
    })
}

fn short_hash(hash: &str) -> String {
    hash.chars().take(7).collect()
}

fn parse_refs(raw: &str) -> Vec<String> {
    let mut refs = Vec::new();
    for item in raw.split(", ") {
        let item = item.trim();
        if item.is_empty() || item == "HEAD" {
            continue;
        }
        if let Some(rest) = item.strip_prefix("HEAD -> ") {
            if !refs.iter().any(|r| r == "HEAD") {
                refs.push("HEAD".to_string());
            }
            refs.push(rest.trim().to_string());
        } else {
            refs.push(item.to_string());
        }
    }
    refs
}

fn split_fields(rest: &str, count: usize) -> Option<(Vec<&str>, &str)> {
    let mut fields = Vec::with_capacity(count);
    let mut s = rest;
    for _ in 0..count {
        let idx = s.find(' ')?;
        fields.push(&s[..idx]);
        s = &s[idx + 1..];
    }
    Some((fields, s))
}

fn make_file(path: String, orig_path: Option<String>, xy: &str, unmerged: bool) -> GitFile {
    if unmerged {
        return GitFile {
            path,
            orig_path,
            index: "U".to_string(),
            worktree: "U".to_string(),
            staged: false,
            unstaged: true,
            untracked: false,
            conflicted: true,
            status: "C".to_string(),
        };
    }
    let x = xy.chars().next().unwrap_or('.');
    let y = xy.chars().nth(1).unwrap_or('.');
    let staged = x != '.';
    let unstaged = y != '.';
    let status = if y != '.' {
        y.to_string()
    } else {
        x.to_string()
    };
    GitFile {
        path,
        orig_path,
        index: x.to_string(),
        worktree: y.to_string(),
        staged,
        unstaged,
        untracked: false,
        conflicted: false,
        status,
    }
}

fn parse_status_porcelain(stdout: &str) -> GitStatus {
    let mut st = GitStatus {
        is_repo: true,
        ..Default::default()
    };
    let mut records = stdout.split('\0');
    while let Some(rec) = records.next() {
        if rec.is_empty() {
            continue;
        }
        if let Some(header) = rec.strip_prefix("# ") {
            if let Some(v) = header.strip_prefix("branch.oid ") {
                if v != "(initial)" && !v.is_empty() {
                    st.head = Some(v.to_string());
                }
            } else if let Some(v) = header.strip_prefix("branch.head ") {
                if v == "(detached)" {
                    st.detached = true;
                    st.branch = None;
                } else {
                    st.branch = Some(v.to_string());
                }
            } else if let Some(v) = header.strip_prefix("branch.upstream ") {
                if !v.is_empty() {
                    st.upstream = Some(v.to_string());
                }
            } else if let Some(v) = header.strip_prefix("branch.ab ") {
                for part in v.split_whitespace() {
                    if let Some(n) = part.strip_prefix('+') {
                        st.ahead = n.parse().unwrap_or(0);
                    } else if let Some(n) = part.strip_prefix('-') {
                        st.behind = n.parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        if let Some(rest) = rec.strip_prefix("1 ") {
            if let Some((fields, path)) = split_fields(rest, 7) {
                st.files.push(make_file(path.to_string(), None, fields[0], false));
            }
        } else if let Some(rest) = rec.strip_prefix("2 ") {
            let orig = records.next().unwrap_or("").to_string();
            if let Some((fields, path)) = split_fields(rest, 8) {
                st.files.push(make_file(
                    path.to_string(),
                    Some(orig),
                    fields[0],
                    false,
                ));
            }
        } else if let Some(rest) = rec.strip_prefix("u ") {
            if let Some((fields, path)) = split_fields(rest, 9) {
                st.files.push(make_file(path.to_string(), None, fields[0], true));
            }
        } else if let Some(path) = rec.strip_prefix("? ") {
            st.files.push(GitFile {
                path: path.to_string(),
                orig_path: None,
                index: ".".to_string(),
                worktree: "?".to_string(),
                staged: false,
                unstaged: false,
                untracked: true,
                conflicted: false,
                status: "?".to_string(),
            });
        }
    }
    st
}

async fn detect_operation(root: &Path) -> Option<String> {
    const CHECKS: [(&str, &str); 5] = [
        ("MERGE_HEAD", "merge"),
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ];
    let mut args = Vec::with_capacity(1 + CHECKS.len() * 2);
    args.push("rev-parse".to_string());
    for (name, _) in CHECKS {
        args.push("--git-path".to_string());
        args.push(name.to_string());
    }
    let out = run_git(root, &args).await.ok()?;
    if !out.success {
        return None;
    }
    for (line, (_, op)) in out.stdout.lines().zip(CHECKS.iter()) {
        let raw = line.trim();
        if raw.is_empty() {
            continue;
        }
        let p = Path::new(raw);
        let abs = if p.is_absolute() {
            p.to_path_buf()
        } else {
            root.join(p)
        };
        if abs.exists() {
            return Some((*op).to_string());
        }
    }
    None
}

async fn rev_parse_opt(root: &Path, rev: &str) -> Option<String> {
    let out = run_git(root, &sv(&["rev-parse", "--verify", "--quiet", rev]))
        .await
        .ok()?;
    if !out.success {
        return None;
    }
    let s = out.stdout.trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

async fn check_snapshot(
    root: &Path,
    expected: Option<&RepoSnapshot>,
) -> Result<Option<String>, String> {
    let Some(exp) = expected else {
        return Ok(None);
    };
    let cur = status_details(root).await?;
    let mismatch = exp.head != cur.head
        || exp.upstream != cur.upstream
        || exp.operation != cur.operation
        || exp.conflicted != cur.conflicted;
    if mismatch {
        return Ok(Some(
            "仓库状态在确认后已发生变化（可能被外部工具修改），已拒绝执行破坏性操作。请重新确认。"
                .to_string(),
        ));
    }
    Ok(None)
}

fn is_valid_sha(sha: &str) -> bool {
    !sha.is_empty() && sha.chars().all(|c| c.is_ascii_hexdigit())
}

async fn conflict_snapshot(root: &Path) -> (Option<String>, Vec<String>) {
    let operation = detect_operation(root).await;
    let mut set: BTreeSet<String> = BTreeSet::new();
    if let Ok(out) = run_git(
        root,
        &sv(&["diff", "--name-only", "--diff-filter=U", "-z"]),
    )
    .await
    {
        if out.success {
            for p in out.stdout.split('\0') {
                if !p.is_empty() {
                    set.insert(normalize_rel(p));
                }
            }
        }
    }
    if let Ok(out) = run_git(root, &sv(&["ls-files", "-u", "-z"])).await {
        if out.success {
            for rec in out.stdout.split('\0') {
                if let Some((_, path)) = rec.split_once('\t') {
                    if !path.is_empty() {
                        set.insert(normalize_rel(path));
                    }
                }
            }
        }
    }
    (operation, set.into_iter().collect())
}

async fn status_raw(root: &Path) -> Result<GitOut, String> {
    if !root.is_dir() {
        return Err(format!("项目目录不存在: {}", root.display()));
    }
    let out = run_git(
        root,
        &sv(&[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "--branch",
            "--untracked-files=all",
            "-z",
        ]),
    )
    .await?;
    Ok(out)
}

async fn status_details(root: &Path) -> Result<GitStatus, String> {
    let out = status_raw(root).await?;
    if !out.success {
        let lower = out.stderr.to_ascii_lowercase();
        if lower.contains("not a git repository") {
            return Ok(GitStatus::default());
        }
        return Err(format!("git status 失败: {}", out.stderr.trim()));
    }
    let mut st = parse_status_porcelain(&out.stdout);
    let (operation, extra_conflicts) = conflict_snapshot(root).await;
    st.operation = operation;
    let mut conflicted: BTreeSet<String> = extra_conflicts.into_iter().collect();
    for f in &st.files {
        if f.conflicted {
            conflicted.insert(f.path.clone());
        }
    }
    st.conflicted = conflicted.into_iter().collect();
    if st.upstream.is_some() {
        st.upstream_sha = rev_parse_opt(root, "@{u}").await;
    }

    if let Ok(rem) = run_git(root, &sv(&["remote"])).await {
        let remotes: Vec<String> = rem
            .stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        st.has_remote = !remotes.is_empty();
        if let Some(up) = &st.upstream {
            let remote = up.split('/').next().unwrap_or("").to_string();
            if remotes.contains(&remote) {
                st.remote_name = Some(remote);
            }
        }
        if st.remote_name.is_none() {
            st.remote_name = remotes
                .iter()
                .find(|r| r.as_str() == "origin")
                .cloned()
                .or_else(|| remotes.first().cloned());
        }
    }
    Ok(st)
}

#[tauri::command]
pub async fn git_status(root: String) -> Result<GitStatus, String> {
    status_details(Path::new(&root)).await
}

#[tauri::command]
pub async fn git_fetch(root: String) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    let remotes = run_git(path, &sv(&["remote"])).await?;
    if remotes.stdout.trim().is_empty() {
        return Ok(GitOpResult {
            ok: false,
            message: Some("当前仓库没有配置远程（remote），无法 Fetch".to_string()),
            output: combined(&remotes),
            ..Default::default()
        });
    }
    let out = run_git(path, &sv(&["fetch", "--all", "--prune"])).await?;
    Ok(GitOpResult {
        ok: out.success,
        message: Some(if out.success {
            "Fetch 完成".to_string()
        } else {
            "Fetch 失败，请查看原始输出".to_string()
        }),
        output: combined(&out),
        ..Default::default()
    })
}

fn operation_label(op: &str) -> &'static str {
    match op {
        "merge" => "合并（merge）",
        "rebase" => "变基（rebase）",
        "cherry-pick" => "cherry-pick",
        "revert" => "revert",
        _ => "冲突",
    }
}

#[tauri::command]
pub async fn git_pull(root: String, mode: String) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    if let Some(op) = detect_operation(path).await {
        let (_, files) = conflict_snapshot(path).await;
        return Ok(GitOpResult {
            ok: false,
            conflict: true,
            conflict_files: files,
            operation: Some(op.clone()),
            message: Some(format!(
                "仓库正处于{}中断状态，请先处理当前冲突，再执行 Pull",
                operation_label(&op)
            )),
            ..Default::default()
        });
    }
    let head = run_git(path, &sv(&["rev-parse", "--verify", "--quiet", "HEAD"])).await?;
    if !head.success {
        return Ok(GitOpResult {
            ok: false,
            output: combined(&head),
            message: Some("当前分支尚无提交，无法 Pull（请先提交）".to_string()),
            ..Default::default()
        });
    }
    let cur_branch = run_git(path, &sv(&["rev-parse", "--abbrev-ref", "HEAD"])).await?;
    if cur_branch.success && cur_branch.stdout.trim() == "HEAD" {
        return Ok(GitOpResult {
            ok: false,
            output: combined(&cur_branch),
            message: Some("当前处于分离头指针状态，无法 Pull，请先切换回分支".to_string()),
            ..Default::default()
        });
    }
    let up = run_git(
        path,
        &sv(&["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
    )
    .await?;
    if !up.success || up.stdout.trim().is_empty() {
        return Ok(GitOpResult {
            ok: false,
            output: combined(&up),
            message: Some("当前分支未设置上游分支，无法 Pull；请先 Push 设置上游分支".to_string()),
            ..Default::default()
        });
    }
    let args = if mode == "rebase" {
        sv(&["pull", "--rebase"])
    } else {
        sv(&["pull", "--no-rebase", "--no-edit"])
    };
    let out = run_git(path, &args).await?;
    let (operation, files) = conflict_snapshot(path).await;
    let conflict = !out.success && (operation.is_some() || !files.is_empty());
    let message = if out.success {
        "更新完成".to_string()
    } else if conflict {
        "更新产生冲突，请选择处理方式".to_string()
    } else {
        "更新失败，请查看原始输出".to_string()
    };
    Ok(GitOpResult {
        ok: out.success,
        output: combined(&out),
        conflict,
        conflict_files: files,
        operation,
        message: Some(message),
        ..Default::default()
    })
}

fn literal_pathspec(p: &str) -> String {
    format!(":(literal){}", normalize_rel(p))
}

fn commit_args(amend: bool, all: bool, message: &str, selected: &[String]) -> Vec<String> {
    let mut args: Vec<String> = vec!["commit".to_string()];
    if amend {
        args.push("--amend".to_string());
    }
    args.push("-m".to_string());
    args.push(message.to_string());
    if !all {
        if amend {
            args.push("--only".to_string());
        }
        args.push("--".to_string());
        args.extend(selected.iter().map(|p| literal_pathspec(p)));
    }
    args
}

#[tauri::command]
pub async fn git_commit(
    root: String,
    message: String,
    paths: Option<Vec<String>>,
    stage_all: bool,
    amend: Option<bool>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    commit_impl(path, message, paths, stage_all, amend).await
}

async fn commit_impl(
    path: &Path,
    message: String,
    paths: Option<Vec<String>>,
    stage_all: bool,
    amend: Option<bool>,
) -> Result<GitOpResult, String> {
    let message = message.trim().to_string();
    if message.is_empty() {
        return Ok(GitOpResult {
            ok: false,
            message: Some("请输入 Commit Message".to_string()),
            ..Default::default()
        });
    }
    let selected: Vec<String> = paths
        .unwrap_or_default()
        .into_iter()
        .map(|p| normalize_rel(&p))
        .filter(|p| !p.is_empty())
        .collect();
    let all = stage_all || selected.is_empty();
    let amend = amend.unwrap_or(false);

    let mut log = String::new();
    if all {
        let add_args = sv(&["add", "-A"]);
        let add_out = run_git(path, &add_args).await?;
        log.push_str(&format!("$ git {}\n{}\n", add_args.join(" "), combined(&add_out)));
        if !add_out.success {
            return Ok(GitOpResult {
                ok: false,
                output: log,
                message: Some("暂存文件失败，请查看原始输出".to_string()),
                stage: Some("add".to_string()),
                ..Default::default()
            });
        }
    } else {
        // Paths already removed from both worktree and index (staged deletions, the old side of
        // a staged rename) have nothing left for `git add` to match and would abort the whole call.
        let mut add_args = sv(&["add", "-A", "--"]);
        for rel in &selected {
            let in_worktree = rel_to_abs(&path.to_string_lossy(), rel).exists();
            let needs_add = if in_worktree {
                true
            } else {
                let listed = run_git(
                    path,
                    &sv(&["ls-files", "--", &literal_pathspec(rel)]),
                )
                .await?;
                listed.success && !listed.stdout.trim().is_empty()
            };
            if needs_add {
                add_args.push(literal_pathspec(rel));
            }
        }
        if add_args.len() > 3 {
            let add_out = run_git(path, &add_args).await?;
            log.push_str(&format!("$ git {}\n{}\n", add_args.join(" "), combined(&add_out)));
            if !add_out.success {
                return Ok(GitOpResult {
                    ok: false,
                    output: log,
                    message: Some("暂存文件失败，请查看原始输出".to_string()),
                    stage: Some("add".to_string()),
                    ..Default::default()
                });
            }
        }
    }

    let args = commit_args(amend, all, &message, &selected);
    let commit_out = run_git(path, &args).await?;
    log.push_str(&format!(
        "$ git {}\n{}\n",
        args.join(" "),
        combined(&commit_out)
    ));
    if !commit_out.success {
        return Ok(GitOpResult {
            ok: false,
            output: log,
            message: Some("提交失败，请查看原始输出".to_string()),
            stage: Some("commit".to_string()),
            ..Default::default()
        });
    }
    let hash = run_git(path, &sv(&["rev-parse", "--short", "HEAD"]))
        .await
        .ok()
        .filter(|o| o.success)
        .map(|o| o.stdout.trim().to_string());
    let done = if amend { "已修正上次提交" } else { "提交成功" };
    Ok(GitOpResult {
        ok: true,
        output: log,
        message: Some(format!(
            "{}{}",
            done,
            hash.as_ref().map(|h| format!("（{}）", h)).unwrap_or_default()
        )),
        commit_hash: hash,
        stage: Some("commit".to_string()),
        ..Default::default()
    })
}

fn looks_like_non_fast_forward(lower: &str) -> bool {
    lower.contains("[rejected]")
        || lower.contains("non-fast-forward")
        || lower.contains("fetch first")
        || lower.contains("failed to push some refs")
}

async fn push_impl(path: &Path) -> Result<GitOpResult, String> {
    if let Some(op) = detect_operation(path).await {
        return Ok(GitOpResult {
            ok: false,
            message: Some(format!(
                "仓库正处于{}中断状态，请先解决冲突后再 Push",
                operation_label(&op)
            )),
            ..Default::default()
        });
    }
    let branch_out = run_git(path, &sv(&["rev-parse", "--abbrev-ref", "HEAD"])).await?;
    let branch = branch_out.stdout.trim().to_string();
    if !branch_out.success || branch.is_empty() || branch == "HEAD" {
        return Ok(GitOpResult {
            ok: false,
            message: Some("当前处于分离头指针状态或尚无提交，无法 Push".to_string()),
            output: combined(&branch_out),
            ..Default::default()
        });
    }
    let up_out = run_git(
        path,
        &sv(&["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
    )
    .await?;
    let args: Vec<String> = if up_out.success && !up_out.stdout.trim().is_empty() {
        sv(&["push"])
    } else {
        let remotes_out = run_git(path, &sv(&["remote"])).await?;
        let remotes: Vec<String> = remotes_out
            .stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        if !remotes.iter().any(|r| r == "origin") {
            return Ok(GitOpResult {
                ok: false,
                message: Some("当前分支未设置上游分支，且仓库没有名为 origin 的远程".to_string()),
                output: combined(&remotes_out),
                ..Default::default()
            });
        }
        vec![
            "push".to_string(),
            "-u".to_string(),
            "origin".to_string(),
            branch.clone(),
        ]
    };
    let out = run_git(path, &args).await?;
    let lower = combined(&out).to_ascii_lowercase();
    let non_ff = !out.success && looks_like_non_fast_forward(&lower);
    let message = if out.success {
        "推送成功".to_string()
    } else if non_ff {
        "远端存在本地没有的新提交，推送被拒绝。".to_string()
    } else {
        "推送失败，请查看原始输出".to_string()
    };
    Ok(GitOpResult {
        ok: out.success,
        output: combined(&out),
        conflict: non_ff,
        non_fast_forward: non_ff,
        message: Some(message),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn git_push(root: String) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    push_impl(path).await
}

#[tauri::command]
pub async fn git_commit_and_push(
    root: String,
    message: String,
    paths: Option<Vec<String>>,
    stage_all: bool,
    amend: Option<bool>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    let commit = commit_impl(path, message, paths, stage_all, amend).await?;
    if !commit.ok {
        return Ok(commit);
    }
    let mut push = push_impl(path).await?;
    let mut output = commit.output;
    if !output.ends_with('\n') {
        output.push('\n');
    }
    output.push_str(&push.output);
    push.output = output;
    if push.ok {
        push.message = Some(format!(
            "提交并推送成功{}",
            commit
                .commit_hash
                .as_ref()
                .map(|h| format!("（{}）", h))
                .unwrap_or_default()
        ));
    }
    push.commit_hash = commit.commit_hash;
    Ok(push)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscardItem {
    pub path: String,
    #[serde(default)]
    pub orig_path: Option<String>,
    #[serde(default)]
    pub untracked: bool,
}

// Bind confirmation to Git's index object IDs and worktree metadata, even
// when another edit would leave the same porcelain status letter.
async fn discard_plan(root: &Path) -> Result<(GitStatus, String), String> {
    use std::hash::{DefaultHasher, Hash, Hasher};

    let prefix = run_git(root, &sv(&["rev-parse", "--show-prefix"])).await?;
    if !prefix.success {
        return Err(combined(&prefix));
    }
    if !prefix.stdout.trim_end_matches(['\r', '\n']).is_empty() {
        return Err("请先打开 Git 仓库根目录，再执行全部回滚。".into());
    }
    let out = status_raw(root).await?;
    if !out.success {
        return Err(combined(&out));
    }
    let st = parse_status_porcelain(&out.stdout);
    if detect_operation(root).await.is_some() || st.files.iter().any(|f| f.conflicted) {
        return Err("请先完成或中止当前 Git 操作，再全部回滚。".into());
    }
    let upstream = rev_parse_opt(root, "@{u}").await;
    tokio::task::spawn_blocking({
        let root = root.to_owned();
        move || {
            let mut hash = DefaultHasher::new();
            root.hash(&mut hash);
            out.stdout_bytes.hash(&mut hash);
            upstream.hash(&mut hash);
            for file in &st.files {
                for name in std::iter::once(&file.path).chain(&file.orig_path) {
                    match fs::symlink_metadata(root.join(name)) {
                        Ok(meta) if meta.is_dir() => return Err(format!("无法安全回滚目录：{}", name)),
                        Ok(meta) => {
                            meta.len().hash(&mut hash);
                            meta.modified().map_err(|e| e.to_string())?.hash(&mut hash);
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None::<u64>.hash(&mut hash),
                        Err(e) => return Err(format!("{}: {}", name, e)),
                    }
                }
            }
            Ok((st, hash.finish().to_string()))
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_preview_discard_all(root: String) -> Result<(Vec<GitFile>, String), String> {
    let (st, token) = discard_plan(Path::new(&root)).await?;
    Ok((st.files, token))
}

#[tauri::command]
pub async fn git_discard_all(root: String, token: String) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    let (st, current) = discard_plan(path).await?;
    if token != current {
        return Ok(GitOpResult {
            message: Some("仓库或文件已发生变化，请重新确认回滚范围。".into()),
            ..Default::default()
        });
    }

    // Restore both sides of renames together. A staged deletion may also
    // appear as untracked at the same path: keep the restored HEAD file.
    let tracked: BTreeSet<_> = st.files.iter().filter(|f| !f.untracked)
        .flat_map(|f| std::iter::once(&f.path).chain(&f.orig_path)).collect();
    let mut log = String::new();
    if !tracked.is_empty() {
        let mut args = if st.head.is_some() {
            sv(&["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree"])
        } else {
            sv(&["--literal-pathspecs", "rm", "-f"])
        };
        args.extend(sv(&["--pathspec-from-file=-", "--pathspec-file-nul"]));
        let mut input = Vec::new();
        for name in &tracked {
            input.extend_from_slice(name.as_bytes());
            input.push(0);
        }
        let out = run_git_input(path, &args, Some(input)).await?;
        log.push_str(&format!("$ git {}\n{}\n", args.join(" "), combined(&out)));
        if !out.success {
            return Ok(GitOpResult {
                output: log,
                message: Some("回滚失败，请查看 Git 输出。".into()),
                ..Default::default()
            });
        }
    }
    let mut ok = true;
    for f in st.files.iter().filter(|f| f.untracked && !tracked.contains(&f.path)) {
        match fs::remove_file(path.join(&f.path)) {
            Ok(()) => log.push_str(&format!("已删除未跟踪文件 {}\n", f.path)),
            Err(e) => {
                ok = false;
                log.push_str(&format!("删除 {} 失败: {}\n", f.path, e));
            }
        }
    }
    Ok(GitOpResult {
        ok,
        output: log,
        message: (!ok).then(|| "部分文件回滚失败，请查看 Git 输出。".into()),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn git_discard(
    root: String,
    items: Vec<DiscardItem>,
    expected: Option<RepoSnapshot>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    if let Some(msg) = check_snapshot(path, expected.as_ref()).await? {
        return Ok(GitOpResult {
            ok: false,
            message: Some(msg),
            ..Default::default()
        });
    }
    let mut log = String::new();
    let mut all_ok = true;
    for item in items {
        let rel = normalize_rel(&item.path);
        if rel.is_empty() {
            continue;
        }
        if item.untracked {
            let abs = rel_to_abs(&root, &rel);
            let res = if abs.is_dir() {
                fs::remove_dir_all(&abs)
            } else {
                fs::remove_file(&abs)
            };
            match res {
                Ok(_) => log.push_str(&format!("已删除未跟踪文件 {}\n", rel)),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    log.push_str(&format!("文件已不存在 {}\n", rel))
                }
                Err(e) => {
                    all_ok = false;
                    log.push_str(&format!("删除 {} 失败: {}\n", rel, e));
                }
            }
            continue;
        }
        let mut targets: Vec<String> = Vec::new();
        if let Some(orig) = &item.orig_path {
            let o = normalize_rel(orig);
            if !o.is_empty() && o != rel {
                targets.push(o);
            }
        }
        targets.push(rel.clone());
        for p in targets {
            let spec = format!("HEAD:{}", p);
            let in_head = run_git(path, &sv(&["cat-file", "-e", &spec])).await?;
            let args = if in_head.success {
                vec!["checkout".to_string(), "HEAD".to_string(), "--".to_string(), p]
            } else {
                vec![
                    "rm".to_string(),
                    "-f".to_string(),
                    "--ignore-unmatch".to_string(),
                    "--".to_string(),
                    p,
                ]
            };
            let out = run_git(path, &args).await?;
            log.push_str(&format!("$ git {}\n{}\n", args.join(" "), combined(&out)));
            if !out.success {
                all_ok = false;
            }
        }
    }
    Ok(GitOpResult {
        ok: all_ok,
        output: log.trim_end().to_string(),
        message: Some(if all_ok {
            "已撤销选中的工作区修改".to_string()
        } else {
            "部分文件撤销失败，请查看原始输出".to_string()
        }),
        ..Default::default()
    })
}

fn is_safe_ref_input(target: &str) -> bool {
    let t = target.trim();
    !t.is_empty() && !t.starts_with('-') && !t.chars().any(|c| c.is_control() || c.is_whitespace())
}

#[tauri::command]
pub async fn git_checkout(root: String, target: String, remote: Option<bool>) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    let target = target.trim().to_string();
    if !is_safe_ref_input(&target) {
        return Err(format!("无效的分支或修订名称: {}", target));
    }
    let args: Vec<String> = if remote.unwrap_or(false) {
        let local = target
            .split_once('/')
            .map(|(_, b)| b.to_string())
            .unwrap_or_else(|| target.clone());
        if !is_safe_ref_input(&local) {
            return Err(format!("无效的远程分支名称: {}", target));
        }
        let exists = run_git(
            path,
            &sv(&["show-ref", "--verify", "--quiet", &format!("refs/heads/{}", local)]),
        )
        .await?;
        if exists.success {
            sv(&["checkout", &local])
        } else {
            sv(&["checkout", "-b", &local, "--track", &target])
        }
    } else {
        sv(&["checkout", &target])
    };
    let out = run_git(path, &args).await?;
    let mut message = if out.success {
        format!("已切换到 {}", target)
    } else {
        "切换失败，请查看原始输出".to_string()
    };
    if out.success && !remote.unwrap_or(false) {
        let head = run_git(path, &sv(&["rev-parse", "--abbrev-ref", "HEAD"])).await?;
        if head.success && head.stdout.trim() == "HEAD" {
            message = format!("已签出修订 {}（分离头指针）", target);
        }
    }
    Ok(GitOpResult {
        ok: out.success,
        output: combined(&out),
        message: Some(message),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn git_create_branch(
    root: String,
    name: String,
    checkout: Option<bool>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    let name = name.trim().to_string();
    if name.is_empty() || name.starts_with('-') {
        return Err("请输入有效的分支名称".to_string());
    }
    let check = run_git(path, &sv(&["check-ref-format", "--branch", &name])).await?;
    if !check.success {
        return Ok(GitOpResult {
            ok: false,
            output: combined(&check),
            message: Some(format!("无效的分支名称: {}", name)),
            ..Default::default()
        });
    }
    let args = if checkout.unwrap_or(true) {
        sv(&["checkout", "-b", &name])
    } else {
        sv(&["branch", &name])
    };
    let out = run_git(path, &args).await?;
    Ok(GitOpResult {
        ok: out.success,
        output: combined(&out),
        message: Some(if out.success {
            format!("已创建分支 {}", name)
        } else {
            "创建分支失败，请查看原始输出".to_string()
        }),
        ..Default::default()
    })
}

#[tauri::command]
pub async fn git_delete_branch(
    root: String,
    name: String,
    force: Option<bool>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    let name = name.trim().to_string();
    if !is_safe_ref_input(&name) {
        return Err(format!("无效的分支名称: {}", name));
    }
    let cur = run_git(path, &sv(&["symbolic-ref", "--short", "HEAD"])).await?;
    if cur.success && cur.stdout.trim() == name {
        return Ok(GitOpResult {
            ok: false,
            message: Some("不能删除当前所在的分支".to_string()),
            ..Default::default()
        });
    }
    let args = if force.unwrap_or(false) {
        sv(&["branch", "-D", &name])
    } else {
        sv(&["branch", "-d", &name])
    };
    let out = run_git(path, &args).await?;
    Ok(GitOpResult {
        ok: out.success,
        output: combined(&out),
        message: Some(if out.success {
            format!("已删除分支 {}", name)
        } else {
            "删除分支失败，请查看原始输出".to_string()
        }),
        ..Default::default()
    })
}

async fn abort_operation(path: &Path, log: &mut String) -> Result<bool, String> {
    let Some(op) = detect_operation(path).await else {
        return Ok(true);
    };
    let abort_args: Vec<String> = match op.as_str() {
        "merge" => sv(&["merge", "--abort"]),
        "rebase" => sv(&["rebase", "--abort"]),
        "cherry-pick" => sv(&["cherry-pick", "--abort"]),
        "revert" => sv(&["revert", "--abort"]),
        _ => return Ok(true),
    };
    let out = run_git(path, &abort_args).await?;
    log.push_str(&format!("$ git {}\n{}\n", abort_args.join(" "), combined(&out)));
    Ok(out.success)
}

#[tauri::command]
pub async fn git_resolve_take_remote(
    root: String,
    expected: Option<RepoSnapshot>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    if let Some(msg) = check_snapshot(path, expected.as_ref()).await? {
        return Ok(GitOpResult {
            ok: false,
            message: Some(msg),
            ..Default::default()
        });
    }
    let mut log = String::new();

    if !abort_operation(path, &mut log).await? {
        return Ok(GitOpResult {
            ok: false,
            output: log,
            message: Some("中止当前合并/变基状态失败，未执行任何重置".to_string()),
            ..Default::default()
        });
    }

    let up_out = run_git(
        path,
        &sv(&["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
    )
    .await?;
    let upstream = if up_out.success {
        let s = up_out.stdout.trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    } else {
        None
    };

    let branch_out = run_git(path, &sv(&["rev-parse", "--abbrev-ref", "HEAD"])).await?;
    let branch = branch_out.stdout.trim().to_string();
    if !branch_out.success || branch.is_empty() || branch == "HEAD" {
        return Ok(GitOpResult {
            ok: false,
            output: combine_log(&log, &up_out),
            message: Some("无法确定当前分支，未执行操作".to_string()),
            ..Default::default()
        });
    }

    let (fetch_args, target, had_upstream) = if let Some(up) = &upstream {
        let remote = up.split('/').next().unwrap_or("origin").to_string();
        (vec!["fetch".to_string(), remote, "--prune".to_string()], up.clone(), true)
    } else {
        let remotes_out = run_git(path, &sv(&["remote"])).await?;
        let remotes: Vec<String> = remotes_out
            .stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        if remotes.is_empty() {
            return Ok(GitOpResult {
                ok: false,
                output: log,
                message: Some("当前仓库没有配置远程，无法用远端覆盖本地".to_string()),
                ..Default::default()
            });
        }
        let remote = remotes
            .iter()
            .find(|r| r.as_str() == "origin")
            .cloned()
            .unwrap_or_else(|| remotes[0].clone());
        let t = format!("{}/{}", remote, branch);
        (vec!["fetch".to_string(), remote, "--prune".to_string()], t, false)
    };

    let fetch_out = run_git(path, &fetch_args).await?;
    log.push_str(&format!(
        "$ git {}\n{}\n",
        fetch_args.join(" "),
        combined(&fetch_out)
    ));
    if !fetch_out.success {
        return Ok(GitOpResult {
            ok: false,
            output: log,
            message: Some("Fetch 失败，未执行重置，本地仓库保持原样".to_string()),
            ..Default::default()
        });
    }

    if !had_upstream {
        let verify = run_git(
            path,
            &sv(&["rev-parse", "--verify", &format!("refs/remotes/{}", target)]),
        )
        .await?;
        if !verify.success {
            return Ok(GitOpResult {
                ok: false,
                output: combine_log(&log, &verify),
                message: Some(format!(
                    "当前分支 {} 没有配置上游分支，且远端不存在 {}/{}，无法用远端覆盖本地",
                    branch, target, branch
                )),
                ..Default::default()
            });
        }
    }

    let reset_args = vec!["reset".to_string(), "--hard".to_string(), target.clone()];
    let reset_out = run_git(path, &reset_args).await?;
    log.push_str(&format!(
        "$ git {}\n{}\n",
        reset_args.join(" "),
        combined(&reset_out)
    ));
    if !reset_out.success {
        return Ok(GitOpResult {
            ok: false,
            output: log,
            message: Some("重置本地分支失败，请查看原始输出".to_string()),
            ..Default::default()
        });
    }

    if !had_upstream {
        let set_args = vec![
            "branch".to_string(),
            format!("--set-upstream-to={}", target),
            branch.clone(),
        ];
        if let Ok(set_out) = run_git(path, &set_args).await {
            log.push_str(&format!(
                "$ git {}\n{}\n",
                set_args.join(" "),
                combined(&set_out)
            ));
        }
    }

    Ok(GitOpResult {
        ok: true,
        output: log,
        message: Some(format!("已中止进行中的操作（如有），并将 {} 重置为 {} 的版本", branch, target)),
        ..Default::default()
    })
}

fn combine_log(log: &str, out: &GitOut) -> String {
    let mut s = log.to_string();
    let c = combined(out);
    if !c.is_empty() {
        s.push_str(&c);
        s.push('\n');
    }
    s
}

#[tauri::command]
pub async fn git_resolve_take_local(
    root: String,
    expected: Option<RepoSnapshot>,
    expected_remote_sha: Option<String>,
) -> Result<GitOpResult, String> {
    let path = Path::new(&root);
    let _lock = crate::state::shared_git_locks().acquire(path).await;
    if let Some(msg) = check_snapshot(path, expected.as_ref()).await? {
        return Ok(GitOpResult {
            ok: false,
            message: Some(msg),
            ..Default::default()
        });
    }
    let mut log = String::new();

    if !abort_operation(path, &mut log).await? {
        return Ok(GitOpResult {
            ok: false,
            output: log,
            message: Some("中止当前合并/变基状态失败，未执行强制推送".to_string()),
            ..Default::default()
        });
    }

    let branch_out = run_git(path, &sv(&["rev-parse", "--abbrev-ref", "HEAD"])).await?;
    let branch = branch_out.stdout.trim().to_string();
    if !branch_out.success || branch.is_empty() || branch == "HEAD" {
        return Ok(GitOpResult {
            ok: false,
            output: combine_log(&log, &branch_out),
            message: Some("当前处于分离头指针状态或尚无提交，无法用本地覆盖远端".to_string()),
            ..Default::default()
        });
    }
    let up_out = run_git(
        path,
        &sv(&["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]),
    )
    .await?;
    let has_upstream = up_out.success && !up_out.stdout.trim().is_empty();

    let (remote_ref, expected_sha) = if has_upstream {
        let merge_cfg = run_git(
            path,
            &sv(&["config", "--get", &format!("branch.{}.merge", branch)]),
        )
        .await?;
        let cfg_ref = merge_cfg.stdout.trim().to_string();
        let remote_ref = if merge_cfg.success && cfg_ref.starts_with("refs/") {
            cfg_ref
        } else {
            format!("refs/heads/{}", branch)
        };
        let sha = match expected_remote_sha
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(s) => s.to_string(),
            None => match rev_parse_opt(path, "@{u}").await {
                Some(s) => s,
                None => {
                    return Ok(GitOpResult {
                        ok: false,
                        output: log,
                        message: Some(
                            "无法确定远端跟踪分支的提交，请先 Fetch 后再重试".to_string(),
                        ),
                        ..Default::default()
                    });
                }
            },
        };
        (remote_ref, sha)
    } else {
        let remotes_out = run_git(path, &sv(&["remote"])).await?;
        let remotes: Vec<String> = remotes_out
            .stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        if !remotes.iter().any(|r| r == "origin") {
            return Ok(GitOpResult {
                ok: false,
                output: combined(&remotes_out),
                message: Some("当前分支未设置上游分支，且仓库没有名为 origin 的远程".to_string()),
                ..Default::default()
            });
        }
        let tracking = format!("refs/remotes/origin/{}", branch);
        let sha = match expected_remote_sha
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(s) => s.to_string(),
            None => rev_parse_opt(path, &tracking).await.unwrap_or_default(),
        };
        (format!("refs/heads/{}", branch), sha)
    };

    if !expected_sha.is_empty() && !is_valid_sha(&expected_sha) {
        return Err(format!("无效的预期远端提交: {}", expected_sha));
    }
    let lease = format!("--force-with-lease={}:{}", remote_ref, expected_sha);
    let args: Vec<String> = if has_upstream {
        vec!["push".to_string(), lease]
    } else {
        vec![
            "push".to_string(),
            lease,
            "-u".to_string(),
            "origin".to_string(),
            branch.clone(),
        ]
    };
    let out = run_git(path, &args).await?;
    let lower = combined(&out).to_ascii_lowercase();
    let failed = !out.success;
    let lease_rejected = failed
        && (lower.contains("stale info")
            || lower.contains("[rejected]")
            || lower.contains("non-fast-forward")
            || lower.contains("fetch first"));
    let message = if out.success {
        format!("已使用本地分支 {} 的提交强制覆盖远端分支", branch)
    } else if lease_rejected {
        "远端分支可能已有新提交，--force-with-lease 被拒绝。请先 Fetch 核对差异，再决定是否重新确认覆盖。".to_string()
    } else {
        "强制推送失败，请查看原始输出".to_string()
    };
    Ok(GitOpResult {
        ok: out.success,
        output: combine_log(&log, &out),
        lease_rejected,
        message: Some(message),
        ..Default::default()
    })
}

fn validate_hash(hash: &str) -> Result<String, String> {
    let h = hash.trim();
    if h.is_empty() || !h.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("无效的提交哈希: {}", hash));
    }
    Ok(h.to_string())
}

#[tauri::command]
pub async fn git_log(
    root: String,
    branch: Option<String>,
    search: Option<String>,
    author: Option<String>,
    skip: Option<u32>,
    limit: Option<u32>,
) -> Result<Vec<CommitInfo>, String> {
    let path = Path::new(&root);
    let limit = limit.unwrap_or(200).clamp(1, 1000);
    let skip = skip.unwrap_or(0);
    let mut args: Vec<String> = vec![
        "log".to_string(),
        "--date=iso-strict".to_string(),
        "--encoding=UTF-8".to_string(),
        "--no-color".to_string(),
        "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ad%x1f%s%x1f%D%x1e".to_string(),
        format!("--max-count={}", limit),
        format!("--skip={}", skip),
    ];
    let search = search.unwrap_or_default().trim().to_string();
    let author = author.unwrap_or_default().trim().to_string();
    if !search.is_empty() || !author.is_empty() {
        args.push("--regexp-ignore-case".to_string());
    }
    if !search.is_empty() {
        args.push("--fixed-strings".to_string());
        args.push(format!("--grep={}", search));
    }
    if !author.is_empty() {
        args.push(format!("--author={}", author));
    }
    let branch = branch.unwrap_or_default().trim().to_string();
    args.push(if branch.is_empty() { "HEAD".to_string() } else { branch });

    let out = run_git(path, &args).await?;
    if !out.success {
        let err = out.stderr.to_ascii_lowercase();
        if err.contains("does not have any commits yet")
            || err.contains("unknown revision")
            || err.contains("does not exist")
        {
            return Ok(Vec::new());
        }
        return Err(format!("git log 失败: {}", out.stderr.trim()));
    }
    let mut commits = Vec::new();
    for raw in out.stdout.split('\x1e') {
        let rec = raw.trim_start_matches(['\n', '\r']);
        if rec.trim().is_empty() {
            continue;
        }
        let parts: Vec<&str> = rec.split('\x1f').collect();
        if parts.len() < 8 {
            continue;
        }
        commits.push(CommitInfo {
            hash: parts[0].trim().to_string(),
            short_hash: parts[1].trim().to_string(),
            parents: parts[2]
                .split_whitespace()
                .map(|s| s.to_string())
                .collect(),
            author: parts[3].to_string(),
            email: parts[4].to_string(),
            date: parts[5].trim().to_string(),
            subject: parts[6].to_string(),
            refs: parse_refs(parts[7]),
        });
    }
    Ok(commits)
}

#[tauri::command]
pub async fn git_branches(root: String) -> Result<GitBranches, String> {
    let path = Path::new(&root);
    let mut result = GitBranches::default();

    let locals_out = run_git(
        path,
        &sv(&[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname:short)%1f%(upstream:short)%1f%(HEAD)",
            "refs/heads",
        ]),
    )
    .await?;
    if locals_out.success {
        for line in locals_out.stdout.lines() {
            let parts: Vec<&str> = line.split('\x1f').collect();
            if parts.len() < 3 || parts[0].trim().is_empty() {
                continue;
            }
            let current = parts[2].trim() == "*";
            if current {
                result.current = Some(parts[0].trim().to_string());
            }
            result.branches.push(BranchInfo {
                name: parts[0].trim().to_string(),
                current,
                remote: false,
                upstream: if parts[1].trim().is_empty() {
                    None
                } else {
                    Some(parts[1].trim().to_string())
                },
            });
        }
    }
    if result.current.is_none() {
        if let Ok(out) = run_git(path, &sv(&["symbolic-ref", "--short", "HEAD"])).await {
            if out.success && !out.stdout.trim().is_empty() {
                let name = out.stdout.trim().to_string();
                result.current = Some(name.clone());
                result.branches.insert(
                    0,
                    BranchInfo {
                        name,
                        current: true,
                        remote: false,
                        upstream: None,
                    },
                );
            }
        }
    }
    let remotes_out = run_git(
        path,
        &sv(&[
            "for-each-ref",
            "--sort=refname",
            "--format=%(refname:short)",
            "refs/remotes",
        ]),
    )
    .await?;
    if remotes_out.success {
        for line in remotes_out.stdout.lines() {
            let name = line.trim();
            if name.is_empty() || name.ends_with("/HEAD") {
                continue;
            }
            result.branches.push(BranchInfo {
                name: name.to_string(),
                current: false,
                remote: true,
                upstream: None,
            });
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn git_show_commit(root: String, hash: String) -> Result<CommitDetail, String> {
    let path = Path::new(&root);
    let hash = validate_hash(&hash)?;
    let format = "--pretty=format:%H%x1f%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd%x1f%P%x1f%D%x1f%B";
    let out = run_git(
        path,
        &sv(&["show", "-s", "--date=iso-strict", "--encoding=UTF-8", format, &hash]),
    )
    .await?;
    if !out.success {
        return Err(format!("读取提交详情失败: {}", out.stderr.trim()));
    }
    let parts: Vec<&str> = out.stdout.splitn(10, '\x1f').collect();
    if parts.len() < 10 {
        return Err("提交详情格式异常".to_string());
    }
    let body = parts[9].trim_end().to_string();
    let subject = body.lines().next().unwrap_or("").trim().to_string();
    let parents: Vec<String> = parts[7].split_whitespace().map(|s| s.to_string()).collect();
    let info = CommitInfo {
        hash: parts[0].trim().to_string(),
        short_hash: short_hash(parts[0].trim()),
        parents: parents.clone(),
        author: parts[1].to_string(),
        email: parts[2].to_string(),
        date: parts[3].trim().to_string(),
        subject,
        refs: parse_refs(parts[8]),
    };

    // diff-tree prints nothing for merge commits unless diffed against a parent explicitly.
    let diff_out = if let Some(parent) = parents.first() {
        run_git(
            path,
            &sv(&[
                "diff-tree",
                "--no-commit-id",
                "--name-status",
                "-r",
                "-M",
                "-z",
                parent,
                &hash,
            ]),
        )
        .await?
    } else {
        run_git(
            path,
            &sv(&[
                "diff-tree",
                "--root",
                "--no-commit-id",
                "--name-status",
                "-r",
                "-M",
                "-z",
                &hash,
            ]),
        )
        .await?
    };
    if !diff_out.success {
        return Err(format!("读取提交改动文件失败: {}", diff_out.stderr.trim()));
    }
    let tokens: Vec<&str> = diff_out.stdout.split('\0').collect();
    let mut files: Vec<CommitFile> = Vec::new();
    let mut i = 0usize;
    while i < tokens.len() {
        let token = tokens[i];
        if token.is_empty() {
            i += 1;
            continue;
        }
        let status = token.chars().next().unwrap_or('M').to_string();
        if status == "R" || status == "C" {
            if i + 2 >= tokens.len() {
                break;
            }
            let old = tokens[i + 1].to_string();
            let new = tokens[i + 2].to_string();
            files.push(CommitFile {
                status,
                path: new,
                old_path: Some(old),
            });
            i += 3;
        } else {
            if i + 1 >= tokens.len() {
                break;
            }
            let file = tokens[i + 1].to_string();
            files.push(CommitFile {
                status: if status == "T" { "M".to_string() } else { status },
                path: file,
                old_path: None,
            });
            i += 2;
        }
    }
    Ok(CommitDetail { info, body, files })
}

async fn show_blob(root: &Path, rev: &str, rel: &str) -> Result<Option<Vec<u8>>, String> {
    let spec = format!("{}:{}", rev, normalize_rel(rel));
    let out = run_git(root, &[ "show".to_string(), spec ]).await?;
    if out.success {
        Ok(Some(out.stdout_bytes))
    } else {
        Ok(None)
    }
}

fn diff_from_bytes(
    path: String,
    old_path: Option<String>,
    old_label: String,
    new_label: String,
    old_bytes: Option<Vec<u8>>,
    new_bytes: Option<Vec<u8>>,
) -> DiffResult {
    let old_b = old_bytes.unwrap_or_default();
    let new_b = new_bytes.unwrap_or_default();
    let binary = is_binary(&old_b) || is_binary(&new_b);
    DiffResult {
        path,
        old_path,
        original: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&old_b).replace("\r\n", "\n")
        },
        modified: if binary {
            String::new()
        } else {
            String::from_utf8_lossy(&new_b).replace("\r\n", "\n")
        },
        binary,
        old_label,
        new_label,
    }
}

#[tauri::command]
pub async fn git_commit_diff(
    root: String,
    hash: String,
    path: String,
    old_path: Option<String>,
) -> Result<DiffResult, String> {
    let root_path = Path::new(&root);
    let hash = validate_hash(&hash)?;
    let new_path = normalize_rel(&path);
    let old_rel = old_path.map(|p| normalize_rel(&p)).unwrap_or_else(|| new_path.clone());
    let parents_out = run_git(root_path, &sv(&["rev-list", "--parents", "-n", "1", &hash])).await?;
    let parent = if parents_out.success {
        parents_out
            .stdout
            .split_whitespace()
            .nth(1)
            .map(|s| s.to_string())
    } else {
        None
    };
    let old_bytes = match &parent {
        Some(p) => show_blob(root_path, p, &old_rel).await?,
        None => None,
    };
    let new_bytes = show_blob(root_path, &hash, &new_path).await?;
    let old_label = match &parent {
        Some(p) => format!("{}:{}", short_hash(p), old_rel),
        None => format!("（空）:{}", old_rel),
    };
    let new_label = format!("{}:{}", short_hash(&hash), new_path);
    Ok(diff_from_bytes(
        new_path.clone(),
        Some(old_rel),
        old_label,
        new_label,
        old_bytes,
        new_bytes,
    ))
}

#[tauri::command]
pub async fn git_working_diff(
    root: String,
    path: String,
    orig_path: Option<String>,
) -> Result<DiffResult, String> {
    let root_path = Path::new(&root);
    let new_rel = normalize_rel(&path);
    let old_rel = orig_path
        .as_ref()
        .map(|p| normalize_rel(p))
        .unwrap_or_else(|| new_rel.clone());
    let head = run_git(root_path, &sv(&["rev-parse", "--verify", "HEAD"])).await?;
    let has_head = head.success;
    let old_bytes = if has_head {
        show_blob(root_path, "HEAD", &old_rel).await?
    } else {
        None
    };
    let abs = rel_to_abs(&root, &new_rel);
    let new_bytes = fs::read(&abs).ok();
    let old_label = if has_head {
        format!("HEAD:{}", old_rel)
    } else {
        format!("（空）:{}", old_rel)
    };
    Ok(diff_from_bytes(
        new_rel.clone(),
        orig_path.map(|p| normalize_rel(&p)),
        old_label,
        format!("工作区:{}", new_rel),
        old_bytes,
        new_bytes,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_porcelain_v2() {
        let sample = "# branch.oid 1234567890abcdef\0# branch.head feature/x\0# branch.upstream origin/feature/x\0# branch.ab +2 -1\0\
1 M. N... 100644 100644 100644 abc abc src/a b.ts\0\
1 .M N... 100644 100644 100644 abc abc C:\\proj\\中文.ts\0\
2 R. N... 100644 100644 100644 abc abc R100 new name.ts\0old name.ts\0\
u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict file.ts\0\
? untracked.txt\0";
        let st = parse_status_porcelain(sample);
        assert_eq!(st.branch.as_deref(), Some("feature/x"));
        assert_eq!(st.upstream.as_deref(), Some("origin/feature/x"));
        assert_eq!(st.ahead, 2);
        assert_eq!(st.behind, 1);
        assert_eq!(st.files.len(), 5);
        assert_eq!(st.files[0].path, "src/a b.ts");
        assert_eq!(st.files[0].status, "M");
        assert!(st.files[0].staged && !st.files[0].unstaged);
        assert_eq!(st.files[1].path, "C:\\proj\\中文.ts");
        assert!(st.files[1].unstaged);
        assert_eq!(st.files[2].orig_path.as_deref(), Some("old name.ts"));
        assert_eq!(st.files[2].status, "R");
        assert!(st.files[3].conflicted);
        assert_eq!(st.files[3].status, "C");
        assert!(st.files[4].untracked);
    }

    #[test]
    fn builds_commit_args_with_amend() {
        let selected = vec!["src/a.ts".to_string(), "src/b.ts".to_string()];
        assert_eq!(
            commit_args(false, true, "msg", &[]),
            vec!["commit", "-m", "msg"]
        );
        assert_eq!(
            commit_args(true, true, "msg", &[]),
            vec!["commit", "--amend", "-m", "msg"]
        );
        assert_eq!(
            commit_args(false, false, "msg", &selected),
            vec![
                "commit",
                "-m",
                "msg",
                "--",
                ":(literal)src/a.ts",
                ":(literal)src/b.ts"
            ]
        );
        assert_eq!(
            commit_args(true, false, "msg", &selected),
            vec![
                "commit",
                "--amend",
                "-m",
                "msg",
                "--only",
                "--",
                ":(literal)src/a.ts",
                ":(literal)src/b.ts"
            ]
        );
    }

    #[test]
    fn rejects_unsafe_ref_inputs() {
        assert!(is_safe_ref_input("feature/new-ui"));
        assert!(is_safe_ref_input("origin/main"));
        assert!(!is_safe_ref_input(""));
        assert!(!is_safe_ref_input("-D"));
        assert!(!is_safe_ref_input("main branch"));
        assert!(!is_safe_ref_input("a\nb"));
    }
}
