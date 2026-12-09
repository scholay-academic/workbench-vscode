/**
 * The link against a real engine: the kit's engine (SCHOLAY_KIT_ENGINE, by default the one in the scratchpad) on a
 * fresh temporary data folder. Without that engine these tests are skipped, and say so; nothing stands in for it.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EngineLink, defaultDataFolder, readLock, vaultEngineOf } from "../../src/engine-link";

const kit = process.env.SCHOLAY_KIT_ENGINE ?? "/private/tmp/claude-501/s/255479322200/scratchpad/wave2/engine/engine.mjs";
const skip = fs.existsSync(kit) ? false : `no kit engine at ${kit}`;
const data = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-unit-")));
const links: EngineLink[] = [];

after(async () => {
  for (const l of links) l.close();
  const lock = readLock(data);
  if (lock) {
    process.kill(lock.pid, "SIGTERM");
    for (let i = 0; i < 50 && readLock(data); i++) await new Promise((r) => setTimeout(r, 100));
  }
  fs.rmSync(data, { recursive: true, force: true });
});

test("the default data folder is SCHOLAY_DATA_DIR, else the system's application data folder", () => {
  assert.equal(defaultDataFolder({ SCHOLAY_DATA_DIR: "/x/y" }, "darwin", "/Users/a"), "/x/y");
  assert.equal(defaultDataFolder({}, "darwin", "/Users/a"), "/Users/a/Library/Application Support/Scholay Workbench");
  assert.equal(defaultDataFolder({}, "linux", "/home/a"), "/home/a/.local/share/scholay-workbench");
  assert.equal(defaultDataFolder({ XDG_DATA_HOME: "/d" }, "linux", "/home/a"), "/d/scholay-workbench");
});

test("with no engine set and none in a vault, the link says so instead of starting anything", async () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-vscode-none-"));
  const link = new EngineLink(() => ({ dataFolder: empty, enginePath: "", nodePath: "" }), {});
  await assert.rejects(link.call("engine.info"), (e: any) => e.code === "no-engine");
  assert.equal(readLock(empty), null);
  fs.rmSync(empty, { recursive: true, force: true });
});

test("the link starts the engine for its data folder, and a second link attaches to the same engine", { skip }, async () => {
  const settings = () => ({ dataFolder: data, enginePath: kit, nodePath: process.execPath });
  const a = new EngineLink(settings, {}, () => null, "unit-a");
  links.push(a);
  const info = await a.call<{ dataDir: string }>("engine.info");
  assert.equal(a.started, true);
  assert.equal(fs.realpathSync(info.dataDir), data);
  const lock = readLock(data);
  assert.ok(lock, "the engine wrote its lock");

  const b = new EngineLink(settings, {}, () => null, "unit-b");
  links.push(b);
  await b.call("engine.info");
  assert.equal(b.started, false, "the second link attached");
  assert.equal(readLock(data)?.pid, lock!.pid, "one engine for the data folder");
  const connections = await b.call<any>("engine.connections");
  const names = JSON.stringify(connections);
  assert.ok(names.includes("unit-a") && names.includes("unit-b"), names);
});

test("events reach the link, and a project made through operations carries the engine its vault uses", { skip }, async () => {
  const link = new EngineLink(() => ({ dataFolder: data, enginePath: kit, nodePath: process.execPath }), {}, () => null, "unit-c");
  links.push(link);
  const heard: string[] = [];
  link.onEvent((e) => heard.push(e.type));
  const root = path.join(data, "projects-here", "Paper");
  const p = await link.call<{ id: string; root: string }>("projects.create", { name: "Paper", folder: root });
  for (let i = 0; i < 20 && !heard.includes("projects/changed"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(heard.includes("projects/changed"), heard.join(","));
  assert.ok(fs.existsSync(path.join(root, "scholay.project.json")));
  assert.equal((await link.call<{ id: string } | null>("projects.at", { root }))?.id, p.id);
  assert.ok(fs.existsSync(vaultEngineOf(root)), "the engine put its plugin, with its engine, in the project's vault");
});
