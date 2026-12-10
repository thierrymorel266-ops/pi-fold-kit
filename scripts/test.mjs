import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const testDir = join(root, "test");
const testFiles = readdirSync(testDir)
  .filter((f) => f.endsWith(".test.ts"))
  .sort()
  .map((f) => join(testDir, f));

if (testFiles.length === 0) {
  console.log("No test files found.");
  process.exit(0);
}

const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
const nodeMinor = Number.parseInt(process.versions.node.split(".")[1] ?? "0", 10);
const args = [];
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 18) || (nodeMajor === 23 && nodeMinor < 6)) {
  args.push("--experimental-strip-types");
}
if (!existsSync(join(root, "node_modules", "@earendil-works", "pi-coding-agent"))) {
  args.push("--import", pathToFileURL(join(root, "scripts", "pi-test-loader.mjs")).href);
}
args.push("--test", ...testFiles);

const res = spawnSync(process.execPath, args, {
  cwd: root,
  stdio: "inherit",
});
process.exit(res.status ?? 1);
