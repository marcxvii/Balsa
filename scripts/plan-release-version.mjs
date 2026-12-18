import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const current = pkg.version;
const semver = /^(\d+)\.(\d+)\.(\d+)$/;

function parse(version) {
  const m = semver.exec(version);
  return m ? m.slice(1).map(Number) : null;
}

function compare(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

async function latestStableRelease() {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) return null;
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=100`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "balsa-release",
    },
  });
  if (!res.ok) {
    throw new Error(`查询 GitHub Releases 失败 (${res.status}): ${await res.text()}`);
  }
  let latest = null;
  for (const release of await res.json()) {
    if (release.draft || release.prerelease) continue;
    const m = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name ?? "");
    if (!m) continue;
    if (!latest || compare(parse(m[1]), parse(latest)) > 0) latest = m[1];
  }
  return latest;
}

const currentParts = parse(current);
if (!currentParts) {
  console.error(`package.json 版本不是 x.y.z 形式: ${current}`);
  process.exit(1);
}

const latest = await latestStableRelease();
let version;
let bump;

if (!latest) {
  version = current;
  bump = false;
} else {
  const latestParts = parse(latest);
  if (compare(currentParts, latestParts) > 0) {
    version = current;
    bump = false;
  } else {
    version = `${latestParts[0]}.${latestParts[1]}.${latestParts[2] + 1}`;
    bump = true;
  }
}

console.log(`version=${version}`);
console.log(`bump=${bump}`);
console.log(`latest=${latest ?? ""}`);
