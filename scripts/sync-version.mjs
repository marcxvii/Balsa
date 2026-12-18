import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = {
  packageJson: path.join(root, "package.json"),
  packageLock: path.join(root, "package-lock.json"),
  cargoToml: path.join(root, "src-tauri", "Cargo.toml"),
  cargoLock: path.join(root, "src-tauri", "Cargo.lock"),
  tauriConf: path.join(root, "src-tauri", "tauri.conf.json"),
};

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const requested = args.find((a) => !a.startsWith("--"));
const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const read = (file) => readFileSync(file, "utf8");
const write = (file, content) => writeFileSync(file, content, "utf8");

function updateJsonVersion(file, version, check, maxReplacements) {
  const before = read(file);
  const data = JSON.parse(before);
  if (data.version !== version) check(data.version);
  if (data.packages?.[""] && data.packages[""].version !== version) check(data.packages[""].version);
  if (checkOnly) return before;
  let remaining = maxReplacements;
  const next = before.replace(
    /^(\s*"version"\s*:\s*")[^"]*(")/gm,
    (full, head, tail) => {
      if (remaining <= 0) return full;
      remaining -= 1;
      return `${head}${version}${tail}`;
    },
  );
  if (next === before) throw new Error(`${file}: 版本替换失败`);
  const parsed = JSON.parse(next);
  const lockOk = !parsed.packages?.[""] || parsed.packages[""].version === version;
  if (parsed.version !== version || !lockOk) {
    throw new Error(`${file}: 版本写入校验失败`);
  }
  return next;
}

function updateCargoToml(file, version, check) {
  const before = read(file);
  const re = /(\[package\][\s\S]*?^version\s*=\s*")([^"]*)(")/m;
  const match = before.match(re);
  if (!match) throw new Error(`${file}: 无法解析 version`);
  if (match[2] !== version) check(match[2]);
  if (checkOnly) return before;
  return before.replace(re, `$1${version}$3`);
}

function updateCargoLock(file, version, check) {
  const before = read(file);
  const re = /(name = "balsa"\r?\nversion = ")([^"]*)(")/;
  const match = before.match(re);
  if (!match) throw new Error(`${file}: 无法解析 balsa 包版本`);
  if (match[2] !== version) check(match[2]);
  if (checkOnly) return before;
  return before.replace(re, `$1${version}$3`);
}

const packageJson = JSON.parse(read(files.packageJson));
const version = requested ?? packageJson.version;
if (!semver.test(version)) {
  console.error(`无效的版本号: ${version}`);
  process.exit(1);
}

const mismatches = [];
const updates = [];
const note = (label) => (current) => mismatches.push(`${label}: ${current} (期望 ${version})`);

const tasks = [
  ["package.json", files.packageJson, (v, c) => updateJsonVersion(files.packageJson, v, c, 1)],
  ["package-lock.json", files.packageLock, (v, c) => updateJsonVersion(files.packageLock, v, c, 2)],
  ["src-tauri/tauri.conf.json", files.tauriConf, (v, c) => updateJsonVersion(files.tauriConf, v, c, 1)],
  ["src-tauri/Cargo.toml", files.cargoToml, (v, c) => updateCargoToml(files.cargoToml, v, c)],
  ["src-tauri/Cargo.lock", files.cargoLock, (v, c) => updateCargoLock(files.cargoLock, v, c)],
];

for (const [label, file, run] of tasks) {
  if (!existsSync(file)) continue;
  const before = read(file);
  const after = run(version, note(label));
  if (!checkOnly && after !== before) {
    write(file, after);
    updates.push(label);
  }
}

if (checkOnly) {
  if (mismatches.length > 0) {
    console.error(`版本不一致:\n- ${mismatches.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`版本一致: ${version}`);
} else {
  console.log(
    `版本已统一为 ${version}${updates.length > 0 ? `，已更新: ${updates.join(", ")}` : "，无需修改"}`,
  );
}
