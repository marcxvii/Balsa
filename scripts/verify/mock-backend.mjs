// Node-side mock of the Tauri backend, backed by the real filesystem and the real git CLI.
// Mirrors the Rust command contracts in src-tauri/src so the real React frontend can be
// driven headlessly against real temporary repositories.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".umi",
  ".next",
  "coverage",
  ".turbo",
  ".cache",
  "target",
  "out",
]);
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export function normalizeRel(rel) {
  let s = String(rel ?? "").replace(/\\/g, "/");
  for (;;) {
    if (s.startsWith("./")) s = s.slice(2);
    else if (s.startsWith("/")) s = s.slice(1);
    else break;
  }
  return s;
}

function relToAbs(root, rel) {
  const n = normalizeRel(rel);
  return n ? path.join(root, n.replace(/\//g, path.sep)) : root;
}

function mtimeMs(stat) {
  return Math.floor(stat.mtimeMs);
}

function decodeOutput(buf) {
  return buf.toString("utf8").replace(/\r\n/g, "\n");
}

function runGit(root, args, { allowFail = true } = {}) {
  const res = spawnSync(
    "git",
    ["-c", "core.quotepath=false", "-c", "i18n.logOutputEncoding=UTF-8", "-c", "core.pager=cat", ...args],
    {
      cwd: root,
      encoding: "buffer",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", LC_ALL: "C" },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  if (res.error) throw new Error(`无法执行 git 命令: ${res.error.message}`);
  const out = {
    success: res.status === 0,
    stdout: decodeOutput(res.stdout ?? Buffer.alloc(0)),
    stderr: decodeOutput(res.stderr ?? Buffer.alloc(0)),
    stdoutBytes: res.stdout ?? Buffer.alloc(0),
  };
  if (!allowFail && !out.success) throw new Error(out.stderr.trim() || "git failed");
  return out;
}

function combined(out) {
  const parts = [];
  const so = out.stdout.trimEnd();
  const se = out.stderr.trimEnd();
  if (so) parts.push(so);
  if (se) parts.push(se);
  return parts.join("\n");
}

function opResult(partial = {}) {
  return {
    ok: false,
    output: "",
    conflict: false,
    non_fast_forward: false,
    lease_rejected: false,
    message: null,
    conflict_files: [],
    operation: null,
    commit_hash: null,
    stage: null,
    ...partial,
  };
}

// ---------- fs helpers ----------

function sniffUtf16Or32(bytes) {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00)
    return "UTF-32 LE";
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff)
    return "UTF-32 BE";
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return "UTF-16 LE";
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return "UTF-16 BE";
  const sample = bytes.subarray(0, Math.min(4096, bytes.length));
  if (sample.length >= 4) {
    const pairs = Math.floor(sample.length / 2);
    let even = 0;
    let odd = 0;
    for (let i = 0; i < pairs; i++) {
      if (sample[i * 2] === 0) even++;
      if (sample[i * 2 + 1] === 0) odd++;
    }
    const threshold = Math.floor((pairs * 3) / 10);
    if (odd > threshold && even * 4 < odd) return "UTF-16 LE";
    if (even > threshold && odd * 4 < even) return "UTF-16 BE";
  }
  return null;
}

function isBinary(bytes) {
  const n = Math.min(8192, bytes.length);
  for (let i = 0; i < n; i++) if (bytes[i] === 0) return true;
  return false;
}

function normalizeEol(s) {
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function applyEol(s, eol) {
  const n = normalizeEol(s);
  return eol === "crlf" ? n.replace(/\n/g, "\r\n") : n;
}

function readFileImpl(root, rel) {
  const n = normalizeRel(rel);
  const abs = relToAbs(root, n);
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) throw new Error(`${n} 是目录，不是文件`);
  if (stat.size > 10 * 1024 * 1024)
    throw new Error(`${n} 大小为 ${(stat.size / 1024 / 1024).toFixed(1)} MB，超过 10 MB 的文本预览上限`);
  const bytes = fs.readFileSync(abs);
  const enc = sniffUtf16Or32(bytes);
  if (enc) {
    throw new Error(
      `${n} 不是 UTF-8 编码（检测到 ${enc}），为避免写坏原文件，已禁止编辑和保存。请在 WebStorm 中打开处理。`,
    );
  }
  const bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const body = bom ? bytes.subarray(3) : bytes;
  let content;
  try {
    content = new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    if (isBinary(body)) throw new Error(`${n} 是二进制文件，无法作为文本预览`);
    throw new Error(
      `${n} 不是 UTF-8 编码（可能是 GBK / ANSI 等），为避免写坏原文件，已禁止编辑和保存。请在 WebStorm 中打开处理。`,
    );
  }
  const eol = content.includes("\r\n") ? "crlf" : "lf";
  return { path: n, content: normalizeEol(content), mtime: mtimeMs(stat), eol, size: stat.size, bom };
}

function writeFileImpl(root, rel, content, eol, bom, expectedMtime) {
  const n = normalizeRel(rel);
  const abs = relToAbs(root, n);
  if (expectedMtime != null) {
    let current = null;
    try {
      current = mtimeMs(fs.statSync(abs));
    } catch {
      current = null;
    }
    if (current !== expectedMtime) {
      throw new Error(`文件冲突：${n} 已在磁盘上被外部修改，请选择载入磁盘版本或强制覆盖保存`);
    }
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const text = applyEol(content, eol);
  const body = Buffer.from(text, "utf8");
  fs.writeFileSync(abs, bom ? Buffer.concat([UTF8_BOM, body]) : body);
  return { path: n, mtime: mtimeMs(fs.statSync(abs)) };
}

function validateRel(rel) {
  const n = normalizeRel(rel);
  if (!n) throw new Error("路径不能为空");
  if (n === ".git" || n.startsWith(".git/")) throw new Error("不允许操作 .git 目录");
  for (const seg of n.split("/")) {
    if (!seg || seg === "." || seg === ".." || seg.includes(":")) throw new Error(`非法路径: ${n}`);
  }
  return n;
}

function listDirImpl(root, rel) {
  const n = normalizeRel(rel);
  const dir = relToAbs(root, n);
  const entries = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (d.name === ".git") continue;
    entries.push({
      name: d.name,
      path: n ? `${n}/${d.name}` : d.name,
      is_dir: d.isDirectory(),
    });
  }
  entries.sort((a, b) => {
    if (a.is_dir !== b.is_dir) return a.is_dir ? -1 : 1;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
  return entries;
}

function collectFiles(root) {
  const out = [];
  const stack = [""];
  while (stack.length && out.length < 50000) {
    const relDir = stack.pop();
    const absDir = relDir ? path.join(root, relDir.replace(/\//g, path.sep)) : root;
    let items;
    try {
      items = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of items) {
      const childRel = relDir ? `${relDir}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) continue;
        stack.push(childRel);
      } else if (d.isFile()) {
        out.push(childRel);
      }
    }
  }
  out.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return out;
}

function findScriptLines(text) {
  const out = [];
  let i = 0;
  let line = 1;
  let depth = 0;
  let inScripts = false;
  const skipWs = (k) => {
    while (k < text.length && /\s/.test(text[k])) k++;
    return k;
  };
  while (i < text.length) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      const startLine = line;
      let j = i + 1;
      while (j < text.length) {
        if (text[j] === "\\") {
          j += 2;
          continue;
        }
        if (text[j] === '"') {
          j++;
          break;
        }
        j++;
      }
      const raw = text.slice(start, j);
      let decoded = raw.slice(1, -1);
      try {
        decoded = JSON.parse(raw);
      } catch {
        // keep raw
      }
      line += (raw.match(/\n/g) || []).length;
      const next = skipWs(j);
      const isKey = text[next] === ":";
      if (!inScripts && depth === 1 && isKey && decoded === "scripts") {
        const after = skipWs(next + 1);
        if (text[after] === "{") {
          line += (text.slice(j, after).match(/\n/g) || []).length;
          inScripts = true;
          i = after;
          continue;
        }
      } else if (inScripts && depth === 2 && isKey) {
        out.push([decoded, startLine]);
      }
      i = j;
      continue;
    }
    if (c === "{" || c === "[") depth++;
    else if (c === "}" || c === "]") {
      depth = Math.max(0, depth - 1);
      if (inScripts && depth < 2) inScripts = false;
    }
    if (c === "\n") line++;
    i++;
  }
  return out;
}

function parsePmField(raw) {
  const name = String(raw).split("@")[0].trim().toLowerCase();
  return ["npm", "pnpm", "yarn", "bun"].includes(name) ? name : null;
}

function readPmField(pkgJson) {
  try {
    const v = JSON.parse(fs.readFileSync(pkgJson, "utf8"));
    return v.packageManager ? parsePmField(v.packageManager) : null;
  } catch {
    return null;
  }
}

function lockfilePm(dir) {
  const order = [
    ["pnpm-lock.yaml", "pnpm"],
    ["yarn.lock", "yarn"],
    ["bun.lock", "bun"],
    ["bun.lockb", "bun"],
    ["package-lock.json", "npm"],
  ];
  for (const [file, pm] of order) {
    try {
      if (fs.statSync(path.join(dir, file)).isFile()) return pm;
    } catch {
      // continue
    }
  }
  return null;
}

function detectPmForDir(dir, root, ownPm) {
  if (ownPm) {
    const pm = parsePmField(ownPm);
    if (pm) return [pm, "packageManager"];
  }
  const chain = [];
  let cur = path.resolve(dir);
  const rootResolved = path.resolve(root);
  while (true) {
    chain.push(cur);
    if (cur === rootResolved) break;
    const parent = path.dirname(cur);
    if (parent === cur || !cur.startsWith(rootResolved)) break;
    cur = parent;
  }
  for (const d of chain.slice(1)) {
    const pm = readPmField(path.join(d, "package.json"));
    if (pm) return [pm, "packageManager"];
  }
  for (const d of chain) {
    const pm = lockfilePm(d);
    if (pm) return [pm, "lockfile"];
  }
  return ["npm", "default"];
}

function scanPackagesImpl(root) {
  const out = [];
  const scan = (relDir, depth) => {
    const absDir = relDir ? path.join(root, relDir.replace(/\//g, path.sep)) : root;
    const pkgPath = path.join(absDir, "package.json");
    if (fs.existsSync(pkgPath) && fs.statSync(pkgPath).isFile()) {
      try {
        const text = fs.readFileSync(pkgPath, "utf8");
        const value = JSON.parse(text);
        const lineMap = new Map(findScriptLines(text));
        const scripts = [];
        if (value.scripts && typeof value.scripts === "object") {
          for (const [name, cmd] of Object.entries(value.scripts)) {
            if (typeof cmd === "string") {
              scripts.push({ name, command: cmd, line: lineMap.get(name) ?? 1 });
            }
          }
        }
        const [pm, source] = detectPmForDir(absDir, root, value.packageManager);
        out.push({
          dir: relDir,
          rel_dir: relDir,
          name: value.name || (relDir ? relDir : "(root)"),
          version: value.version || "",
          scripts,
          package_manager: pm,
          pm_source: source,
          is_root: relDir === "",
        });
      } catch {
        // skip invalid package.json
      }
    }
    if (depth >= 10) return;
    let items;
    try {
      items = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    const subdirs = items
      .filter((d) => d.isDirectory() && !IGNORED_DIRS.has(d.name))
      .map((d) => d.name)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    for (const name of subdirs) scan(relDir ? `${relDir}/${name}` : name, depth + 1);
  };
  scan("", 0);
  return out;
}

function searchTextImpl(root, query, regex, caseSensitive, include, exclude) {
  const matches = [];
  let truncated = false;
  const files = collectFiles(root);
  const inc = include ? globToRegExp(include) : null;
  const exc = exclude ? globToRegExp(exclude) : null;
  const re = regex ? new RegExp(query, caseSensitive ? "" : "i") : null;
  const needle = caseSensitive ? query : query.toLowerCase();
  for (const rel of files) {
    if (inc && !inc.test(rel)) continue;
    if (exc && exc.test(rel)) continue;
    let text;
    try {
      const bytes = fs.readFileSync(relToAbs(root, rel));
      if (isBinary(bytes)) continue;
      text = bytes.toString("utf8");
    } catch {
      continue;
    }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (re) {
        const m = re.exec(line);
        if (m) {
          matches.push({ path: rel, line: i + 1, column: m.index + 1, text: line.trim().slice(0, 300) });
        }
      } else {
        const hay = caseSensitive ? line : line.toLowerCase();
        const idx = hay.indexOf(needle);
        if (idx !== -1) matches.push({ path: rel, line: i + 1, column: idx + 1, text: line.trim().slice(0, 300) });
      }
      if (matches.length >= 2000) {
        truncated = true;
        break;
      }
    }
    if (truncated) break;
  }
  return { matches, truncated, engine: "mock", cancelled: false };
}

function globToRegExp(glob) {
  const parts = String(glob)
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const exprs = parts.map((p) => {
    let s = p.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    s = s.replace(/\*\*/g, "§§").replace(/\*/g, "[^/]*").replace(/§§/g, ".*").replace(/\?/g, "[^/]");
    if (!s.startsWith(".*") && !s.startsWith("^")) s = `(^|/)${s}`;
    if (!s.endsWith(".*")) s = `${s}($|/)`;
    return s;
  });
  return new RegExp(exprs.join("|"));
}

function replaceInTextImpl(root, query, replacement, regex, caseSensitive, include, exclude) {
  const files = collectFiles(root);
  const inc = include ? globToRegExp(include) : null;
  const exc = exclude ? globToRegExp(exclude) : null;
  const flags = caseSensitive ? "g" : "gi";
  let re;
  if (regex) re = new RegExp(query, flags);
  else re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
  let replacements = 0;
  const filesChanged = [];
  for (const rel of files) {
    if (inc && !inc.test(rel)) continue;
    if (exc && exc.test(rel)) continue;
    const abs = relToAbs(root, rel);
    let text;
    try {
      const bytes = fs.readFileSync(abs);
      if (isBinary(bytes)) continue;
      text = bytes.toString("utf8");
    } catch {
      continue;
    }
    let count = 0;
    const next = text.replace(re, (...args) => {
      count++;
      const groups = args.slice(0, -2);
      return replacement.replace(/\$(\d+)/g, (_, n) => groups[Number(n)] ?? "");
    });
    if (count > 0) {
      fs.writeFileSync(abs, next, "utf8");
      replacements += count;
      filesChanged.push(rel);
    }
  }
  return { replacements, files_changed: filesChanged };
}

// ---------- git helpers ----------

function shortHash(h) {
  return h.slice(0, 7);
}

function parseRefs(raw) {
  const refs = [];
  for (const item of raw.split(", ")) {
    const it = item.trim();
    if (!it || it === "HEAD") continue;
    if (it.startsWith("HEAD -> ")) {
      if (!refs.includes("HEAD")) refs.push("HEAD");
      refs.push(it.slice(8).trim());
    } else {
      refs.push(it);
    }
  }
  return refs;
}

function splitFields(rest, count) {
  const fields = [];
  let s = rest;
  for (let i = 0; i < count; i++) {
    const idx = s.indexOf(" ");
    if (idx === -1) return null;
    fields.push(s.slice(0, idx));
    s = s.slice(idx + 1);
  }
  return [fields, s];
}

function makeFile(p, origPath, xy, unmerged) {
  if (unmerged) {
    return {
      path: p,
      orig_path: origPath,
      index: "U",
      worktree: "U",
      staged: false,
      unstaged: true,
      untracked: false,
      conflicted: true,
      status: "C",
    };
  }
  const x = xy[0] ?? ".";
  const y = xy[1] ?? ".";
  return {
    path: p,
    orig_path: origPath,
    index: x,
    worktree: y,
    staged: x !== ".",
    unstaged: y !== ".",
    untracked: false,
    conflicted: false,
    status: y !== "." ? y : x,
  };
}

function parseStatusPorcelain(stdout) {
  const st = { is_repo: true, branch: null, upstream: null, head: null, upstream_sha: null, ahead: 0, behind: 0, detached: false, operation: null, has_remote: false, remote_name: null, files: [], conflicted: [] };
  const records = stdout.split("\0");
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (!rec) continue;
    if (rec.startsWith("# ")) {
      const header = rec.slice(2);
      if (header.startsWith("branch.oid ")) {
        const v = header.slice("branch.oid ".length);
        if (v !== "(initial)" && v) st.head = v;
      } else if (header.startsWith("branch.head ")) {
        const v = header.slice("branch.head ".length);
        if (v === "(detached)") {
          st.detached = true;
          st.branch = null;
        } else st.branch = v;
      } else if (header.startsWith("branch.upstream ")) {
        const v = header.slice("branch.upstream ".length);
        if (v) st.upstream = v;
      } else if (header.startsWith("branch.ab ")) {
        for (const part of header.slice("branch.ab ".length).split(/\s+/)) {
          if (part.startsWith("+")) st.ahead = parseInt(part.slice(1), 10) || 0;
          else if (part.startsWith("-")) st.behind = parseInt(part.slice(1), 10) || 0;
        }
      }
      continue;
    }
    if (rec.startsWith("1 ")) {
      const sp = splitFields(rec.slice(2), 7);
      if (sp) st.files.push(makeFile(sp[1], null, sp[0][0], false));
    } else if (rec.startsWith("2 ")) {
      const orig = records[++i] ?? "";
      const sp = splitFields(rec.slice(2), 8);
      if (sp) st.files.push(makeFile(sp[1], orig, sp[0][0], false));
    } else if (rec.startsWith("u ")) {
      const sp = splitFields(rec.slice(2), 9);
      if (sp) st.files.push(makeFile(sp[1], null, sp[0][0], true));
    } else if (rec.startsWith("? ")) {
      st.files.push({ path: rec.slice(2), orig_path: null, index: ".", worktree: "?", staged: false, unstaged: false, untracked: true, conflicted: false, status: "?" });
    }
  }
  return st;
}

function detectOperation(root) {
  const checks = [
    ["MERGE_HEAD", "merge"],
    ["rebase-merge", "rebase"],
    ["rebase-apply", "rebase"],
    ["CHERRY_PICK_HEAD", "cherry-pick"],
    ["REVERT_HEAD", "revert"],
  ];
  const args = ["rev-parse"];
  for (const [name] of checks) args.push("--git-path", name);
  const out = runGit(root, args);
  if (!out.success) return null;
  const lines = out.stdout.split("\n").map((l) => l.trim());
  for (let i = 0; i < checks.length; i++) {
    const raw = lines[i];
    if (!raw) continue;
    const abs = path.isAbsolute(raw) ? raw : path.join(root, raw);
    if (fs.existsSync(abs)) return checks[i][1];
  }
  return null;
}

function conflictSnapshot(root) {
  const operation = detectOperation(root);
  const set = new Set();
  const d = runGit(root, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  if (d.success) {
    for (const p of d.stdout.split("\0")) if (p) set.add(normalizeRel(p));
  }
  const u = runGit(root, ["ls-files", "-u", "-z"]);
  if (u.success) {
    for (const rec of u.stdout.split("\0")) {
      const idx = rec.indexOf("\t");
      if (idx !== -1) {
        const p = rec.slice(idx + 1);
        if (p) set.add(normalizeRel(p));
      }
    }
  }
  return [operation, [...set].sort()];
}

function revParseOpt(root, rev) {
  const out = runGit(root, ["rev-parse", "--verify", "--quiet", rev]);
  if (!out.success) return null;
  const s = out.stdout.trim();
  return s || null;
}

function statusDetails(root) {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`项目目录不存在: ${root}`);
  const out = runGit(root, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z"]);
  if (!out.success) {
    if (out.stderr.toLowerCase().includes("not a git repository")) {
      return { is_repo: false, branch: null, upstream: null, head: null, upstream_sha: null, ahead: 0, behind: 0, detached: false, operation: null, has_remote: false, remote_name: null, files: [], conflicted: [] };
    }
    throw new Error(`git status 失败: ${out.stderr.trim()}`);
  }
  const st = parseStatusPorcelain(out.stdout);
  const [operation, extra] = conflictSnapshot(root);
  st.operation = operation;
  const conflicted = new Set(extra);
  for (const f of st.files) if (f.conflicted) conflicted.add(f.path);
  st.conflicted = [...conflicted].sort();
  if (st.upstream) st.upstream_sha = revParseOpt(root, "@{u}");
  const rem = runGit(root, ["remote"]);
  if (rem.success) {
    const remotes = rem.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    st.has_remote = remotes.length > 0;
    if (st.upstream) {
      const remote = st.upstream.split("/")[0];
      if (remotes.includes(remote)) st.remote_name = remote;
    }
    if (!st.remote_name) st.remote_name = remotes.find((r) => r === "origin") ?? remotes[0] ?? null;
  }
  return st;
}

function snapshotOf(st) {
  return { head: st.head, upstream: st.upstream, operation: st.operation, conflicted: st.conflicted };
}

function checkSnapshot(root, expected) {
  if (!expected) return null;
  const cur = statusDetails(root);
  const mismatch =
    (expected.head ?? null) !== (cur.head ?? null) ||
    (expected.upstream ?? null) !== (cur.upstream ?? null) ||
    (expected.operation ?? null) !== (cur.operation ?? null) ||
    JSON.stringify(expected.conflicted ?? []) !== JSON.stringify(cur.conflicted ?? []);
  return mismatch
    ? "仓库状态在确认后已发生变化（可能被外部工具修改），已拒绝执行破坏性操作。请重新确认。"
    : null;
}

function literalPathspec(p) {
  return `:(literal)${normalizeRel(p)}`;
}

function commitArgs(amend, all, message, selected) {
  const args = ["commit"];
  if (amend) args.push("--amend");
  args.push("-m", message);
  if (!all) {
    if (amend) args.push("--only");
    args.push("--");
    args.push(...selected.map(literalPathspec));
  }
  return args;
}

function commitImpl(root, message, paths, stageAll, amend) {
  message = String(message ?? "").trim();
  if (!message) return opResult({ ok: false, message: "请输入 Commit Message" });
  const selected = (paths ?? []).map(normalizeRel).filter(Boolean);
  const all = stageAll || selected.length === 0;
  amend = !!amend;
  let log = "";
  if (all) {
    const addArgs = ["add", "-A"];
    const addOut = runGit(root, addArgs);
    log += `$ git ${addArgs.join(" ")}\n${combined(addOut)}\n`;
    if (!addOut.success) return opResult({ ok: false, output: log, message: "暂存文件失败，请查看原始输出", stage: "add" });
  } else {
    const addArgs = ["add", "-A", "--"];
    for (const rel of selected) {
      const inWorktree = fs.existsSync(relToAbs(root, rel));
      let needsAdd = inWorktree;
      if (!needsAdd) {
        const listed = runGit(root, ["ls-files", "--", literalPathspec(rel)]);
        needsAdd = listed.success && listed.stdout.trim().length > 0;
      }
      if (needsAdd) addArgs.push(literalPathspec(rel));
    }
    if (addArgs.length > 3) {
      const addOut = runGit(root, addArgs);
      log += `$ git ${addArgs.join(" ")}\n${combined(addOut)}\n`;
      if (!addOut.success) return opResult({ ok: false, output: log, message: "暂存文件失败，请查看原始输出", stage: "add" });
    }
  }
  const args = commitArgs(amend, all, message, selected);
  const commitOut = runGit(root, args);
  log += `$ git ${args.join(" ")}\n${combined(commitOut)}\n`;
  if (!commitOut.success) return opResult({ ok: false, output: log, message: "提交失败，请查看原始输出", stage: "commit" });
  const h = runGit(root, ["rev-parse", "--short", "HEAD"]);
  const hash = h.success ? h.stdout.trim() : null;
  return opResult({
    ok: true,
    output: log,
    message: `${amend ? "已修正上次提交" : "提交成功"}${hash ? `（${hash}）` : ""}`,
    commit_hash: hash,
    stage: "commit",
  });
}

function looksLikeNonFastForward(lower) {
  return lower.includes("[rejected]") || lower.includes("non-fast-forward") || lower.includes("fetch first") || lower.includes("failed to push some refs");
}

function pushImpl(root) {
  const op0 = detectOperation(root);
  if (op0) {
    const label = { merge: "合并（merge）", rebase: "变基（rebase）", "cherry-pick": "cherry-pick", revert: "revert" }[op0] ?? "冲突";
    return opResult({ ok: false, message: `仓库正处于${label}中断状态，请先解决冲突后再 Push` });
  }
  const branchOut = runGit(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const branch = branchOut.stdout.trim();
  if (!branchOut.success || !branch || branch === "HEAD") {
    return opResult({ ok: false, message: "当前处于分离头指针状态或尚无提交，无法 Push", output: combined(branchOut) });
  }
  const upOut = runGit(root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  let args;
  if (upOut.success && upOut.stdout.trim()) args = ["push"];
  else {
    const remOut = runGit(root, ["remote"]);
    const remotes = remOut.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!remotes.includes("origin")) {
      return opResult({ ok: false, message: "当前分支未设置上游分支，且仓库没有名为 origin 的远程", output: combined(remOut) });
    }
    args = ["push", "-u", "origin", branch];
  }
  const out = runGit(root, args);
  const lower = combined(out).toLowerCase();
  const nonFf = !out.success && looksLikeNonFastForward(lower);
  return opResult({
    ok: out.success,
    output: combined(out),
    conflict: nonFf,
    non_fast_forward: nonFf,
    message: out.success ? "推送成功" : nonFf ? "远端存在本地没有的新提交，推送被拒绝。" : "推送失败，请查看原始输出",
  });
}

function isSafeRefInput(target) {
  const t = String(target ?? "").trim();
  return !!t && !t.startsWith("-") && !/[\s\x00-\x1f]/.test(t);
}

function validateHash(hash) {
  const h = String(hash ?? "").trim();
  if (!h || !/^[0-9a-fA-F]+$/.test(h)) throw new Error(`无效的提交哈希: ${hash}`);
  return h;
}

function abortOperation(root, logRef) {
  const op = detectOperation(root);
  if (!op) return true;
  const map = { merge: ["merge", "--abort"], rebase: ["rebase", "--abort"], "cherry-pick": ["cherry-pick", "--abort"], revert: ["revert", "--abort"] };
  const args = map[op];
  if (!args) return true;
  const out = runGit(root, args);
  logRef.log += `$ git ${args.join(" ")}\n${combined(out)}\n`;
  return out.success;
}

function diffFromBytes(p, oldPath, oldLabel, newLabel, oldBytes, newBytes) {
  const ob = oldBytes ?? Buffer.alloc(0);
  const nb = newBytes ?? Buffer.alloc(0);
  const binary = isBinary(ob) || isBinary(nb);
  return {
    path: p,
    old_path: oldPath,
    original: binary ? "" : ob.toString("utf8").replace(/\r\n/g, "\n"),
    modified: binary ? "" : nb.toString("utf8").replace(/\r\n/g, "\n"),
    binary,
    old_label: oldLabel,
    new_label: newLabel,
  };
}

function showBlob(root, rev, rel) {
  const out = runGit(root, ["show", `${rev}:${normalizeRel(rel)}`]);
  return out.success ? out.stdoutBytes : null;
}

export class MockBackend {
  constructor({ root, page }) {
    this.root = root;
    this.page = page;
    this.listeners = new Map();
    this.pty = new Map();
    this.channelSeq = new Map();
    this.overrides = new Map();
    this.calls = [];
    this.clipboard = "";
    this.clipboardFiles = null;
    this.webstorm = { opened: false, method: null, message: "未找到 WebStorm，请手动打开项目" };
    this.dialogResult = null;
    this.tscHandler = null;
    this.extraFiles = null;
  }

  setTscHandler(fn) {
    this.tscHandler = fn;
  }

  on(cmd, fn) {
    this.overrides.set(cmd, fn);
  }

  async emitEvent(event, payload) {
    const ids = this.listeners.get(event) ?? [];
    for (const id of ids) {
      await this.page.evaluate(
        ([cid, data]) => window.__balsaRunCallback(cid, data),
        [id, { event, id, payload }],
      );
    }
  }

  async sendChannel(channelId, message) {
    const index = this.channelSeq.get(channelId) ?? 0;
    this.channelSeq.set(channelId, index + 1);
    await this.page.evaluate(
      ([cid, idx, msg]) => window.__balsaRunCallback(cid, { index: idx, message: msg }),
      [channelId, index, message],
    );
  }

  async sendPtyFrame(session, tag, payload) {
    const frame = [tag, ...payload];
    await this.sendChannel(session.channelId, frame);
  }

  async sendPtyData(session, text) {
    const bytes = [...Buffer.from(text, "utf8")];
    await this.sendPtyFrame(session, 0, bytes);
  }

  async handle(cmd, rawArgs) {
    const args = rawArgs ?? {};
    this.calls.push({ cmd, args: JSON.parse(JSON.stringify(args)) });
    if (this.overrides.has(cmd)) return this.overrides.get(cmd)(args);
    try {
      return { __ok: true, value: await this.dispatch(cmd, args) };
    } catch (e) {
      return { __err: String(e?.message ?? e) };
    }
  }

  async dispatch(cmd, args) {
    const root = this.root;
    switch (cmd) {
      case "list_dir":
        return listDirImpl(args.root, args.rel);
      case "read_file":
        return readFileImpl(args.root, args.rel);
      case "write_file":
        return writeFileImpl(args.root, args.rel, args.content, args.eol, !!args.bom, args.expectedMtime ?? null);
      case "create_file": {
        const rel = validateRel(args.rel);
        const abs = relToAbs(args.root, rel);
        if (fs.existsSync(abs)) throw new Error(`${rel} 已存在`);
        if (!fs.existsSync(path.dirname(abs))) throw new Error(`上级目录不存在: ${rel}`);
        fs.writeFileSync(abs, "", { flag: "wx" });
        return rel;
      }
      case "create_dir": {
        const rel = validateRel(args.rel);
        const abs = relToAbs(args.root, rel);
        if (fs.existsSync(abs)) throw new Error(`${rel} 已存在`);
        if (!fs.existsSync(path.dirname(abs))) throw new Error(`上级目录不存在: ${rel}`);
        fs.mkdirSync(abs);
        return rel;
      }
      case "rename_path": {
        const from = validateRel(args.rel);
        const to = validateRel(args.newRel);
        if (from === to) return to;
        if (to.startsWith(`${from}/`)) throw new Error("不能把目录移动到它自身内部");
        const absFrom = relToAbs(args.root, from);
        const absTo = relToAbs(args.root, to);
        if (!fs.existsSync(absFrom)) throw new Error(`无法访问 ${from}`);
        const caseOnly = absFrom.toLowerCase() === absTo.toLowerCase();
        if (!caseOnly && fs.existsSync(absTo)) throw new Error(`目标 ${to} 已存在`);
        if (!fs.existsSync(path.dirname(absTo))) throw new Error(`上级目录不存在: ${to}`);
        fs.renameSync(absFrom, absTo);
        return to;
      }
      case "delete_path": {
        const rel = validateRel(args.rel);
        const abs = relToAbs(args.root, rel);
        const stat = fs.lstatSync(abs);
        if (stat.isDirectory() && !stat.isSymbolicLink()) fs.rmSync(abs, { recursive: true, force: true });
        else fs.unlinkSync(abs);
        return null;
      }
      case "copy_path": {
        const src = validateRel(args.srcRel);
        const dest = validateRel(args.destRel);
        if (src === dest) throw new Error("不能复制到自身");
        if (dest.startsWith(`${src}/`)) throw new Error("不能把目录复制到它自身内部");
        const absFrom = relToAbs(args.root, src);
        const absTo = relToAbs(args.root, dest);
        if (!fs.existsSync(absFrom)) throw new Error(`无法访问 ${src}`);
        if (fs.existsSync(absTo)) throw new Error(`目标 ${dest} 已存在`);
        if (!fs.existsSync(path.dirname(absTo))) throw new Error(`上级目录不存在: ${dest}`);
        fs.cpSync(absFrom, absTo, { recursive: true, errorOnExist: true, force: false });
        return dest;
      }
      case "list_files":
        return collectFiles(args.root);
      case "search_text":
        return searchTextImpl(args.root, args.query, !!args.regex, !!args.caseSensitive, args.include ?? null, args.exclude ?? null);
      case "replace_in_text":
        return replaceInTextImpl(args.root, args.query, args.replacement, !!args.regex, !!args.caseSensitive, args.include ?? null, args.exclude ?? null);
      case "scan_packages":
        return scanPackagesImpl(args.root);
      case "watch_project":
      case "unwatch_project":
        return null;
      case "git_status":
        return statusDetails(args.root);
      case "git_fetch": {
        const rem = runGit(args.root, ["remote"]);
        if (!rem.stdout.trim()) return opResult({ ok: false, message: "当前仓库没有配置远程（remote），无法 Fetch", output: combined(rem) });
        const out = runGit(args.root, ["fetch", "--all", "--prune"]);
        return opResult({ ok: out.success, message: out.success ? "Fetch 完成" : "Fetch 失败，请查看原始输出", output: combined(out) });
      }
      case "git_pull": {
        const op0 = detectOperation(args.root);
        if (op0) {
          const [, files] = conflictSnapshot(args.root);
          const label = { merge: "合并（merge）", rebase: "变基（rebase）", "cherry-pick": "cherry-pick", revert: "revert" }[op0] ?? "冲突";
          return opResult({ ok: false, conflict: true, conflict_files: files, operation: op0, message: `仓库正处于${label}中断状态，请先处理当前冲突，再执行 Pull` });
        }
        if (!runGit(args.root, ["rev-parse", "--verify", "--quiet", "HEAD"]).success) {
          return opResult({ ok: false, message: "当前分支尚无提交，无法 Pull（请先提交）" });
        }
        const curBr = runGit(args.root, ["rev-parse", "--abbrev-ref", "HEAD"]);
        if (curBr.success && curBr.stdout.trim() === "HEAD") {
          return opResult({ ok: false, output: combined(curBr), message: "当前处于分离头指针状态，无法 Pull，请先切换回分支" });
        }
        const up0 = runGit(args.root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
        if (!up0.success || !up0.stdout.trim()) {
          return opResult({ ok: false, output: combined(up0), message: "当前分支未设置上游分支，无法 Pull；请先 Push 设置上游分支" });
        }
        const gitArgs = args.mode === "rebase" ? ["pull", "--rebase"] : ["pull", "--no-rebase", "--no-edit"];
        const out = runGit(args.root, gitArgs);
        const [operation, files] = conflictSnapshot(args.root);
        const conflict = !out.success && (!!operation || files.length > 0);
        return opResult({
          ok: out.success,
          output: combined(out),
          conflict,
          conflict_files: files,
          operation,
          message: out.success ? "更新完成" : conflict ? "更新产生冲突，请选择处理方式" : "更新失败，请查看原始输出",
        });
      }
      case "git_commit":
        return commitImpl(args.root, args.message, args.paths, !!args.stageAll, !!args.amend);
      case "git_push":
        return pushImpl(args.root);
      case "git_commit_and_push": {
        const commit = commitImpl(args.root, args.message, args.paths, !!args.stageAll, !!args.amend);
        if (!commit.ok) return commit;
        const push = pushImpl(args.root);
        let output = commit.output;
        if (!output.endsWith("\n")) output += "\n";
        output += push.output;
        push.output = output;
        if (push.ok) push.message = `提交并推送成功${commit.commit_hash ? `（${commit.commit_hash}）` : ""}`;
        push.commit_hash = commit.commit_hash;
        return push;
      }
      case "git_discard": {
        const stale = checkSnapshot(args.root, args.expected);
        if (stale) return opResult({ ok: false, message: stale });
        let log = "";
        let allOk = true;
        for (const item of args.items ?? []) {
          const rel = normalizeRel(item.path);
          if (!rel) continue;
          if (item.untracked) {
            const abs = relToAbs(args.root, rel);
            try {
              const stat = fs.lstatSync(abs);
              if (stat.isDirectory()) fs.rmSync(abs, { recursive: true, force: true });
              else fs.unlinkSync(abs);
              log += `已删除未跟踪文件 ${rel}\n`;
            } catch (e) {
              if (e.code === "ENOENT") log += `文件已不存在 ${rel}\n`;
              else {
                allOk = false;
                log += `删除 ${rel} 失败: ${e.message}\n`;
              }
            }
            continue;
          }
          const targets = [];
          if (item.origPath) {
            const o = normalizeRel(item.origPath);
            if (o && o !== rel) targets.push(o);
          }
          targets.push(rel);
          for (const p of targets) {
            const inHead = runGit(args.root, ["cat-file", "-e", `HEAD:${p}`]).success;
            const gitArgs = inHead ? ["checkout", "HEAD", "--", p] : ["rm", "-f", "--ignore-unmatch", "--", p];
            const out = runGit(args.root, gitArgs);
            log += `$ git ${gitArgs.join(" ")}\n${combined(out)}\n`;
            if (!out.success) allOk = false;
          }
        }
        return opResult({
          ok: allOk,
          output: log.trimEnd(),
          message: allOk ? "已撤销选中的工作区修改" : "部分文件撤销失败，请查看原始输出",
        });
      }
      case "git_checkout": {
        const target = String(args.target ?? "").trim();
        if (!isSafeRefInput(target)) throw new Error(`无效的分支或修订名称: ${target}`);
        let gitArgs;
        if (args.remote) {
          const local = target.includes("/") ? target.slice(target.indexOf("/") + 1) : target;
          if (!isSafeRefInput(local)) throw new Error(`无效的远程分支名称: ${target}`);
          const exists = runGit(args.root, ["show-ref", "--verify", "--quiet", `refs/heads/${local}`]).success;
          gitArgs = exists ? ["checkout", local] : ["checkout", "-b", local, "--track", target];
        } else gitArgs = ["checkout", target];
        const out = runGit(args.root, gitArgs);
        let message = out.success ? `已切换到 ${target}` : "切换失败，请查看原始输出";
        if (out.success && !args.remote) {
          const head = runGit(args.root, ["rev-parse", "--abbrev-ref", "HEAD"]);
          if (head.success && head.stdout.trim() === "HEAD") message = `已签出修订 ${target}（分离头指针）`;
        }
        return opResult({ ok: out.success, output: combined(out), message });
      }
      case "git_create_branch": {
        const name = String(args.name ?? "").trim();
        if (!name || name.startsWith("-")) throw new Error("请输入有效的分支名称");
        const check = runGit(args.root, ["check-ref-format", "--branch", name]);
        if (!check.success) return opResult({ ok: false, output: combined(check), message: `无效的分支名称: ${name}` });
        const gitArgs = args.checkout === false ? ["branch", name] : ["checkout", "-b", name];
        const out = runGit(args.root, gitArgs);
        return opResult({ ok: out.success, output: combined(out), message: out.success ? `已创建分支 ${name}` : "创建分支失败，请查看原始输出" });
      }
      case "git_delete_branch": {
        const name = String(args.name ?? "").trim();
        if (!isSafeRefInput(name)) throw new Error(`无效的分支名称: ${name}`);
        const cur = runGit(args.root, ["symbolic-ref", "--short", "HEAD"]);
        if (cur.success && cur.stdout.trim() === name) return opResult({ ok: false, message: "不能删除当前所在的分支" });
        const gitArgs = args.force ? ["branch", "-D", name] : ["branch", "-d", name];
        const out = runGit(args.root, gitArgs);
        return opResult({ ok: out.success, output: combined(out), message: out.success ? `已删除分支 ${name}` : "删除分支失败，请查看原始输出" });
      }
      case "git_resolve_take_remote": {
        const stale = checkSnapshot(args.root, args.expected);
        if (stale) return opResult({ ok: false, message: stale });
        const logRef = { log: "" };
        if (!abortOperation(args.root, logRef)) return opResult({ ok: false, output: logRef.log, message: "中止当前合并/变基状态失败，未执行任何重置" });
        const upOut = runGit(args.root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
        const upstream = upOut.success && upOut.stdout.trim() ? upOut.stdout.trim() : null;
        const branchOut = runGit(args.root, ["rev-parse", "--abbrev-ref", "HEAD"]);
        const branch = branchOut.stdout.trim();
        if (!branchOut.success || !branch || branch === "HEAD") return opResult({ ok: false, output: logRef.log + combined(branchOut), message: "无法确定当前分支，未执行操作" });
        let fetchArgs;
        let target;
        let hadUpstream;
        if (upstream) {
          const remote = upstream.split("/")[0] || "origin";
          fetchArgs = ["fetch", remote, "--prune"];
          target = upstream;
          hadUpstream = true;
        } else {
          const remOut = runGit(args.root, ["remote"]);
          const remotes = remOut.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
          if (!remotes.length) return opResult({ ok: false, output: logRef.log, message: "当前仓库没有配置远程，无法用远端覆盖本地" });
          const remote = remotes.includes("origin") ? "origin" : remotes[0];
          target = `${remote}/${branch}`;
          fetchArgs = ["fetch", remote, "--prune"];
          hadUpstream = false;
        }
        const fetchOut = runGit(args.root, fetchArgs);
        logRef.log += `$ git ${fetchArgs.join(" ")}\n${combined(fetchOut)}\n`;
        if (!fetchOut.success) return opResult({ ok: false, output: logRef.log, message: "Fetch 失败，未执行重置，本地仓库保持原样" });
        if (!hadUpstream) {
          const verify = runGit(args.root, ["rev-parse", "--verify", `refs/remotes/${target}`]);
          if (!verify.success) {
            return opResult({ ok: false, output: logRef.log + combined(verify), message: `当前分支 ${branch} 没有配置上游分支，且远端不存在 ${target}，无法用远端覆盖本地` });
          }
        }
        const resetArgs = ["reset", "--hard", target];
        const resetOut = runGit(args.root, resetArgs);
        logRef.log += `$ git ${resetArgs.join(" ")}\n${combined(resetOut)}\n`;
        if (!resetOut.success) return opResult({ ok: false, output: logRef.log, message: "重置本地分支失败，请查看原始输出" });
        if (!hadUpstream) {
          const setArgs = ["branch", `--set-upstream-to=${target}`, branch];
          const setOut = runGit(args.root, setArgs);
          logRef.log += `$ git ${setArgs.join(" ")}\n${combined(setOut)}\n`;
        }
        return opResult({ ok: true, output: logRef.log, message: `已中止进行中的操作（如有），并将 ${branch} 重置为 ${target} 的版本` });
      }
      case "git_resolve_take_local": {
        const stale = checkSnapshot(args.root, args.expected);
        if (stale) return opResult({ ok: false, message: stale });
        const logRef = { log: "" };
        if (!abortOperation(args.root, logRef)) return opResult({ ok: false, output: logRef.log, message: "中止当前合并/变基状态失败，未执行强制推送" });
        const branchOut = runGit(args.root, ["rev-parse", "--abbrev-ref", "HEAD"]);
        const branch = branchOut.stdout.trim();
        if (!branchOut.success || !branch || branch === "HEAD") {
          return opResult({ ok: false, output: logRef.log + combined(branchOut), message: "当前处于分离头指针状态或尚无提交，无法用本地覆盖远端" });
        }
        const upOut = runGit(args.root, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
        const hasUpstream = upOut.success && !!upOut.stdout.trim();
        let remoteRef;
        let expectedSha;
        if (hasUpstream) {
          const mergeCfg = runGit(args.root, ["config", "--get", `branch.${branch}.merge`]);
          const cfgRef = mergeCfg.stdout.trim();
          remoteRef = mergeCfg.success && cfgRef.startsWith("refs/") ? cfgRef : `refs/heads/${branch}`;
          if (args.expectedRemoteSha && args.expectedRemoteSha.trim()) expectedSha = args.expectedRemoteSha.trim();
          else expectedSha = revParseOpt(args.root, "@{u}") ?? "";
          if (!expectedSha) return opResult({ ok: false, output: logRef.log, message: "无法确定远端跟踪分支的提交，请先 Fetch 后再重试" });
        } else {
          const remOut = runGit(args.root, ["remote"]);
          const remotes = remOut.stdout.split("\n").map((l) => l.trim()).filter(Boolean);
          if (!remotes.includes("origin")) return opResult({ ok: false, output: combined(remOut), message: "当前分支未设置上游分支，且仓库没有名为 origin 的远程" });
          const tracking = `refs/remotes/origin/${branch}`;
          expectedSha = args.expectedRemoteSha && args.expectedRemoteSha.trim() ? args.expectedRemoteSha.trim() : revParseOpt(args.root, tracking) ?? "";
          remoteRef = `refs/heads/${branch}`;
        }
        if (expectedSha && !/^[0-9a-fA-F]+$/.test(expectedSha)) throw new Error(`无效的预期远端提交: ${expectedSha}`);
        const lease = `--force-with-lease=${remoteRef}:${expectedSha}`;
        const gitArgs = hasUpstream ? ["push", lease] : ["push", lease, "-u", "origin", branch];
        const out = runGit(args.root, gitArgs);
        const lower = combined(out).toLowerCase();
        const leaseRejected = !out.success && (lower.includes("stale info") || lower.includes("[rejected]") || lower.includes("non-fast-forward") || lower.includes("fetch first"));
        return opResult({
          ok: out.success,
          output: logRef.log + combined(out),
          lease_rejected: leaseRejected,
          message: out.success
            ? `已使用本地分支 ${branch} 的提交强制覆盖远端分支`
            : leaseRejected
              ? "远端分支可能已有新提交，--force-with-lease 被拒绝。请先 Fetch 核对差异，再决定是否重新确认覆盖。"
              : "强制推送失败，请查看原始输出",
        });
      }
      case "git_log": {
        const limit = Math.min(1000, Math.max(1, args.limit ?? 200));
        const skip = args.skip ?? 0;
        const gitArgs = [
          "log",
          "--date=iso-strict",
          "--encoding=UTF-8",
          "--no-color",
          "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%ad%x1f%s%x1f%D%x1e",
          `--max-count=${limit}`,
          `--skip=${skip}`,
        ];
        const search = String(args.search ?? "").trim();
        const author = String(args.author ?? "").trim();
        if (search || author) gitArgs.push("--regexp-ignore-case");
        if (search) gitArgs.push("--fixed-strings", `--grep=${search}`);
        if (author) gitArgs.push(`--author=${author}`);
        const branch = String(args.branch ?? "").trim() || "HEAD";
        gitArgs.push(branch);
        const out = runGit(args.root, gitArgs);
        if (!out.success) {
          const err = out.stderr.toLowerCase();
          if (err.includes("does not have any commits yet") || err.includes("unknown revision") || err.includes("does not exist")) return [];
          throw new Error(`git log 失败: ${out.stderr.trim()}`);
        }
        const commits = [];
        for (const raw of out.stdout.split("\x1e")) {
          const rec = raw.replace(/^[\r\n]+/, "");
          if (!rec.trim()) continue;
          const parts = rec.split("\x1f");
          if (parts.length < 8) continue;
          commits.push({
            hash: parts[0].trim(),
            short_hash: parts[1].trim(),
            parents: parts[2].split(/\s+/).filter(Boolean),
            author: parts[3],
            email: parts[4],
            date: parts[5].trim(),
            subject: parts[6],
            refs: parseRefs(parts[7]),
          });
        }
        return commits;
      }
      case "git_branches": {
        const result = { current: null, branches: [] };
        const locals = runGit(args.root, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%1f%(upstream:short)%1f%(HEAD)", "refs/heads"]);
        if (locals.success) {
          for (const line of locals.stdout.split("\n")) {
            const parts = line.split("\x1f");
            if (parts.length < 3 || !parts[0].trim()) continue;
            const current = parts[2].trim() === "*";
            if (current) result.current = parts[0].trim();
            result.branches.push({ name: parts[0].trim(), current, remote: false, upstream: parts[1].trim() || null });
          }
        }
        if (!result.current) {
          const out = runGit(args.root, ["symbolic-ref", "--short", "HEAD"]);
          if (out.success && out.stdout.trim()) {
            const name = out.stdout.trim();
            result.current = name;
            result.branches.unshift({ name, current: true, remote: false, upstream: null });
          }
        }
        const remotes = runGit(args.root, ["for-each-ref", "--sort=refname", "--format=%(refname:short)", "refs/remotes"]);
        if (remotes.success) {
          for (const line of remotes.stdout.split("\n")) {
            const name = line.trim();
            if (!name || name.endsWith("/HEAD")) continue;
            result.branches.push({ name, current: false, remote: true, upstream: null });
          }
        }
        return result;
      }
      case "git_show_commit": {
        const hash = validateHash(args.hash);
        const format = "--pretty=format:%H%x1f%an%x1f%ae%x1f%ad%x1f%cn%x1f%ce%x1f%cd%x1f%P%x1f%D%x1f%B";
        const out = runGit(args.root, ["show", "-s", "--date=iso-strict", "--encoding=UTF-8", format, hash]);
        if (!out.success) throw new Error(`读取提交详情失败: ${out.stderr.trim()}`);
        const parts = out.stdout.split("\x1f");
        if (parts.length < 10) throw new Error("提交详情格式异常");
        const body = parts.slice(9).join("\x1f").trimEnd();
        const subject = body.split("\n")[0]?.trim() ?? "";
        const parents = parts[7].split(/\s+/).filter(Boolean);
        const info = {
          hash: parts[0].trim(),
          short_hash: shortHash(parts[0].trim()),
          parents,
          author: parts[1],
          email: parts[2],
          date: parts[3].trim(),
          subject,
          refs: parseRefs(parts[8]),
        };
        const diffArgs = parents.length
          ? ["diff-tree", "--no-commit-id", "--name-status", "-r", "-M", "-z", parents[0], hash]
          : ["diff-tree", "--root", "--no-commit-id", "--name-status", "-r", "-M", "-z", hash];
        const diffOut = runGit(args.root, diffArgs);
        if (!diffOut.success) throw new Error(`读取提交改动文件失败: ${diffOut.stderr.trim()}`);
        const tokens = diffOut.stdout.split("\0");
        const files = [];
        let i = 0;
        while (i < tokens.length) {
          const token = tokens[i];
          if (!token) {
            i++;
            continue;
          }
          const status = token[0] ?? "M";
          if (status === "R" || status === "C") {
            if (i + 2 >= tokens.length) break;
            files.push({ status, path: tokens[i + 2], old_path: tokens[i + 1] });
            i += 3;
          } else {
            if (i + 1 >= tokens.length) break;
            files.push({ status: status === "T" ? "M" : status, path: tokens[i + 1], old_path: null });
            i += 2;
          }
        }
        return { info, body, files };
      }
      case "git_commit_diff": {
        const hash = validateHash(args.hash);
        const newPath = normalizeRel(args.path);
        const oldRel = args.oldPath ? normalizeRel(args.oldPath) : newPath;
        const parentsOut = runGit(args.root, ["rev-list", "--parents", "-n", "1", hash]);
        const parent = parentsOut.success ? parentsOut.stdout.split(/\s+/)[1] ?? null : null;
        const oldBytes = parent ? showBlob(args.root, parent, oldRel) : null;
        const newBytes = showBlob(args.root, hash, newPath);
        return diffFromBytes(
          newPath,
          oldRel,
          parent ? `${shortHash(parent)}:${oldRel}` : `（空）:${oldRel}`,
          `${shortHash(hash)}:${newPath}`,
          oldBytes,
          newBytes,
        );
      }
      case "git_working_diff": {
        const newRel = normalizeRel(args.path);
        const oldRel = args.origPath ? normalizeRel(args.origPath) : newRel;
        const hasHead = runGit(args.root, ["rev-parse", "--verify", "HEAD"]).success;
        const oldBytes = hasHead ? showBlob(args.root, "HEAD", oldRel) : null;
        let newBytes = null;
        try {
          newBytes = fs.readFileSync(relToAbs(args.root, newRel));
        } catch {
          newBytes = null;
        }
        return diffFromBytes(
          newRel,
          args.origPath ? normalizeRel(args.origPath) : null,
          hasHead ? `HEAD:${oldRel}` : `（空）:${oldRel}`,
          `工作区:${newRel}`,
          oldBytes,
          newBytes,
        );
      }
      case "pty_list_shells":
        return [{ id: "pwsh", label: "PowerShell", path: "pwsh" }];
      case "pty_create": {
        const channelId = typeof args.onEvent === "string" ? Number(args.onEvent.replace("__CHANNEL__:", "")) : args.onEvent?.id;
        const session = { id: args.id, channelId, buffer: "", alive: true, cwd: args.cwd };
        this.pty.set(args.id, session);
        await this.sendPtyData(session, `PS ${args.cwd}> `);
        return { id: args.id, shell: "pwsh", shell_label: "PowerShell", pid: 4242 };
      }
      case "pty_write": {
        const session = this.pty.get(args.id);
        if (!session || !session.alive) return null;
        session.buffer += args.data;
        while (session.buffer.includes("\r")) {
          const idx = session.buffer.indexOf("\r");
          const line = session.buffer.slice(0, idx).replace(/\n/g, "");
          session.buffer = session.buffer.slice(idx + 1);
          if (line.startsWith("exit")) {
            const code = parseInt(line.slice(4).trim(), 10);
            const exitCode = Number.isFinite(code) ? code : 0;
            session.alive = false;
            await this.sendPtyData(session, `\r\n`);
            const payload = [exitCode & 0xff, (exitCode >> 8) & 0xff, (exitCode >> 16) & 0xff, (exitCode >> 24) & 0xff];
            await this.sendPtyFrame(session, 1, payload);
          } else {
            const echo = line.startsWith("echo ") ? line.slice(5) : `ran: ${line}`;
            await this.sendPtyData(session, `\r\n${echo}\r\nPS ${session.cwd}> `);
          }
        }
        return null;
      }
      case "pty_resize":
      case "pty_ack":
        return null;
      case "pty_kill": {
        const session = this.pty.get(args.id);
        if (session && session.alive) {
          session.alive = false;
          await this.sendPtyFrame(session, 1, [0, 0, 0, 0]);
        }
        return null;
      }
      case "tsc_check": {
        if (this.tscHandler) return this.tscHandler(args);
        return {
          status: "ok",
          tsc_kind: "local",
          tsc_path: path.join(args.root, "node_modules", ".bin", "tsc"),
          diagnostics: [],
          raw_output: "",
          exit_code: 0,
          duration_ms: 42,
          umi: { is_umi: false, framework: null, has_src_umi: false, setup_command: null },
        };
      }
      case "tsc_cancel":
        return null;
      case "open_in_webstorm":
        return this.webstorm;
      case "open_external_url":
        this.clipboard = args.url;
        return null;
      case "open_in_explorer": {
        const rootPath = args.root;
        const target = path.join(rootPath, String(args.rel ?? "").replace(/\//g, path.sep));
        if (!fs.existsSync(rootPath) || !fs.statSync(rootPath).isDirectory()) {
          throw new Error(`项目目录不存在: ${rootPath}`);
        }
        if (!fs.existsSync(target)) throw new Error(`路径不存在: ${target}`);
        this.explorer = { root: rootPath, rel: args.rel, isDir: !!args.isDir };
        return null;
      }
      case "copy_paths_to_clipboard": {
        const paths = (args.rels ?? []).map((rel) => path.join(args.root, String(rel).replace(/\//g, path.sep)));
        for (const p of paths) {
          if (!fs.existsSync(p)) throw new Error(`路径不存在: ${p}`);
        }
        this.clipboardFiles = paths;
        return null;
      }
      case "copy_abs_path": {
        const src = String(args.srcAbs ?? "");
        const dest = validateRel(args.destRel);
        if (!path.isAbsolute(src)) throw new Error(`不是有效的绝对路径: ${src}`);
        if (!fs.existsSync(src)) throw new Error(`无法访问 ${src}`);
        const absTo = relToAbs(args.root, dest);
        if (fs.existsSync(absTo)) throw new Error(`目标 ${dest} 已存在`);
        if (!fs.existsSync(path.dirname(absTo))) throw new Error(`上级目录不存在: ${dest}`);
        const isDir = fs.statSync(src).isDirectory();
        if (isDir && path.resolve(absTo).toLowerCase().startsWith(path.resolve(src).toLowerCase() + path.sep)) {
          throw new Error("不能把目录复制到它自身内部");
        }
        fs.cpSync(src, absTo, { recursive: isDir, errorOnExist: true, force: false });
        return { path: dest, is_dir: isDir };
      }
      case "read_clipboard_files":
        return Array.isArray(this.clipboardFiles) ? [...this.clipboardFiles] : [];
      case "sync_jump_list":
      case "register_window_project":
      case "unregister_window_project":
      case "set_window_title":
        return null;
      case "take_launch_targets":
        return [];
      case "take_window_project":
        return null;
      case "focus_project_window":
        return false;
      case "open_project_window":
        return null;
      case "plugin:event|listen": {
        const list = this.listeners.get(args.event) ?? [];
        list.push(args.handler);
        this.listeners.set(args.event, list);
        return args.handler;
      }
      case "plugin:event|unlisten": {
        const list = this.listeners.get(args.event) ?? [];
        this.listeners.set(args.event, list.filter((id) => id !== args.eventId));
        return null;
      }
      case "plugin:event|emit":
        await this.emitEvent(args.event, args.payload);
        return null;
      case "plugin:dialog|open":
        return this.dialogResult;
      case "plugin:app|version":
        return "0.1.2";
      default:
        throw new Error(`mock backend: unhandled command ${cmd}`);
    }
  }
}

export function pageInitScript() {
  const callbacks = new Map();
  let nextId = 1;
  const internals = {
    transformCallback(cb, once) {
      const id = nextId++;
      callbacks.set(id, { cb, once });
      return id;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    runCallback(id, data) {
      const entry = callbacks.get(id);
      if (!entry) return;
      if (entry.once) callbacks.delete(id);
      entry.cb && entry.cb(data);
    },
    invoke(cmd, args) {
      const plain = JSON.parse(JSON.stringify(args ?? {}));
      return window.__balsaInvoke(cmd, plain).then((res) => {
        if (res && res.__err) throw res.__err;
        return res && res.__ok ? res.value : res;
      });
    },
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main", windowLabel: "main" },
    },
  };
  window.__TAURI_INTERNALS__ = internals;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__balsaRunCallback = (id, data) => internals.runCallback(id, data);
}
