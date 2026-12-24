use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::git::*;

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Sandbox {
    dir: PathBuf,
}

impl Sandbox {
    fn new(name: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "balsa-it-{}-{}-{}-{}",
            name,
            std::process::id(),
            nanos,
            COUNTER.fetch_add(1, Ordering::SeqCst)
        ));
        fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.dir.join(rel)
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.dir);
    }
}

struct Fixture {
    sb: Sandbox,
    remote: PathBuf,
    local: PathBuf,
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .current_dir(dir)
        .args(["-c", "core.autocrlf=false"])
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("LC_ALL", "C")
        .output()
        .unwrap_or_else(|e| panic!("spawn git {:?} failed: {}", args, e));
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert!(
        out.status.success(),
        "git {:?} failed\nstdout:\n{}\nstderr:\n{}",
        args,
        stdout,
        stderr
    );
    stdout
}

fn configure(dir: &Path, name: &str, email: &str) {
    git(dir, &["config", "user.name", name]);
    git(dir, &["config", "user.email", email]);
    git(dir, &["config", "commit.gpgsign", "false"]);
    git(dir, &["config", "core.autocrlf", "false"]);
}

fn fixture(name: &str) -> Fixture {
    let sb = Sandbox::new(name);
    let remote = sb.path("remote.git");
    git(
        &sb.dir,
        &["init", "--bare", "-b", "main", &remote.to_string_lossy()],
    );
    let local = sb.path("work");
    git(&sb.dir, &["init", "-b", "main", &local.to_string_lossy()]);
    configure(&local, "Local Dev", "local@example.com");
    let url = remote.to_string_lossy().replace('\\', "/");
    git(&local, &["remote", "add", "origin", &url]);
    Fixture { sb, remote, local }
}

impl Fixture {
    fn clone_remote(&self, name: &str) -> PathBuf {
        let dir = self.sb.path(name);
        let url = self.remote.to_string_lossy().replace('\\', "/");
        git(
            &self.sb.dir,
            &["clone", "--quiet", &url, &dir.to_string_lossy()],
        );
        configure(&dir, "Other Dev", "other@example.com");
        dir
    }
}

fn root_str(p: &Path) -> String {
    p.to_string_lossy().to_string()
}

fn write(dir: &Path, rel: &str, content: &str) {
    let p = dir.join(rel);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(p, content).unwrap();
}

fn read(dir: &Path, rel: &str) -> String {
    fs::read_to_string(dir.join(rel))
        .unwrap()
        .replace("\r\n", "\n")
}

fn commit_all(dir: &Path, msg: &str) {
    git(dir, &["add", "-A"]);
    git(dir, &["commit", "-m", msg]);
}

#[tokio::test]
async fn status_lists_individual_files_in_new_directories() {
    let sb = Sandbox::new("untracked");
    git(&sb.dir, &["init", "-b", "main"]);
    git(&sb.dir, &["config", "status.showUntrackedFiles", "normal"]);
    write(&sb.dir, "new/.gitignore", "*.tmp\n");
    write(&sb.dir, "new/index.ts", "export {};\n");
    write(&sb.dir, "new/sub/中文 file.ts", "export {};\n");
    write(&sb.dir, "new/sub/cache.tmp", "ignored");

    let st = git_status(root_str(&sb.dir)).await.unwrap();
    assert!(st.files.iter().all(|f| f.untracked));
    let paths: Vec<_> = st.files.iter().map(|f| f.path.as_str()).collect();
    assert_eq!(paths, ["new/.gitignore", "new/index.ts", "new/sub/中文 file.ts"]);
}

#[tokio::test]
async fn status_commit_push_and_partial_commit() {
    let fx = fixture("status");
    let local = root_str(&fx.local);
    write(&fx.local, "a.txt", "a1\n");
    write(&fx.local, "b.txt", "b1\n");

    let st = git_status(local.clone()).await.unwrap();
    assert!(st.is_repo);
    assert_eq!(st.branch.as_deref(), Some("main"));
    assert_eq!(st.files.len(), 2);
    assert!(st.files.iter().all(|f| f.untracked));
    assert!(st.has_remote);
    assert_eq!(st.remote_name.as_deref(), Some("origin"));

    let res = git_commit(local.clone(), "init".into(), None, true, None)
        .await
        .unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(res.commit_hash.as_ref().unwrap().len(), 7);
    let st = git_status(local.clone()).await.unwrap();
    assert!(st.files.is_empty());
    assert_eq!((st.ahead, st.behind), (0, 0));

    let push = git_push(local.clone()).await.unwrap();
    assert!(push.ok, "{}", push.output);
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.upstream.as_deref(), Some("origin/main"));

    write(&fx.local, "a.txt", "a2\n");
    write(&fx.local, "b.txt", "b2\n");
    let res = git_commit(
        local.clone(),
        "only a".into(),
        Some(vec!["a.txt".into()]),
        false,
        None,
    )
    .await
    .unwrap();
    assert!(res.ok, "{}", res.output);
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.files.len(), 1);
    assert_eq!(st.files[0].path, "b.txt");
    assert!(st.files[0].unstaged);
    assert_eq!(git(&fx.local, &["show", "HEAD:a.txt"]), "a2\n");

    let empty = git_commit(local.clone(), "   ".into(), None, true, None)
        .await
        .unwrap();
    assert!(!empty.ok);

    // commit and push together
    write(&fx.local, "c.txt", "c\n");
    let cp = git_commit_and_push(local.clone(), "with push".into(), None, true, None)
        .await
        .unwrap();
    assert!(cp.ok, "{}", cp.output);
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim()
    );

    // partial commit of an already staged deletion
    write(&fx.local, "d.txt", "d\n");
    assert!(
        git_commit(local.clone(), "add d".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    git(&fx.local, &["rm", "-q", "d.txt"]);
    let res = git_commit(
        local.clone(),
        "delete d".into(),
        Some(vec!["d.txt".into()]),
        false,
        None,
    )
    .await
    .unwrap();
    assert!(res.ok, "{}", res.output);
    assert!(git_status(local.clone()).await.unwrap().files.is_empty());
    assert!(!git(&fx.local, &["ls-tree", "-r", "--name-only", "HEAD"]).contains("d.txt"));
}

#[tokio::test]
async fn amend_and_discard_restore_worktree() {
    let fx = fixture("discard");
    let local = root_str(&fx.local);
    write(&fx.local, "tracked.txt", "base\n");
    write(&fx.local, "remove-me.txt", "bye\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);

    write(&fx.local, "tracked.txt", "changed\n");
    write(&fx.local, "untracked.txt", "u\n");
    write(&fx.local, "newdir/nested.txt", "n\n");
    let st = git_status(local.clone()).await.unwrap();
    let untracked: Vec<&str> = st
        .files
        .iter()
        .filter(|f| f.untracked)
        .map(|f| f.path.as_str())
        .collect();
    assert!(untracked.contains(&"untracked.txt"));
    assert!(untracked.iter().any(|p| p.starts_with("newdir")));

    let res = git_discard(
        local.clone(),
        vec![
            DiscardItem {
                path: "tracked.txt".into(),
                orig_path: None,
                untracked: false,
            },
            DiscardItem {
                path: "untracked.txt".into(),
                orig_path: None,
                untracked: true,
            },
            DiscardItem {
                path: "newdir".into(),
                orig_path: None,
                untracked: true,
            },
        ],
        None,
    )
    .await
    .unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(read(&fx.local, "tracked.txt"), "base\n");
    assert!(!fx.local.join("untracked.txt").exists());
    assert!(!fx.local.join("newdir").exists());
    assert!(git_status(local.clone()).await.unwrap().files.is_empty());

    // staged new file discard deletes it, staged deletion discard restores it
    write(&fx.local, "staged-new.txt", "new\n");
    git(&fx.local, &["add", "staged-new.txt"]);
    git(&fx.local, &["rm", "-q", "remove-me.txt"]);
    let res = git_discard(
        local.clone(),
        vec![
            DiscardItem {
                path: "staged-new.txt".into(),
                orig_path: None,
                untracked: false,
            },
            DiscardItem {
                path: "remove-me.txt".into(),
                orig_path: None,
                untracked: false,
            },
        ],
        None,
    )
    .await
    .unwrap();
    assert!(res.ok, "{}", res.output);
    assert!(!fx.local.join("staged-new.txt").exists());
    assert_eq!(read(&fx.local, "remove-me.txt"), "bye\n");
    assert!(git_status(local.clone()).await.unwrap().files.is_empty());

    write(&fx.local, "tracked.txt", "amended\n");
    let res = git_commit(local.clone(), "base amended".into(), None, true, Some(true))
        .await
        .unwrap();
    assert!(res.ok, "{}", res.output);
    let log = git_log(local.clone(), None, None, None, None, None)
        .await
        .unwrap();
    assert_eq!(log.len(), 1);
    assert_eq!(log[0].subject, "base amended");
    assert_eq!(read(&fx.local, "tracked.txt"), "amended\n");

    // discard a staged rename restores the old name and removes the new one
    git(&fx.local, &["mv", "tracked.txt", "tracked-renamed.txt"]);
    let st = git_status(local.clone()).await.unwrap();
    let renamed = st
        .files
        .iter()
        .find(|f| f.path == "tracked-renamed.txt")
        .expect("rename listed in status");
    assert_eq!(renamed.status, "R");
    assert_eq!(renamed.orig_path.as_deref(), Some("tracked.txt"));
    let res = git_discard(
        local.clone(),
        vec![DiscardItem {
            path: renamed.path.clone(),
            orig_path: renamed.orig_path.clone(),
            untracked: false,
        }],
        None,
    )
    .await
    .unwrap();
    assert!(res.ok, "{}", res.output);
    assert!(git_status(local.clone()).await.unwrap().files.is_empty());
    assert!(!fx.local.join("tracked-renamed.txt").exists());
    assert_eq!(read(&fx.local, "tracked.txt"), "amended\n");
}

#[tokio::test]
async fn branch_create_checkout_delete_and_remote_tracking() {
    let fx = fixture("branches");
    let local = root_str(&fx.local);
    write(&fx.local, "a.txt", "a\n");
    assert!(
        git_commit(local.clone(), "init".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);

    let res = git_create_branch(local.clone(), "feature/login".into(), Some(true))
        .await
        .unwrap();
    assert!(res.ok, "{}", res.output);
    write(&fx.local, "login.txt", "1\n");
    assert!(
        git_commit(local.clone(), "login".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);

    let bad = git_create_branch(local.clone(), "bad name".into(), Some(true))
        .await
        .unwrap();
    assert!(!bad.ok);

    // local-only unmerged branch requires force to delete
    let res = git_create_branch(local.clone(), "topic/wip".into(), Some(true))
        .await
        .unwrap();
    assert!(res.ok, "{}", res.output);
    write(&fx.local, "wip.txt", "wip\n");
    assert!(
        git_commit(local.clone(), "wip".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    let del_cur = git_delete_branch(local.clone(), "topic/wip".into(), None)
        .await
        .unwrap();
    assert!(!del_cur.ok);
    assert!(git_checkout(local.clone(), "main".into(), None)
        .await
        .unwrap()
        .ok);
    let del = git_delete_branch(local.clone(), "topic/wip".into(), None)
        .await
        .unwrap();
    assert!(!del.ok);
    let del = git_delete_branch(local.clone(), "topic/wip".into(), Some(true))
        .await
        .unwrap();
    assert!(del.ok, "{}", del.output);

    assert!(git_checkout(local.clone(), "feature/login".into(), None)
        .await
        .unwrap()
        .ok);
    let del_cur = git_delete_branch(local.clone(), "feature/login".into(), None)
        .await
        .unwrap();
    assert!(!del_cur.ok);
    assert!(git_checkout(local.clone(), "main".into(), None)
        .await
        .unwrap()
        .ok);
    let del = git_delete_branch(local.clone(), "feature/login".into(), Some(true))
        .await
        .unwrap();
    assert!(del.ok, "{}", del.output);

    let branches = git_branches(local.clone()).await.unwrap();
    assert_eq!(branches.current.as_deref(), Some("main"));
    assert!(branches
        .branches
        .iter()
        .any(|b| b.name == "origin/main" && b.remote));
    assert!(branches
        .branches
        .iter()
        .any(|b| b.name == "origin/feature/login" && b.remote));
    assert!(!branches
        .branches
        .iter()
        .any(|b| b.name == "feature/login" && !b.remote));

    let co = git_checkout(local.clone(), "origin/feature/login".into(), Some(true))
        .await
        .unwrap();
    assert!(co.ok, "{}", co.output);
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.branch.as_deref(), Some("feature/login"));
    assert_eq!(st.upstream.as_deref(), Some("origin/feature/login"));

    let head = git(&fx.local, &["rev-parse", "HEAD~1"]).trim().to_string();
    let co = git_checkout(local.clone(), head, None).await.unwrap();
    assert!(co.ok, "{}", co.output);
    let st = git_status(local.clone()).await.unwrap();
    assert!(st.detached);
}

#[tokio::test]
async fn merge_conflict_detected_and_take_remote_resets() {
    let fx = fixture("merge-remote");
    let local = root_str(&fx.local);
    write(&fx.local, "conflict.txt", "base\n");
    write(&fx.local, "keep.txt", "keep\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);

    let other = fx.clone_remote("other");
    write(&other, "conflict.txt", "remote\n");
    commit_all(&other, "remote change");
    git(&other, &["push"]);

    write(&fx.local, "conflict.txt", "local\n");
    assert!(
        git_commit(local.clone(), "local change".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );

    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(!pull.ok);
    assert!(pull.conflict, "{}", pull.output);
    assert_eq!(pull.operation.as_deref(), Some("merge"));
    assert_eq!(pull.conflict_files, vec!["conflict.txt".to_string()]);

    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.operation.as_deref(), Some("merge"));
    assert_eq!(st.conflicted, vec!["conflict.txt".to_string()]);
    let cf = st
        .files
        .iter()
        .find(|f| f.path == "conflict.txt")
        .unwrap();
    assert!(cf.conflicted);
    write(&fx.local, "dirty-untracked.txt", "dirty\n");

    let res = git_resolve_take_remote(local.clone(), None).await.unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(read(&fx.local, "conflict.txt"), "remote\n");
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.operation, None);
    assert!(st.conflicted.is_empty());
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        git(&other, &["rev-parse", "HEAD"]).trim()
    );
}

#[tokio::test]
async fn take_local_force_with_lease_and_stale_rejection() {
    let fx = fixture("lease");
    let local = root_str(&fx.local);
    write(&fx.local, "f.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    let other = fx.clone_remote("other");

    // conflict -> take local succeeds while remote matches local's tracking ref
    write(&other, "f.txt", "remote1\n");
    commit_all(&other, "remote1");
    git(&other, &["push"]);
    assert!(git_fetch(local.clone()).await.unwrap().ok);
    write(&fx.local, "f.txt", "local1\n");
    assert!(
        git_commit(local.clone(), "local1".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(pull.conflict, "{}", pull.output);
    let res = git_resolve_take_local(local.clone(), None, None).await.unwrap();
    assert!(res.ok, "{}", res.output);
    assert!(!res.lease_rejected);
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim()
    );
    assert_eq!(read(&fx.local, "f.txt"), "local1\n");

    // remote advances without local fetch -> stale info rejection
    git(&other, &["fetch", "origin"]);
    git(&other, &["reset", "--hard", "origin/main"]);
    write(&other, "f.txt", "remote2\n");
    commit_all(&other, "remote2");
    git(&other, &["push"]);
    write(&fx.local, "f.txt", "local2\n");
    assert!(
        git_commit(local.clone(), "local2".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    let res = git_resolve_take_local(local.clone(), None, None).await.unwrap();
    assert!(!res.ok);
    assert!(res.lease_rejected, "output: {}", res.output);
    assert_eq!(
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim(),
        git(&other, &["rev-parse", "HEAD"]).trim()
    );

    // fetch and re-confirm -> overwrite remote with local
    assert!(git_fetch(local.clone()).await.unwrap().ok);
    let res = git_resolve_take_local(local.clone(), None, None).await.unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim()
    );
    assert_eq!(read(&fx.local, "f.txt"), "local2\n");
}

#[tokio::test]
async fn rebase_conflict_detected_and_take_remote_aborts() {
    let fx = fixture("rebase");
    let local = root_str(&fx.local);
    write(&fx.local, "f.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    let other = fx.clone_remote("other");
    write(&other, "f.txt", "remote\n");
    commit_all(&other, "remote change");
    git(&other, &["push"]);
    write(&fx.local, "f.txt", "local\n");
    assert!(
        git_commit(local.clone(), "local change".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );

    let pull = git_pull(local.clone(), "rebase".into()).await.unwrap();
    assert!(!pull.ok);
    assert!(pull.conflict, "{}", pull.output);
    assert_eq!(pull.operation.as_deref(), Some("rebase"));
    assert!(pull.conflict_files.contains(&"f.txt".to_string()));
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.operation.as_deref(), Some("rebase"));

    let res = git_resolve_take_remote(local.clone(), None).await.unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(read(&fx.local, "f.txt"), "remote\n");
    assert_eq!(git_status(local.clone()).await.unwrap().operation, None);
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        git(&other, &["rev-parse", "HEAD"]).trim()
    );
}

#[tokio::test]
async fn log_filters_diffs_and_clean_pull_modes() {
    let fx = fixture("log");
    let local = root_str(&fx.local);
    write(&fx.local, "src/a.txt", "line1\nline2\n");
    write(&fx.local, "rename-me.txt", "rename content\n");
    write(&fx.local, "bin.dat", "abc\0def");
    assert!(
        git_commit(local.clone(), "initial commit".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);

    let other = fx.clone_remote("other");
    write(&other, "remote.txt", "from remote\n");
    commit_all(&other, "remote feature");
    git(&other, &["push"]);

    configure(&fx.local, "Alice", "alice@example.com");
    write(&fx.local, "src/a.txt", "line1\nlocal\n");
    assert!(
        git_commit(local.clone(), "local tweak".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_fetch(local.clone()).await.unwrap().ok);
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!((st.ahead, st.behind), (1, 1));

    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(pull.ok, "{}", pull.output);
    let log = git_log(local.clone(), None, None, None, None, None)
        .await
        .unwrap();
    let merge = log
        .iter()
        .find(|c| c.parents.len() == 2)
        .expect("merge commit in log");
    assert!(merge.subject.starts_with("Merge"));
    let detail = git_show_commit(local.clone(), merge.hash.clone())
        .await
        .unwrap();
    assert!(
        detail.files.iter().any(|f| f.path == "remote.txt"),
        "merge commit files: {:?}",
        detail.files
    );
    let merge_diff = git_commit_diff(local.clone(), merge.hash.clone(), "remote.txt".into(), None)
        .await
        .unwrap();
    assert_eq!(merge_diff.original, "");
    assert_eq!(merge_diff.modified, "from remote\n");

    let by_search = git_log(
        local.clone(),
        None,
        Some("remote feature".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(by_search.len(), 1);
    assert_eq!(by_search[0].subject, "remote feature");
    let by_author = git_log(
        local.clone(),
        None,
        None,
        Some("Alice".into()),
        None,
        None,
    )
    .await
    .unwrap();
    assert!(!by_author.is_empty());
    assert!(by_author.iter().all(|c| c.author == "Alice"));
    let page1 = git_log(local.clone(), None, None, None, Some(0), Some(1))
        .await
        .unwrap();
    let page2 = git_log(local.clone(), None, None, None, Some(1), Some(1))
        .await
        .unwrap();
    assert_eq!(page1.len(), 1);
    assert_eq!(page2.len(), 1);
    assert_ne!(page1[0].hash, page2[0].hash);
    let remote_log = git_log(
        local.clone(),
        Some("origin/main".into()),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(remote_log.len(), 2);
    assert_eq!(remote_log[0].subject, "remote feature");

    let first = log.iter().find(|c| c.parents.is_empty()).unwrap();
    let diff = git_commit_diff(local.clone(), first.hash.clone(), "src/a.txt".into(), None)
        .await
        .unwrap();
    assert!(!diff.binary);
    assert_eq!(diff.original, "");
    assert_eq!(diff.modified, "line1\nline2\n");
    assert!(diff.old_label.contains("src/a.txt"));
    let bin_diff = git_commit_diff(local.clone(), first.hash.clone(), "bin.dat".into(), None)
        .await
        .unwrap();
    assert!(bin_diff.binary);

    write(&fx.local, "src/a.txt", "line1\nworktree\n");
    write(&fx.local, "brand-new.txt", "hello\n");
    let wdiff = git_working_diff(local.clone(), "src/a.txt".into(), None)
        .await
        .unwrap();
    assert_eq!(wdiff.modified, "line1\nworktree\n");
    assert_ne!(wdiff.original, "line1\nworktree\n");
    let new_diff = git_working_diff(local.clone(), "brand-new.txt".into(), None)
        .await
        .unwrap();
    assert_eq!(new_diff.original, "");
    assert_eq!(new_diff.modified, "hello\n");
    assert!(
        git_discard(
            local.clone(),
            vec![DiscardItem {
                path: "brand-new.txt".into(),
                orig_path: None,
                untracked: true,
            }],
            None,
        )
        .await
        .unwrap()
        .ok
    );

    git(&fx.local, &["mv", "rename-me.txt", "renamed.txt"]);
    let rename_commit = git_commit(
        local.clone(),
        "rename file".into(),
        Some(vec!["renamed.txt".into(), "rename-me.txt".into()]),
        false,
        None,
    )
    .await
    .unwrap();
    assert!(rename_commit.ok, "{}", rename_commit.output);
    let log2 = git_log(
        local.clone(),
        None,
        Some("rename file".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(log2.len(), 1);
    let rd = git_show_commit(local.clone(), log2[0].hash.clone())
        .await
        .unwrap();
    let moved = rd
        .files
        .iter()
        .find(|f| f.path == "renamed.txt")
        .expect("renamed file listed");
    assert_eq!(moved.status, "R");
    assert_eq!(moved.old_path.as_deref(), Some("rename-me.txt"));
    let rdiff = git_commit_diff(
        local.clone(),
        log2[0].hash.clone(),
        "renamed.txt".into(),
        Some("rename-me.txt".into()),
    )
    .await
    .unwrap();
    assert_eq!(rdiff.original, "rename content\n");
    assert_eq!(rdiff.modified, "rename content\n");

    // clean pull with rebase
    assert!(git_push(local.clone()).await.unwrap().ok);
    git(&other, &["fetch", "origin"]);
    git(&other, &["reset", "--hard", "origin/main"]);
    write(&other, "remote2.txt", "r2\n");
    commit_all(&other, "remote second");
    git(&other, &["push"]);
    write(&fx.local, "src/a.txt", "line1\nlocal rebased\n");
    assert!(
        git_commit(local.clone(), "local rebased commit".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_fetch(local.clone()).await.unwrap().ok);
    let pull = git_pull(local.clone(), "rebase".into()).await.unwrap();
    assert!(pull.ok, "{}", pull.output);
    let log3 = git_log(
        local.clone(),
        None,
        Some("local rebased commit".into()),
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(log3.len(), 1);
    assert_eq!(log3[0].parents.len(), 1);
    assert_eq!(
        log3[0].parents[0],
        git(&fx.local, &["rev-parse", "origin/main"]).trim()
    );
}

fn snapshot_of(st: &GitStatus) -> RepoSnapshot {
    RepoSnapshot {
        head: st.head.clone(),
        upstream: st.upstream.clone(),
        operation: st.operation.clone(),
        conflicted: st.conflicted.clone(),
    }
}

#[tokio::test]
async fn worktree_detects_merge_conflict_operation() {
    let fx = fixture("worktree");
    let local = root_str(&fx.local);
    write(&fx.local, "shared.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );

    let wt = fx.sb.path("linked-wt");
    let wt_s = root_str(&wt);
    git(&fx.local, &["worktree", "add", "-b", "wt-branch", &wt_s]);

    write(&fx.local, "shared.txt", "main-change\n");
    assert!(
        git_commit(local.clone(), "main change".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    write(&wt, "shared.txt", "wt-change\n");
    assert!(
        git_commit(wt_s.clone(), "wt change".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );

    let out = Command::new("git")
        .current_dir(&wt)
        .args(["merge", "main"])
        .output()
        .unwrap();
    assert!(!out.status.success());

    let st = git_status(wt_s.clone()).await.unwrap();
    assert_eq!(st.branch.as_deref(), Some("wt-branch"));
    assert_eq!(st.operation.as_deref(), Some("merge"));
    assert_eq!(st.conflicted, vec!["shared.txt".to_string()]);
    assert!(st.head.is_some());

    let main_st = git_status(local.clone()).await.unwrap();
    assert_eq!(main_st.operation, None);

    let snap = snapshot_of(&st);
    let res = git_resolve_take_local(wt_s.clone(), Some(snap), None)
        .await
        .unwrap();
    assert!(res.ok, "{}", res.output);
    let st = git_status(wt_s.clone()).await.unwrap();
    assert_eq!(st.operation, None);
    assert!(st.conflicted.is_empty());
    assert_eq!(read(&wt, "shared.txt"), "wt-change\n");
    assert_eq!(
        git(&fx.remote, &["rev-parse", "refs/heads/wt-branch"]).trim(),
        git(&wt, &["rev-parse", "HEAD"]).trim()
    );
}

#[tokio::test]
async fn explicit_lease_rejects_stale_remote_even_after_fetch() {
    let fx = fixture("explicit-lease");
    let local = root_str(&fx.local);
    write(&fx.local, "f.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    let other = fx.clone_remote("other");

    write(&other, "f.txt", "remote1\n");
    commit_all(&other, "remote1");
    git(&other, &["push"]);
    assert!(git_fetch(local.clone()).await.unwrap().ok);
    write(&fx.local, "f.txt", "local1\n");
    assert!(
        git_commit(local.clone(), "local1".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(pull.conflict, "{}", pull.output);

    let st = git_status(local.clone()).await.unwrap();
    let snap = snapshot_of(&st);
    let confirmed_remote_sha = st.upstream_sha.clone().expect("upstream sha");

    // Remote advances after confirmation (no local fetch yet): explicit lease rejects.
    git(&other, &["fetch", "origin"]);
    git(&other, &["reset", "--hard", "origin/main"]);
    write(&other, "f.txt", "remote2\n");
    commit_all(&other, "remote2");
    git(&other, &["push"]);

    let res = git_resolve_take_local(
        local.clone(),
        Some(snap.clone()),
        Some(confirmed_remote_sha.clone()),
    )
    .await
    .unwrap();
    assert!(!res.ok);
    assert!(res.lease_rejected, "output: {}", res.output);
    assert_eq!(
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim(),
        git(&other, &["rev-parse", "HEAD"]).trim()
    );

    // A background fetch updates the local tracking ref, but the explicit
    // confirmation-time SHA still guards the push instead of silently passing.
    // Recreate the same conflict against the refreshed remote state.
    assert!(git_fetch(local.clone()).await.unwrap().ok);
    let out = Command::new("git")
        .current_dir(&fx.local)
        .args(["merge", "origin/main"])
        .output()
        .unwrap();
    assert!(!out.status.success());
    let recreated = git_status(local.clone()).await.unwrap();
    assert_eq!(recreated.operation.as_deref(), Some("merge"));
    assert_eq!(snapshot_of(&recreated).head, snap.head);
    assert_eq!(snapshot_of(&recreated).upstream, snap.upstream);
    assert_eq!(snapshot_of(&recreated).conflicted, snap.conflicted);

    let res = git_resolve_take_local(
        local.clone(),
        Some(snap.clone()),
        Some(confirmed_remote_sha.clone()),
    )
    .await
    .unwrap();
    assert!(!res.ok);
    assert!(res.lease_rejected, "output: {}", res.output);
    assert_eq!(
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim(),
        git(&other, &["rev-parse", "HEAD"]).trim()
    );

    // Re-confirming with the refreshed tracking SHA succeeds.
    let st = git_status(local.clone()).await.unwrap();
    let fresh_snap = snapshot_of(&st);
    let fresh_remote_sha = st.upstream_sha.clone().unwrap();
    assert_ne!(fresh_remote_sha, confirmed_remote_sha);
    let res = git_resolve_take_local(local.clone(), Some(fresh_snap), Some(fresh_remote_sha))
        .await
        .unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim()
    );
    assert_eq!(read(&fx.local, "f.txt"), "local1\n");
}

#[tokio::test]
async fn stale_snapshot_rejects_take_remote_and_take_local() {
    let fx = fixture("snapshot-resolve");
    let local = root_str(&fx.local);
    write(&fx.local, "conflict.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    let other = fx.clone_remote("other");
    write(&other, "conflict.txt", "remote\n");
    commit_all(&other, "remote change");
    git(&other, &["push"]);
    write(&fx.local, "conflict.txt", "local\n");
    assert!(
        git_commit(local.clone(), "local change".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(pull.conflict, "{}", pull.output);

    let st = git_status(local.clone()).await.unwrap();
    let stale = snapshot_of(&st);
    let local_head = st.head.clone().unwrap();

    // External agent aborts the merge before the user's confirmation executes.
    git(&fx.local, &["merge", "--abort"]);

    let res = git_resolve_take_remote(local.clone(), Some(stale.clone()))
        .await
        .unwrap();
    assert!(!res.ok);
    assert!(
        res.message.as_deref().unwrap_or("").contains("已发生变化"),
        "message: {:?}",
        res.message
    );
    assert_eq!(
        git(&fx.local, &["rev-parse", "HEAD"]).trim(),
        local_head,
        "take_remote must not reset when snapshot is stale"
    );
    assert_eq!(read(&fx.local, "conflict.txt"), "local\n");

    let res = git_resolve_take_local(local.clone(), Some(stale), None)
        .await
        .unwrap();
    assert!(!res.ok);
    assert!(
        res.message.as_deref().unwrap_or("").contains("已发生变化"),
        "message: {:?}",
        res.message
    );
    assert_eq!(
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim(),
        git(&other, &["rev-parse", "HEAD"]).trim(),
        "take_local must not force-push when snapshot is stale"
    );
}

#[tokio::test]
async fn stale_snapshot_rejects_discard() {
    let fx = fixture("snapshot-discard");
    let local = root_str(&fx.local);
    write(&fx.local, "tracked.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    write(&fx.local, "tracked.txt", "local edit\n");
    let st = git_status(local.clone()).await.unwrap();
    let stale = snapshot_of(&st);

    // External agent commits the worktree change, so HEAD moves.
    commit_all(&fx.local, "external commit");

    let res = git_discard(
        local.clone(),
        vec![DiscardItem {
            path: "tracked.txt".into(),
            orig_path: None,
            untracked: false,
        }],
        Some(stale),
    )
    .await
    .unwrap();
    assert!(!res.ok);
    assert!(
        res.message.as_deref().unwrap_or("").contains("已发生变化"),
        "message: {:?}",
        res.message
    );
    assert_eq!(read(&fx.local, "tracked.txt"), "local edit\n");
}

#[tokio::test]
async fn empty_repo_edge_cases() {
    let fx = fixture("empty");
    let local = root_str(&fx.local);

    let st = git_status(local.clone()).await.unwrap();
    assert!(st.is_repo);
    assert_eq!(st.branch.as_deref(), Some("main"));
    assert!(st.head.is_none());
    assert!(!st.detached);

    // log must not error on an unborn branch
    let log = git_log(local.clone(), None, None, None, None, None)
        .await
        .unwrap();
    assert!(log.is_empty());

    let branches = git_branches(local.clone()).await.unwrap();
    assert_eq!(branches.current.as_deref(), Some("main"));
    assert!(branches.branches.iter().any(|b| b.name == "main" && b.current));

    // pull without commits gets a clear message, not raw failure text
    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(!pull.ok);
    assert!(
        pull.message.as_deref().unwrap_or("").contains("尚无提交"),
        "message: {:?}",
        pull.message
    );

    // push gets a clear message
    let push = git_push(local.clone()).await.unwrap();
    assert!(!push.ok);
    assert!(push.message.is_some());

    // first commit on unborn branch still works, then push -u origin main
    write(&fx.local, "first.txt", "hello\n");
    let c = git_commit(local.clone(), "first".into(), None, true, None)
        .await
        .unwrap();
    assert!(c.ok, "{}", c.output);
    let push = git_push(local.clone()).await.unwrap();
    assert!(push.ok, "{}", push.output);
    assert_eq!(
        git(&fx.remote, &["rev-parse", "refs/heads/main"]).trim(),
        git(&fx.local, &["rev-parse", "HEAD"]).trim()
    );
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.upstream.as_deref(), Some("origin/main"));

    // git_working_diff on an unborn repo treats HEAD as empty
    write(&fx.local, "draft.txt", "draft\n");
    let diff = git_working_diff(local.clone(), "draft.txt".into(), None)
        .await
        .unwrap();
    assert_eq!(diff.original, "");
    assert_eq!(diff.modified, "draft\n");
}

#[tokio::test]
async fn detached_head_and_no_upstream_edges() {
    let fx = fixture("detached");
    let local = root_str(&fx.local);
    write(&fx.local, "a.txt", "one\n");
    assert!(
        git_commit(local.clone(), "first".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    write(&fx.local, "a.txt", "two\n");
    assert!(
        git_commit(local.clone(), "second".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);

    // branch without upstream: pull refuses clearly, push sets upstream via -u
    assert!(git_create_branch(local.clone(), "local-only".into(), Some(true))
        .await
        .unwrap()
        .ok);
    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(!pull.ok);
    assert!(
        pull.message.as_deref().unwrap_or("").contains("未设置上游分支"),
        "message: {:?}",
        pull.message
    );
    let push = git_push(local.clone()).await.unwrap();
    assert!(push.ok, "{}", push.output);
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.branch.as_deref(), Some("local-only"));
    assert_eq!(st.upstream.as_deref(), Some("origin/local-only"));

    // checkout a revision -> detached HEAD
    let head = git(&fx.local, &["rev-parse", "main~1"]).trim().to_string();
    let co = git_checkout(local.clone(), head.clone(), None).await.unwrap();
    assert!(co.ok, "{}", co.output);
    let st = git_status(local.clone()).await.unwrap();
    assert!(st.detached);
    assert!(st.branch.is_none());
    assert_eq!(st.head.as_deref(), Some(head.as_str()));

    // detached pull / push / take-local / take-remote all give clear messages
    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(!pull.ok);
    assert!(
        pull.message.as_deref().unwrap_or("").contains("分离头指针"),
        "message: {:?}",
        pull.message
    );
    let push = git_push(local.clone()).await.unwrap();
    assert!(!push.ok);
    assert!(
        push.message.as_deref().unwrap_or("").contains("分离头指针"),
        "message: {:?}",
        push.message
    );
    let tl = git_resolve_take_local(local.clone(), None, None).await.unwrap();
    assert!(!tl.ok);
    assert!(
        tl.message.as_deref().unwrap_or("").contains("分离头指针"),
        "message: {:?}",
        tl.message
    );
    let tr = git_resolve_take_remote(local.clone(), None).await.unwrap();
    assert!(!tr.ok);
    assert!(
        tr.message.as_deref().unwrap_or("").contains("无法确定当前分支"),
        "message: {:?}",
        tr.message
    );

    // commit on detached HEAD works, then switching back to branch resumes normal ops
    write(&fx.local, "detached.txt", "x\n");
    let c = git_commit(local.clone(), "detached commit".into(), None, true, None)
        .await
        .unwrap();
    assert!(c.ok, "{}", c.output);
    assert!(
        git_checkout(local.clone(), "main".into(), None)
            .await
            .unwrap()
            .ok
    );
    let st = git_status(local.clone()).await.unwrap();
    assert!(!st.detached);
    assert_eq!(st.branch.as_deref(), Some("main"));
}

#[tokio::test]
async fn interrupted_merge_or_rebase_blocks_pull_and_push() {
    let fx = fixture("interrupted");
    let local = root_str(&fx.local);
    write(&fx.local, "f.txt", "base\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    let other = fx.clone_remote("other");
    write(&other, "f.txt", "remote\n");
    commit_all(&other, "remote");
    git(&other, &["push"]);
    write(&fx.local, "f.txt", "local\n");
    assert!(
        git_commit(local.clone(), "local".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );

    let pull = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(pull.conflict, "{}", pull.output);
    let before_head = git(&fx.local, &["rev-parse", "HEAD"]).trim().to_string();

    // Re-triggering pull/push during a merge interruption is refused clearly and leaves state intact
    for mode in ["merge", "rebase"] {
        let again = git_pull(local.clone(), mode.into()).await.unwrap();
        assert!(!again.ok);
        assert!(again.conflict);
        assert_eq!(again.operation.as_deref(), Some("merge"));
        assert_eq!(again.conflict_files, vec!["f.txt".to_string()]);
        assert!(
            again.message.as_deref().unwrap_or("").contains("合并（merge）中断状态"),
            "message: {:?}",
            again.message
        );
    }
    let push = git_push(local.clone()).await.unwrap();
    assert!(!push.ok);
    assert!(
        push.message.as_deref().unwrap_or("").contains("合并（merge）中断状态"),
        "message: {:?}",
        push.message
    );
    let st = git_status(local.clone()).await.unwrap();
    assert_eq!(st.operation.as_deref(), Some("merge"));
    assert_eq!(st.conflicted, vec!["f.txt".to_string()]);
    assert_eq!(git(&fx.local, &["rev-parse", "HEAD"]).trim(), before_head);

    // Abort the merge and recreate as rebase conflict
    git(&fx.local, &["merge", "--abort"]);
    let pull = git_pull(local.clone(), "rebase".into()).await.unwrap();
    assert!(pull.conflict, "{}", pull.output);
    assert_eq!(pull.operation.as_deref(), Some("rebase"));
    let again = git_pull(local.clone(), "merge".into()).await.unwrap();
    assert!(!again.ok);
    assert!(
        again.message.as_deref().unwrap_or("").contains("变基（rebase）中断状态"),
        "message: {:?}",
        again.message
    );
    let push = git_push(local.clone()).await.unwrap();
    assert!(!push.ok);
    assert!(
        push.message.as_deref().unwrap_or("").contains("变基（rebase）中断状态"),
        "message: {:?}",
        push.message
    );
    assert_eq!(
        git_status(local.clone()).await.unwrap().operation.as_deref(),
        Some("rebase")
    );
}

#[tokio::test]
async fn partial_commit_staged_delete_and_rename_old_side() {
    let fx = fixture("partial-rename-delete");
    let local = root_str(&fx.local);
    write(&fx.local, "keep.txt", "keep\n");
    write(&fx.local, "remove-me.txt", "bye\n");
    write(&fx.local, "old-name.txt", "rename body\n");
    assert!(
        git_commit(local.clone(), "base".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );

    // staged deletion only commit
    git(&fx.local, &["rm", "-q", "remove-me.txt"]);
    let c = git_commit(
        local.clone(),
        "delete file".into(),
        Some(vec!["remove-me.txt".into()]),
        false,
        None,
    )
    .await
    .unwrap();
    assert!(c.ok, "{}", c.output);
    assert!(!fx.local.join("remove-me.txt").exists());
    let detail = git_show_commit(
        local.clone(),
        git(&fx.local, &["rev-parse", "HEAD"]).trim().to_string(),
    )
    .await
    .unwrap();
    let f = detail
        .files
        .iter()
        .find(|f| f.path == "remove-me.txt")
        .expect("deleted file listed");
    assert_eq!(f.status, "D");

    // staged rename: partial commit including old + new keeps the rename; excluding others
    git(&fx.local, &["mv", "old-name.txt", "new-name.txt"]);
    write(&fx.local, "unrelated.txt", "not committed\n");
    let c = git_commit(
        local.clone(),
        "rename file".into(),
        Some(vec!["new-name.txt".into(), "old-name.txt".into()]),
        false,
        None,
    )
    .await
    .unwrap();
    assert!(c.ok, "{}", c.output);
    let committed = git(&fx.local, &["show", "--name-status", "--format=", "HEAD"]);
    assert!(committed.contains("R100") || committed.contains("new-name.txt"));
    assert!(committed.contains("old-name.txt"));
    assert!(!committed.contains("unrelated.txt"), "unselected file leaked: {}", committed);
    assert!(fx.local.join("unrelated.txt").exists());
    let st = git_status(local.clone()).await.unwrap();
    assert!(st.files.iter().any(|f| f.path == "unrelated.txt" && f.untracked));
}

#[tokio::test]
async fn log_refs_tags_remote_branches_and_pagination_bounds() {
    let fx = fixture("refs");
    let local = root_str(&fx.local);
    write(&fx.local, "a.txt", "1\n");
    assert!(
        git_commit(local.clone(), "v1 commit".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    assert!(git_push(local.clone()).await.unwrap().ok);
    git(&fx.local, &["tag", "v1.0.0"]);
    git(&fx.local, &["branch", "feature/x"]);
    git(&fx.local, &["checkout", "-q", "feature/x"]);
    write(&fx.local, "b.txt", "2\n");
    assert!(
        git_commit(local.clone(), "feature commit".into(), None, true, None)
            .await
            .unwrap()
            .ok
    );
    let res = git_push(local.clone()).await.unwrap();
    assert!(res.ok, "{}", res.output);
    git(&fx.local, &["checkout", "-q", "main"]);

    let log = git_log(local.clone(), None, None, None, None, None)
        .await
        .unwrap();
    // HEAD is main, so the log contains only main's commit, carrying tag + remote refs
    assert_eq!(log.len(), 1);
    let refs = &log[0].refs;
    assert!(refs.iter().any(|r| r == "HEAD"), "refs: {:?}", refs);
    assert!(refs.iter().any(|r| r == "main"), "refs: {:?}", refs);
    assert!(refs.iter().any(|r| r == "tag: v1.0.0"), "refs: {:?}", refs);
    assert!(refs.iter().any(|r| r == "origin/main"), "refs: {:?}", refs);

    let remote_log = git_log(
        local.clone(),
        Some("origin/feature/x".into()),
        None,
        None,
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(remote_log[0].subject, "feature commit");

    // pagination: skip past the end yields empty; limit clamps sensibly
    let past = git_log(local.clone(), None, None, None, Some(50), Some(10))
        .await
        .unwrap();
    assert!(past.is_empty());
    let page = git_log(local.clone(), None, None, None, Some(0), Some(1))
        .await
        .unwrap();
    assert_eq!(page.len(), 1);
    let all = git_log(local.clone(), None, None, None, None, None)
        .await
        .unwrap();
    assert_eq!(all.len(), 1);
    let branches = git_branches(local.clone()).await.unwrap();
    assert!(branches.branches.iter().any(|b| b.name == "feature/x" && !b.remote && !b.current));
    assert!(branches.branches.iter().any(|b| b.name == "origin/feature/x" && b.remote));
}

#[tokio::test]
async fn discard_all_restores_index_and_worktree_and_preserves_ignored_files() {
    let fx = fixture("discard-all");
    let dir = &fx.local;
    let root = root_str(dir);
    write(dir, ".gitignore", "*.cache\n");
    write(dir, "old.txt", "original");
    write(dir, "deleted.txt", "deleted");
    write(dir, "edit.txt", "before");
    commit_all(dir, "base");
    git(dir, &["mv", "old.txt", "new.txt"]);
    git(dir, &["rm", "deleted.txt"]);
    write(dir, "deleted.txt", "replacement");
    write(dir, "added.txt", "added");
    git(dir, &["add", "added.txt"]);
    write(dir, "edit.txt", "after");
    write(dir, "sub/中文 文件.txt", "new");
    write(dir, "sub/keep.cache", "ignored");
    let (_, stale) = git_preview_discard_all(root.clone()).await.unwrap();
    write(dir, "edit.txt", "external edit");
    assert!(!git_discard_all(root.clone(), stale).await.unwrap().ok);
    assert_eq!(read(dir, "edit.txt"), "external edit");
    assert!(dir.join("added.txt").exists());
    let (_, token) = git_preview_discard_all(root.clone()).await.unwrap();
    let res = git_discard_all(root, token).await.unwrap();
    assert!(res.ok, "{}", res.output);
    assert_eq!(read(dir, "old.txt"), "original");
    assert_eq!(read(dir, "deleted.txt"), "deleted");
    assert_eq!(read(dir, "edit.txt"), "before");
    assert_eq!(read(dir, "sub/keep.cache"), "ignored");
    assert!(git(dir, &["status", "--porcelain"]).is_empty());
}

#[tokio::test]
async fn discard_all_before_first_commit_and_nested_repo_guard() {
    let fx = fixture("discard-initial");
    let dir = &fx.local;
    let root = root_str(dir);
    write(dir, "first.txt", "added");
    git(dir, &["add", "first.txt"]);
    write(dir, "second.txt", "new");
    let (_, token) = git_preview_discard_all(root.clone()).await.unwrap();
    assert!(git_discard_all(root.clone(), token).await.unwrap().ok);
    assert!(git(dir, &["status", "--porcelain"]).is_empty());
    git(dir, &["init", "nested"]);
    write(dir, "nested/important", "keep");
    assert!(git_preview_discard_all(root).await.is_err());
    assert_eq!(read(dir, "nested/important"), "keep");
}
