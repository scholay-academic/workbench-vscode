// The integration tests: a VS Code downloaded for testing (kept in SCHOLAY_VSCODE_TEST_CACHE), started with its own
// --user-data-dir and --extensions-dir in a fresh temporary folder, opens a project that a real engine made through
// its operations, on a temporary data folder. The engine is the kit's (SCHOLAY_KIT_ENGINE). It is stopped once
// the project is made, so the extension starts it itself; whatever engine runs for the data folder at the end is
// stopped, and the temporary folders are removed.
//
//   npm test        (builds first)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runTests } from "@vscode/test-electron";
import { EngineClient } from "@scholay-workbench/protocol/socket";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratch = process.env.SCHOLAY_TEST_SCRATCH ?? "/private/tmp/claude-501/s/255479322200/scratchpad/wave3vs";
const kit = process.env.SCHOLAY_KIT_ENGINE ?? "/private/tmp/claude-501/s/255479322200/scratchpad/wave2/engine/engine.mjs";
const cachePath = process.env.SCHOLAY_VSCODE_TEST_CACHE ?? path.join(scratch, "vscode-test");
const node = process.env.SCHOLAY_TEST_NODE ?? process.execPath;
if (!fs.existsSync(kit)) {
  console.error(`No engine at ${kit}: set SCHOLAY_KIT_ENGINE to an engine.mjs. The integration tests need a real engine.`);
  process.exit(1);
}

fs.mkdirSync(scratch, { recursive: true });
const run = fs.realpathSync(fs.mkdtempSync(path.join(scratch, "run-")));
const data = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-data-")));
const projects = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-projects-")));
const userData = path.join(run, "user-data");
const extensions = path.join(run, "extensions");
fs.mkdirSync(path.join(userData, "User"), { recursive: true });
fs.mkdirSync(extensions, { recursive: true });

const readLock = () => {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
    process.kill(lock.pid, 0);
    return lock;
  } catch {
    return null;
  }
};

async function stopEngine() {
  const lock = readLock();
  if (!lock) return null;
  process.kill(lock.pid, "SIGTERM");
  for (let i = 0; i < 100 && readLock(); i++) await new Promise((r) => setTimeout(r, 100));
  return lock.pid;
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
    },
  });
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
