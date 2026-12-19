// Real temporary git repository fixtures for the headless verification scripts.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let seq = 0;

export function git(dir, args, { allowFail = false } = {}) {
  const res = spawnSync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd: dir,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      LC_ALL: "C",
      GIT_AUTHOR_NAME: "Balsa Tester",
      GIT_AUTHOR_EMAIL: "tester@example.com",
      GIT_COMMITTER_NAME: "Balsa Tester",
      GIT_COMMITTER_EMAIL: "tester@example.com",
    },
    windowsHide: true,
  });
  if (res.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return (res.stdout ?? "").trim();
}

export function makeTempDir(prefix) {
  seq += 1;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `balsa-verify-${prefix}-${process.pid}-${seq}-`));
  return dir;
}

export function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel.replace(/\//g, path.sep));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
}

export function readFile(root, rel) {
  return fs.readFileSync(path.join(root, rel.replace(/\//g, path.sep)), "utf8");
}

export function fileExists(root, rel) {
  return fs.existsSync(path.join(root, rel.replace(/\//g, path.sep)));
}

// Builds a local repo + bare origin with an initial commit pushed, branch main.
export function makeGitFixture(name, initialFiles = { "README.md": "# demo\n" }) {
  const base = makeTempDir(name);
  const remote = path.join(base, "origin.git");
  const local = path.join(base, "local");
  fs.mkdirSync(remote, { recursive: true });
  fs.mkdirSync(local, { recursive: true });
  git(remote, ["init", "--bare", "-b", "main"]);
  git(local, ["init", "-b", "main"]);
  git(local, ["config", "user.name", "Balsa Tester"]);
  git(local, ["config", "user.email", "tester@example.com"]);
  git(local, ["remote", "add", "origin", remote]);
  writeFiles(local, initialFiles);
  git(local, ["add", "-A"]);
  git(local, ["commit", "-m", "initial commit"]);
  git(local, ["push", "-u", "origin", "main"]);
  return { base, remote, local };
}

// Clone the bare remote into a second working copy, simulating "another developer".
export function cloneRemote(fixture, name = "other") {
  const dir = path.join(fixture.base, name);
  git(fixture.base, ["clone", fixture.remote, dir]);
  git(dir, ["config", "user.name", "Other Dev"]);
  git(dir, ["config", "user.email", "other@example.com"]);
  return dir;
}

export function cleanupFixture(fixture) {
  try {
    fs.rmSync(fixture.base, { recursive: true, force: true });
  } catch {
    // Windows file locks may delay deletion; best effort.
  }
}

export function commitFile(dir, rel, content, message) {
  writeFiles(dir, { [rel]: content });
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", message]);
}

export function push(dir, branch = "main") {
  git(dir, ["push", "origin", branch]);
}

export function fetch(dir) {
  git(dir, ["fetch", "--all", "--prune"]);
}

export function headHash(dir) {
  return git(dir, ["rev-parse", "HEAD"]);
}
