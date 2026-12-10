// The integration tests: a VS Code downloaded for testing (kept in SCHOLAY_VSCODE_TEST_CACHE, by default
// .vscode-test in this checkout), started with its own --user-data-dir and --extensions-dir in a fresh temporary
// folder, opens a project that a real engine made through its operations, on a temporary data folder. The engine is
// the one SCHOLAY_KIT_ENGINE names (an engine.mjs; required). It is stopped once the project is made, so the
// extension starts it itself; whatever engine runs for the data folder at the end is stopped, and the temporary
// folders are removed. A second run opens a folder that is not trusted, with workspace trust on, and checks that
// nothing starts.
//
// Every engine started here (the setup's, the one the extension starts, the untrusted run's if one ever did) keeps
// its projects and library folders inside its temporary data folder (SCHOLAY_PROJECTS_ROOT, SCHOLAY_LIBRARY_ROOT),
// never the person's own. The temporary folders are made under SCHOLAY_TEST_TMP (by default the system's temporary
// folder).
//
// The panel's webview is driven from outside VS Code, as a person would use it: the test instance is started with a
// remote debugging port, and Playwright (the package folder SCHOLAY_PLAYWRIGHT names, `.../node_modules/playwright`)
// connects to its window, finds the panel's page in the webview, clicks the library's "Import files…", and answers
// VS Code's own file dialog (the simple dialog, drawn in the window) with a file. Without SCHOLAY_PLAYWRIGHT that
// test is skipped and says so.
//
//   SCHOLAY_KIT_ENGINE=/path/to/engine.mjs SCHOLAY_PLAYWRIGHT=/path/to/node_modules/playwright npm test   (builds first)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";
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
const tmp = process.env.SCHOLAY_TEST_TMP ? path.resolve(process.env.SCHOLAY_TEST_TMP) : os.tmpdir();
fs.mkdirSync(tmp, { recursive: true });
const run = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "svt-")));
const data = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "scholay-vscode-data-")));
const projects = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "scholay-vscode-projects-")));
// Inherited by VS Code, its extension host, and so by the engine the extension starts.
process.env.SCHOLAY_PROJECTS_ROOT = path.join(data, "Projects");
process.env.SCHOLAY_LIBRARY_ROOT = path.join(data, "Library");
const playwright = process.env.SCHOLAY_PLAYWRIGHT ?? "";
const signals = path.join(run, "signals");
fs.mkdirSync(signals, { recursive: true });
const userData = path.join(run, "u");
const extensions = path.join(run, "x");
fs.mkdirSync(path.join(userData, "User"), { recursive: true });
fs.mkdirSync(extensions, { recursive: true });

// Windows keeps a file a process had open for a moment after the process ends.
const retry = { maxRetries: 10, retryDelay: 300 };
/** Remove a temporary folder; one still held by a process that is ending is named, not a failure of the tests. */
const remove = (p) => {
  try {
    fs.rmSync(p, { recursive: true, force: true, ...retry });
  } catch (e) {
    console.error(`could not remove ${p}: ${e?.message ?? e}`);
  }
};

const readLock = (dir = data) => {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dir, "engine.lock"), "utf8"));
    process.kill(lock.pid, 0);
    return lock;
  } catch {
    return null;
  }
};

/**
 * Stop the engine that runs for a data folder through its own door (engine.stop), so it closes its store and takes
 * its lock away on every system: on Windows a signal ends a process without running its handlers, and the lock it
 * leaves names a process number Windows soon gives to another process. A lock whose door refuses the connection is
 * such a leftover: no process is ended for it, and it is removed with the test's data folder.
 */
async function stopEngine(dir = data) {
  const lock = readLock(dir);
  if (!lock) return null;
  let client;
  try {
    ({ client } = await EngineClient.connect(lock.port, lock.token, {}, "integration teardown"));
  } catch (e) {
    if (e?.code === "ECONNREFUSED") return null;
    throw e;
  }
  try {
    await client.call("engine.stop", {});
  } catch (e) {
    console.error(`engine.stop was refused (${e?.message ?? e}); ending the engine by signal`);
    process.kill(lock.pid, "SIGTERM");
  } finally {
    client.close();
  }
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
  const data2 = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "scholay-vscode-data2-")));
  const run2 = fs.realpathSync.native(fs.mkdtempSync(path.join(tmp, "svu-")));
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
    // On Windows the command line is a .cmd, which Node starts only through the shell; its arguments are quoted there.
    const win = process.platform === "win32";
    const quote = (a) => (win ? `"${a}"` : a);
    const installed = spawnSync(win ? quote(cli) : cli, [...cliArgs, `--user-data-dir=${userData2}`, `--extensions-dir=${extensions2}`, "--install-extension", vsix].map(quote), { stdio: "inherit", shell: win });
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
    const child = spawn(executable, args, { env: { ...process.env, SCHOLAY_PROJECTS_ROOT: path.join(data2, "Projects"), SCHOLAY_LIBRARY_ROOT: path.join(data2, "Library"), SCHOLAY_TEST_DATA: data2, SCHOLAY_TEST_MARKER: marker, SCHOLAY_TEST_EXTENSIONS: extensions2 }, stdio: ["ignore", "inherit", "inherit"] });
    return await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)));
  } finally {
    const pid = await stopEngine(data2);
    if (pid) console.error(`an engine was started for the untrusted run's data folder (pid ${pid}); stopped it`);
    remove(data2);
    if (!process.env.SCHOLAY_KEEP_PROFILE) remove(run2);
  }
}

/** A one-page PDF to import from the panel. */
function writePdf(file, text) {
  const content = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = Buffer.byteLength(pdf);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pdf);
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on("error", reject);
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Drives the panel's webview from outside, once the suite says the panel is connected (signals/panel-ready.json):
 * Playwright connects to the test instance's window over its remote debugging port, finds the frame that holds the
 * panel, follows one of the panel's own links, clicks "Import files…" in the library, and answers VS Code's file dialog
 * (drawn in the window: files.simpleDialog.enable) with the file the suite named. What happened goes to
 * signals/panel-done.json, which the suite waits for; the suite checks the result against the engine.
 */
async function drivePanel(debugPort, stop) {
  const readyFile = path.join(signals, "panel-ready.json");
  while (!fs.existsSync(readyFile)) {
    if (stop.done) return;
    await sleep(200);
  }
  const ready = JSON.parse(fs.readFileSync(readyFile, "utf8"));
  const done = (o) => fs.writeFileSync(path.join(signals, "panel-done.json"), JSON.stringify(o));
  let browser;
  try {
    const { chromium } = await import(pathToFileURL(path.join(playwright, "index.mjs")).href);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    const pages = browser.contexts().flatMap((c) => c.pages());
    const page = pages.find((p) => /workbench/.test(p.url())) ?? pages[0];
    if (!page) throw new Error(`no window over the debugging port (${pages.map((p) => p.url()).join(", ")})`);
    let frame = null;
    for (let i = 0; i < 100 && !frame; i++) {
      for (const f of page.frames()) {
        if (!f.parentFrame()?.url().startsWith("vscode-webview://")) continue;
        if (await f.evaluate(() => !!document.querySelector(".scholay-app-side") && !!document.querySelector(".scholay-app-page")).catch(() => false)) frame = f;
      }
      if (!frame) await sleep(200);
    }
    if (!frame) {
      const seen = [];
      for (const f of page.frames()) {
        if (!f.url().startsWith("vscode-webview://") || f.parentFrame()?.url().startsWith("vscode-webview://")) continue;
        seen.push(`outer: ${await f.evaluate(() => [...document.querySelectorAll("iframe")].map((i) => `${i.id} ${i.style.visibility}`).join("; ")).catch((e) => String(e))}`);
        for (const c of f.childFrames())
          seen.push(`${c.url().slice(0, 120)}: ${await c.evaluate(() => document.body?.innerText.slice(0, 600)).catch((e) => String(e))}`);
      }
      throw new Error(`no frame shows the panel: ${seen.join("\n")}`);
    }
    const steps = [];
    const where = () => frame.evaluate(() => location.hash);
    steps.push(`page at ${await where()}`);
    // One of the panel's own links, as a person follows it.
    await frame.locator('a.scholay-nav-entry[href^="#/citations"]').first().click();
    for (let i = 0; i < 50 && !(await where()).startsWith("#/citations"); i++) await sleep(100);
    const afterLink = await where();
    steps.push(`after the Citations link: ${afterLink}`);
    await frame.locator('a.scholay-nav-entry[href^="#/library"]').first().click();
    for (let i = 0; i < 50 && !(await where()).startsWith("#/library"); i++) await sleep(100);
    steps.push(`after the Library link: ${await where()}`);
    await page.screenshot({ path: path.join(ready.out, "panel-library.png") });
    await frame.locator('[aria-label="Import files…"]').first().click();
    const input = page.locator(".quick-input-widget input.input").first();
    await input.waitFor({ state: "visible", timeout: 20_000 });
    steps.push(`VS Code's file dialog showed: ${await input.inputValue()}`);
    await input.fill(ready.file);
    await sleep(300);
    await page.screenshot({ path: path.join(ready.out, "panel-dialog.png") });
    await input.press("Enter");
    steps.push("the file was chosen in the dialog");
    // The library lists a file's record under the file's name without its extension.
    const stem = path.basename(ready.file, path.extname(ready.file));
    const shown = async () => frame.evaluate((name) => document.body.innerText.includes(name), stem).catch(() => false);
    for (let i = 0; i < 100 && !(await shown()); i++) await sleep(200);
    await page.screenshot({ path: path.join(ready.out, "panel-imported.png") });
    // The record's "Open the file": the engine asks the panel's connection to open it (host request `open`).
    await frame.locator('[aria-label="Open the file"]').first().click();
    steps.push("clicked Open the file");
    await sleep(1500);
    done({ ok: true, steps, afterLink, shown: await shown() });
  } catch (e) {
    done({ ok: false, error: String(e?.stack ?? e) });
  } finally {
    // Disconnect only: the window belongs to the test run.
    await browser?.close().catch(() => {});
  }
}

/** Start the engine, make the project through its operations, and stop the engine again. */
async function makeProject() {
  const child = spawn(node, ["--experimental-sqlite", "--no-warnings", kit, data], { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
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
  // Stopped through its door, as a client stops it: a signal on Windows would leave its lock behind.
  const exited = new Promise((r) => child.once("exit", r));
  await client.call("engine.stop", {});
  client.close();
  await exited;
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
    JSON.stringify({ "scholay.dataFolder": data, "scholay.enginePath": kit, "scholay.nodePath": node, "security.workspace.trust.enabled": false, "extensions.autoUpdate": false, "telemetry.telemetryLevel": "off", "files.simpleDialog.enable": true, "window.dialogStyle": "custom" }, null, 2),
  );
  console.log(`data folder ${data}\nproject ${setup.folder}\nVS Code profile ${run}`);
  const importFile = path.join(projects, "to-import", "vscode-panel.pdf");
  writePdf(importFile, "Imported from the panel in VS Code");
  const out = process.env.SCHOLAY_TEST_OUT ? path.resolve(process.env.SCHOLAY_TEST_OUT) : path.join(run, "out");
  fs.mkdirSync(out, { recursive: true });
  const debugPort = playwright ? await freePort() : 0;
  const stop = { done: false };
  const driving = playwright ? drivePanel(debugPort, stop) : Promise.resolve();
  if (!playwright) console.log("SCHOLAY_PLAYWRIGHT is not set: the panel's webview is opened and connected, but not driven; that test is skipped");
  code = await runTests({
    version: process.env.SCHOLAY_VSCODE_VERSION ?? "stable",
    cachePath,
    extensionDevelopmentPath: root,
    extensionTestsPath: path.join(root, "dist", "tests", "suite.js"),
    launchArgs: [setup.folder, `--user-data-dir=${userData}`, `--extensions-dir=${extensions}`, "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes", "--disable-telemetry", ...(debugPort ? [`--remote-debugging-port=${debugPort}`] : [])],
    extensionTestsEnv: {
      SCHOLAY_TEST_DATA: data,
      SCHOLAY_TEST_PROJECT: setup.projectId,
      SCHOLAY_TEST_CHAPTER: setup.chapter,
      SCHOLAY_TEST_ROOT: setup.folder,
      SCHOLAY_TEST_KIT: kit,
      SCHOLAY_TEST_PLANTED_MARKER: plantedMarker,
      SCHOLAY_TEST_SIGNALS: signals,
      SCHOLAY_TEST_IMPORT: importFile,
      SCHOLAY_TEST_OUT: out,
      SCHOLAY_TEST_DRIVEN: playwright ? "1" : "",
    },
  }).catch((e) => {
    console.error(e);
    return 1;
  });
  stop.done = true;
  await driving;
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
  remove(data);
  remove(projects);
  if (!process.env.SCHOLAY_KEEP_PROFILE) remove(run);
}
process.exit(code);
