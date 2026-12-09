// Builds the panel (`@scholay-workbench/panel`, github.com/scholay-workbench/workbench-web, docs/embedding.md) from
// a checkout of that repository and copies what the extension uses into `vendor/panel/`: the webview build
// (`dist/webview/`), the function that makes its page (`dist/webview-html.js`), the licences and the embedding
// documents. The browser's page (`dist/app.js`, `dist/index.html`) is left out: the extension never serves it.
// `package.json` depends on the copy as `file:vendor/panel` until the panel is published.
//
//   npm run sync:panel -- <a checkout of workbench-web>
//
// The checkout must be of the public repository. Only its committed state is built (`git archive HEAD`, in a
// temporary folder, with the checkout's node_modules linked in, or `npm ci` there when it has none): nothing is
// written into the checkout, and changes not committed there are not taken.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const given = process.argv[2];
if (!given) {
  console.error("Give the path of a workbench-web checkout.");
  process.exit(1);
}
const from = path.resolve(given);
const git = (...a) => execFileSync("git", ["-C", from, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
let remotes = [];
try {
  remotes = git("remote", "-v").split("\n").map((l) => l.split(/\s+/)[1]).filter(Boolean);
} catch {
  // Not a git checkout: refused below.
}
const publicRepo = /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/github\.com\/)scholay-workbench\/workbench-web(?:\.git)?\/?$/;
if (!remotes.some((r) => publicRepo.test(r))) {
  console.error(`${from} is not a checkout of github.com/scholay-workbench/workbench-web (its remotes: ${[...new Set(remotes)].join(", ") || "none"}).`);
  process.exit(1);
}
const commit = git("rev-parse", "HEAD");
const dirty = git("status", "--porcelain") !== "";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-panel-"));
try {
  const src = path.join(work, "src");
  fs.mkdirSync(src);
  const archive = path.join(work, "head.tar");
  execFileSync("git", ["-C", from, "archive", "--format=tar", "-o", archive, "HEAD"]);
  execFileSync("tar", ["-xf", archive, "-C", src]);
  if (fs.existsSync(path.join(from, "node_modules"))) fs.symlinkSync(path.join(from, "node_modules"), path.join(src, "node_modules"), "dir");
  else if (spawnSync("npm", ["ci", "--ignore-scripts"], { cwd: src, stdio: "inherit" }).status !== 0) throw new Error("npm ci failed in the panel's copy");
  if (spawnSync(process.execPath, [path.join(src, "scripts", "pack.mjs")], { cwd: src, stdio: "inherit" }).status !== 0) throw new Error("the panel's pack:panel failed");
  const tgz = fs.readdirSync(path.join(src, "build")).find((f) => /^scholay-workbench-panel-.*\.tgz$/.test(f));
  if (!tgz) throw new Error("pack:panel made no package");
  const unpacked = path.join(work, "unpacked");
  fs.mkdirSync(unpacked);
  execFileSync("tar", ["-xzf", path.join(src, "build", tgz), "-C", unpacked]);
  const pkgDir = path.join(unpacked, "package");
  const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
  if (pkg.name !== "@scholay-workbench/panel") throw new Error(`the package is ${pkg.name}, not @scholay-workbench/panel`);

  const to = path.join(root, "vendor", "panel");
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(path.join(to, "dist"), { recursive: true });
  const keep = ["dist/webview", "dist/webview-html.js", "dist/webview-html.d.ts", "dist/THIRD_PARTY_LICENSES.txt", "docs", "README.md", "LICENSE", "THIRD_PARTY.md"];
  for (const f of keep) {
    if (!fs.existsSync(path.join(pkgDir, f))) throw new Error(`the package has no ${f}`);
    fs.cpSync(path.join(pkgDir, f), path.join(to, f), { recursive: true });
  }
  pkg.files = keep;
  pkg.exports = { "./webview-html": pkg.exports["./webview-html"], "./package.json": "./package.json" };
  fs.writeFileSync(path.join(to, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  fs.writeFileSync(
    path.join(to, "SOURCE.txt"),
    [
      `@scholay-workbench/panel ${pkg.version}, built by scripts/sync-panel.mjs (the panel's own pack:panel) from`,
      `https://github.com/scholay-workbench/workbench-web at ${commit}.`,
      "Only what the VS Code extension uses is kept: the webview build, webview-html, the licences and docs/.",
      "",
    ].join("\n"),
  );
  console.log(`vendor/panel: ${pkg.name} ${pkg.version} from ${commit.slice(0, 7)}${dirty ? " (the checkout has changes not committed; they were not taken)" : ""}`);
  console.log("Run npm install so node_modules links the new copy.");
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
