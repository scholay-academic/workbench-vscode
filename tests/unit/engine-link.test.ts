/**
 * The link against a real engine: the one SCHOLAY_KIT_ENGINE names (an `engine.mjs`) on a fresh temporary data
 * folder. Without that engine these tests are skipped, and say so; nothing stands in for it.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EngineLink, defaultDataFolder, readLock } from "../../src/engine-link";

const kit = process.env.SCHOLAY_KIT_ENGINE ?? "";
const skip = kit && fs.existsSync(kit) ? false : kit ? `no engine at SCHOLAY_KIT_ENGINE=${kit}` : "SCHOLAY_KIT_ENGINE is not set";
const logFile = () => path.join(data, "..", `${path.basename(data)}-engine.log`);
const data = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-unit-")));
const links: EngineLink[] = [];
// The engine started here takes its projects and library folders inside the temporary data folder, never the
// person's own (whose defaults are in the home folder).
process.env.SCHOLAY_PROJECTS_ROOT = path.join(data, "Projects");
process.env.SCHOLAY_LIBRARY_ROOT = path.join(data, "Library");

after(async () => {
  for (const l of links) l.close();
  fs.rmSync(logFile(), { force: true });
  const lock = readLock(data);
  if (lock) {
    process.kill(lock.pid, "SIGTERM");
    for (let i = 0; i < 50 && readLock(data); i++) await new Promise((r) => setTimeout(r, 100));
  }
  // Windows may hold a file of a stopped engine's for a while longer: the temporary folder is then left, and named.
  try {
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (e: any) {
    console.log(`left the temporary folder ${data}: ${e?.code ?? e}`);
  }
});

test("the default data folder is SCHOLAY_DATA_DIR, else the system's application data folder", () => {
  assert.equal(defaultDataFolder({ SCHOLAY_DATA_DIR: "/x/y" }, "darwin", "/Users/a"), "/x/y");
  assert.equal(defaultDataFolder({}, "darwin", "/Users/a"), "/Users/a/Library/Application Support/Scholay Workbench");
  assert.equal(defaultDataFolder({}, "linux", "/home/a"), "/home/a/.local/share/scholay-workbench");
  assert.equal(defaultDataFolder({ XDG_DATA_HOME: "/d" }, "linux", "/home/a"), "/d/scholay-workbench");
  assert.equal(defaultDataFolder({ XDG_DATA_HOME: "d" }, "linux", "/home/a"), "/home/a/.local/share/scholay-workbench", "a relative folder is not taken");
  // On Windows, with Windows path rules whatever system runs the test, as the engine's dataDirOf.
  assert.equal(defaultDataFolder({ APPDATA: "C:\\Users\\a\\AppData\\Roaming" }, "win32", "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Roaming\\Scholay Workbench");
  assert.equal(defaultDataFolder({}, "win32", "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Roaming\\Scholay Workbench");
  assert.equal(defaultDataFolder({ APPDATA: "%APPDATA%" }, "win32", "C:\\Users\\a"), "C:\\Users\\a\\AppData\\Roaming\\Scholay Workbench", "an APPDATA that is not absolute is not used");
});

test("with no engine set, the link says so instead of starting anything", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-none-"));
  const link = new EngineLink(() => ({ dataFolder: empty, enginePath: "", nodePath: "" }), {});
  await assert.rejects(link.call("engine.info"), (e: any) => e.code === "no-engine" && e.detail?.folder === empty);
  assert.equal(readLock(empty), null);
  fs.rmSync(empty, { recursive: true, force: true });
});

test("the link starts the engine for its data folder, and a second link attaches to the same engine", { skip }, async () => {
  const settings = () => ({ dataFolder: data, enginePath: kit, nodePath: process.execPath });
  const a = new EngineLink(settings, {}, "unit-a", logFile);
  links.push(a);
  const info = await a.call<{ dataDir: string }>("engine.info");
  assert.equal(a.started, true);
  assert.equal(fs.realpathSync.native(info.dataDir), data);
  const lock = readLock(data);
  assert.ok(lock, "the engine wrote its lock");
  assert.match(fs.readFileSync(logFile(), "utf8"), /"state":"started"/, "the engine's output goes to its log file, not to this process");

  const b = new EngineLink(settings, {}, "unit-b", logFile);
  links.push(b);
  await b.call("engine.info");
  assert.equal(b.started, false, "the second link attached");
  assert.equal(readLock(data)?.pid, lock!.pid, "one engine for the data folder");
  const connections = await b.call<any>("engine.connections");
  const names = JSON.stringify(connections);
  assert.ok(names.includes("unit-a") && names.includes("unit-b"), names);
});

test("events reach the link, and a project made through operations is found by its folder", { skip }, async () => {
  const link = new EngineLink(() => ({ dataFolder: data, enginePath: kit, nodePath: process.execPath }), {}, "unit-c", logFile);
  links.push(link);
  const heard: string[] = [];
  link.onEvent((e) => heard.push(e.type));
  const root = path.join(data, "projects-here", "Paper");
  const p = await link.call<{ id: string; root: string }>("projects.create", { name: "Paper", folder: root });
  for (let i = 0; i < 20 && !heard.includes("projects/changed"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(heard.includes("projects/changed"), heard.join(","));
  assert.ok(fs.existsSync(path.join(root, "scholay.project.json")));
  assert.equal((await link.call<{ id: string } | null>("projects.at", { root }))?.id, p.id);
});

test("a lock taken for one left behind that was a running engine's after all: the engine started says so, and the link uses the running one", { skip }, async () => {
  // A door can refuse a connection for a moment (a busy system); the link then starts an engine over the lock, and
  // that engine finds the running one and exits. The running engine is the answer, not a failure to start.
  const settings = () => ({ dataFolder: data, enginePath: kit, nodePath: process.execPath });
  const first = new EngineLink(settings, {}, "unit-d", logFile);
  links.push(first);
  await first.call("engine.info");
  const running = readLock(data);
  assert.ok(running, "an engine runs for the data folder");
  const link = new EngineLink(settings, {}, "unit-e", logFile);
  links.push(link);
  const got = await (link as any).start(data, running);
  assert.equal(got.started, false);
  assert.equal(got.lock.token, running!.token);
  assert.equal(readLock(data)?.pid, running!.pid, "still one engine for the data folder");
});

test("a lock left by an engine that is gone, its process number in use again, gives way to the engine the link starts", { skip }, async () => {
  // An engine ended by the system (on Windows any signal does that) leaves its lock, and Windows soon gives its
  // process number to another process: here this test's own, with a port nothing listens on.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-stale-")));
  const net = await import("node:net");
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
  fs.writeFileSync(path.join(dir, "engine.lock"), JSON.stringify({ pid: process.pid, port, token: "left-behind", version: "0", protocol: "0", startedAt: 0 }));
  const log = () => path.join(dir, "..", `${path.basename(dir)}-engine.log`);
  const link = new EngineLink(() => ({ dataFolder: dir, enginePath: kit, nodePath: process.execPath }), {}, "unit-stale", log);
  try {
    const info = await link.call<{ dataDir: string }>("engine.info");
    assert.equal(link.started, true, "an engine was started");
    assert.equal(fs.realpathSync.native(info.dataDir), dir);
    const lock = readLock(dir);
    assert.ok(lock && lock.token !== "left-behind" && lock.pid !== process.pid, "the new engine's lock took the place of the one left");
    await link.call("engine.stop");
    for (let i = 0; i < 50 && readLock(dir); i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(readLock(dir), null, "the engine stopped through its door took its lock away");
  } finally {
    link.close();
    fs.rmSync(log(), { force: true });
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch (e: any) {
      console.log(`left the temporary folder ${dir}: ${e?.code ?? e}`);
    }
  }
});
