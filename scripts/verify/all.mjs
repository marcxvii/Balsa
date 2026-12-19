// Runs all headless verification suites sequentially.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const suites = ["git-flow.mjs", "conflict.mjs", "features.mjs", "editor.mjs", "edge.mjs"];
const results = [];
for (const suite of suites) {
  console.log(`\n===== ${suite} =====`);
  const res = spawnSync(process.execPath, [path.join(dir, suite)], { stdio: "inherit" });
  results.push({ suite, code: res.status ?? 1 });
}
console.log("\n===== Summary =====");
for (const r of results) console.log(`${r.code === 0 ? "PASS" : "FAIL"}  ${r.suite}`);
process.exit(results.every((r) => r.code === 0) ? 0 : 1);
