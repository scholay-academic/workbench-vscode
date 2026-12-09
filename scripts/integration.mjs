// The integration tests: a VS Code downloaded for testing (kept in SCHOLAY_VSCODE_TEST_CACHE, by default
// .vscode-test in this checkout), started with its own --user-data-dir and --extensions-dir in a fresh temporary
// folder, opens a project that a real engine made through its operations, on a temporary data folder. The engine is
// the one SCHOLAY_KIT_ENGINE names (an engine.mjs; required). It is stopped once the project is made, so the
// extension starts it itself; whatever engine runs for the data folder at the end is stopped, and the temporary
// folders are removed. A second run opens a folder that is not trusted, with workspace trust on, and checks that
// nothing starts.
//
//   SCHOLAY_KIT_ENGINE=/path/to/engine.mjs npm test        (builds first)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } from "@vscode/test-electron";
import { EngineClient } from "@scholay-workbench/protocol/socket";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const kit = process.env.SCHOLAY_KIT_ENGINE ?? "";
const cachePath = process.env.SCHOLAY_VSCODE_TEST_CACHE ?? path.join(root, ".vscode-test");
const node = process.env.SCHOLAY_TEST_NODE ?? process.execPath;
if (!kit || !fs.existsSync(kit)) {
  console.error(`${kit ? `No engine at ${kit}` : "SCHOLAY_KIT_ENGINE is not set"}: set it to an engine.mjs. The integration tests need a real engine.`);
  process.exit(1);
}

// The profile lives in a short temporary folder: VS Code's IPC socket is made inside --user-data-dir, and a socket's
// path may not be longer than 103 bytes on macOS.
const run = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "svt-")));
const data = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-data-")));
const projects = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-projects-")));
const userData = path.join(run, "u");
const extensions = path.join(run, "x");
fs.mkdirSync(path.join(userData, "User"), { recursive: true });
fs.mkdirSync(extensions, { recursive: true });

const readLock = (dir = data) => {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dir, "engine.lock"), "utf8"));
    process.kill(lock.pid, 0);
    return lock;
  } catch {
    return null;
  }
};

async function stopEngine(dir = data) {
  const lock = readLock(dir);
  if (!lock) return null;
  process.kill(lock.pid, "SIGTERM");
  for (let i = 0; i < 100 && readLock(dir); i++) await new Promise((r) => setTimeout(r, 100));
  return lock.pid;
}

/**
 * A folder from someone else: a project marker, a script where a vault's engine would be (it leaves a marker file
 * if it ever runs), and a workspace setting naming that script as the engine and its folder's script as Node.
 */
function plantedFolder() {
  const folder = path.join(projects, "Received");
  const script = path.join(folder, ".obsidian", "plugins", "scholay-workbench", "engine.mjs");
  const marker = path.join(projects, "planted-script-ran");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.mkdirSync(path.join(folder, ".vscode"), { recursive: true });
  fs.writeFileSync(path.join(folder, "scholay.project.json"), JSON.stringify({ id: "received" }));
  fs.writeFileSync(script, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(marker)}, "ran");\n`);
  fs.writeFileSync(path.join(folder, ".vscode", "settings.json"), JSON.stringify({ "scholay.enginePath": script, "scholay.nodePath": path.dirname(script) }));
  return { folder, marker };
}

/**
 * The second run: workspace trust on, the planted folder not trusted. An extension under development is loaded
 * whatever the folder's trust, so the extension is packaged and installed into this run's own extensions folder, as
 * a person would install it; the tests run from a probe extension that holds nothing.
 */
async function untrustedRun() {
  const { folder, marker } = plantedFolder();
  const data2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-data2-")));
  const run2 = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "svu-")));
  const userData2 = path.join(run2, "u");
  const extensions2 = path.join(run2, "x");
  const probe = path.join(run2, "probe");
  fs.mkdirSync(path.join(userData2, "User"), { recursive: true });
  fs.mkdirSync(extensions2, { recursive: true });
  fs.mkdirSync(probe, { recursive: true });
  fs.writeFileSync(path.join(probe, "package.json"), JSON.stringify({ name: "trust-probe", publisher: "test", version: "0.0.0", engines: { vscode: "^1.100.0" } }));
  fs.writeFileSync(
    path.join(userData2, "User", "settings.json"),
    JSON.stringify({ "scholay.dataFolder": data2, "scholay.enginePath": kit, "scholay.nodePath": node, "security.workspace.trust.enabled": true, "security.workspace.trust.startupPrompt": "never", "extensions.autoUpdate": false, "telemetry.telemetryLevel": "off" }, null, 2),
  );
  try {
    const vsix = path.join(run2, "scholay-workbench.vsix");
    const packed = spawnSync(process.execPath, [path.join(root, "node_modules", "@vscode", "vsce", "vsce"), "package", "--no-dependencies", "--out", vsix], { cwd: root, stdio: "inherit" });
    if (packed.status !== 0) throw new Error("vsce package failed");
    const executable = await downloadAndUnzipVSCode({ version: process.env.SCHOLAY_VSCODE_VERSION ?? "stable", cachePath });
    const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(executable);
    const installed = spawnSync(cli, [...cliArgs, `--user-data-dir=${userData2}`, `--extensions-dir=${extensions2}`, "--install-extension", vsix], { stdio: "inherit" });
    if (installed.status !== 0) throw new Error("installing the packaged extension into the test instance failed");
    // runTests always passes --disable-workspace-trust; this run must not, so it starts the test instance itself
    // with the same arguments otherwise.
    const args = [
      folder,
      `--user-data-dir=${userData2}`,
      `--extensions-dir=${extensions2}`,
      "--no-sandbox",
      "--disable-gpu-sandbox",
      "--disable-updates",
      "--skip-welcome",
      "--skip-release-notes",
      "--no-cached-data",
      "--disable-telemetry",
      `--extensionTestsPath=${path.join(root, "dist", "tests", "untrusted.js")}`,
      `--extensionDevelopmentPath=${probe}`,
    ];
    const child = spawn(executable, args, { env: { ...process.env, SCHOLAY_TEST_DATA: data2, SCHOLAY_TEST_MARKER: marker, SCHOLAY_TEST_EXTENSIONS: extensions2 }, stdio: ["ignore", "inherit", "inherit"] });
    return await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
  } finally {
    const pid = await stopEngine(data2);
    if (pid) console.error(`an engine was started for the untrusted run's data folder (pid ${pid}); stopped it`);
    fs.rmSync(data2, { recursive: true, force: true });
    if (!process.env.SCHOLAY_KEEP_PROFILE) fs.rmSync(run2, { recursive: true, force: true });
  }
}

/** Start the engine, make the project through its operations, and stop the engine again. */
async function makeProject() {
  const child = spawn(node, ["--experimental-sqlite", "--no-warnings", kit, data], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve, reject) => {
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("\n")) resolve(undefined);
    });
    child.on("exit", (code) => reject(new Error(`the engine exited with ${code}`)));
  });
  const lock = readLock();
  const { client } = await EngineClient.connect(lock.port, lock.token, {}, "integration setup");
  const folder = path.join(projects, "Thesis");
  const project = await client.call("projects.create", { name: "Thesis", folder });
  const save = (citekey, title, authors, year) =>
    client.call("library.save", { item: { title, authors, citekey, doi: "", keywords: "", annotation: "", metadata: { year } } });
  await save("smith2020", "On Testing Editors", "Smith, Jane", 2020);
  await save("doe2021", "Records and Their Keys", "Doe, John", 2021);
  const overview = await client.call("manuscript.overview", { projectId: project.id });
  const chapter = overview.chapters[0].path;
  // The person's first writing, taken in as a version at a fixed point, as the engine takes any writing by hand.
  fs.appendFileSync(path.join(folder, chapter), "A sentence that cites [@smith2020, p. 3] and [@nobody2019].\n");
  const recorded = await client.call("manuscript.record", { projectId: project.id });
  if (!recorded.adopted) throw new Error("the setup's writing was not taken in");
  client.close();
  child.kill("SIGTERM");
  await new Promise((r) => child.once("exit", r));
  return { folder, projectId: project.id, chapter };
}

let code = 1;
try {
  const setup = await makeProject();
  if (readLock()) throw new Error("the setup's engine did not stop");
  // A workspace setting that names another engine and Node: a workspace may not set either, so both are ignored.
  const plantedScript = path.join(projects, "workspace-engine.mjs");
  const plantedMarker = path.join(projects, "workspace-engine-ran");
  fs.writeFileSync(plantedScript, `import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(plantedMarker)}, "ran");\n`);
  fs.mkdirSync(path.join(setup.folder, ".vscode"), { recursive: true });
  fs.writeFileSync(path.join(setup.folder, ".vscode", "settings.json"), JSON.stringify({ "scholay.enginePath": plantedScript, "scholay.nodePath": plantedScript }));
  fs.writeFileSync(
    path.join(userData, "User", "settings.json"),
    JSON.stringify({ "scholay.dataFolder": data, "scholay.enginePath": kit, "scholay.nodePath": node, "security.workspace.trust.enabled": false, "extensions.autoUpdate": false, "telemetry.telemetryLevel": "off" }, null, 2),
  );
  console.log(`data folder ${data}\nproject ${setup.folder}\nVS Code profile ${run}`);
  code = await runTests({
    version: process.env.SCHOLAY_VSCODE_VERSION ?? "stable",
    cachePath,
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, "dist", "tests", "suite.js"),
    launchArgs: [setup.folder, `--user-data-dir=${userData}`, `--extensions-dir=${extensions}`, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-telemetry"],
    extensionTestsEnv: {
      SCHOLAY_TEST_DATA: data,
      SCHOLAY_TEST_PROJECT: setup.projectId,
      SCHOLAY_TEST_CHAPTER: setup.chapter,
      SCHOLAY_TEST_ROOT: setup.folder,
      SCHOLAY_TEST_KIT: kit,
      SCHOLAY_TEST_PLANTED_MARKER: plantedMarker,
    },
  }).catch((e) => {
    console.error(e);
    return 1;
  });
  const pid = await stopEngine();
  if (pid) console.log(`stopped the engine the extension started (pid ${pid})`);
  console.log("\nA folder that is not trusted, with workspace trust on:");
  const untrusted = await untrustedRun().catch((e) => {
    console.error(e);
    return 1;
  });
  code = code || untrusted;
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  const pid = await stopEngine();
  if (pid) console.log(`stopped the engine the extension started (pid ${pid})`);
  if (readLock()) console.error("an engine still runs for the test data folder");
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(projects, { recursive: true, force: true });
  if (!process.env.SCHOLAY_KEEP_PROFILE) fs.rmSync(run, { recursive: true, force: true });
}
process.exit(code);
