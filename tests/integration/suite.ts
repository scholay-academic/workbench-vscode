/**
 * Run inside a VS Code downloaded for testing (scripts/integration.mjs), with the extension under development, a
 * project made by a real engine through its operations, and that engine's data folder in the user settings. A test
 * client of the same engine (door 1, from the lock) makes proposals as an assistant would and checks the records
 * independently of the extension. Nothing here stands in for the engine.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import { EngineClient } from "@scholay-workbench/protocol/socket";
import type { Api } from "../../src/extension";
import { translate, type Locale } from "../../src/i18n";

const data = process.env.SCHOLAY_TEST_DATA!;
const projectId = process.env.SCHOLAY_TEST_PROJECT!;
const chapterRel = process.env.SCHOLAY_TEST_CHAPTER!;
const root = process.env.SCHOLAY_TEST_ROOT!;
const chapterFile = path.join(root, chapterRel);
const chapterUri = vscode.Uri.file(chapterFile);
/** A path as VS Code gives it back in a Uri's fsPath (on Windows with the drive letter in lower case). */
const fsPathOf = (file: string) => vscode.Uri.file(file).fsPath;

/**
 * The program files each system runs when they are opened, by the protocol's rule (`programTypes`): a script is a
 * `.command` on macOS, a `.cmd` on Windows and a `.sh` on Linux; Python's `.py` runs on macOS (Python Launcher) and
 * Windows, not on Linux; an execute bit makes a plain file a program on macOS and Linux, and Windows has none. Each
 * test plants the programs of the system it runs on and expects that system's refusals.
 */
const win = process.platform === "win32";
const scriptExt = win ? "cmd" : process.platform === "darwin" ? "command" : "sh";
const script = `run.${scriptExt}`;
const scriptBody = win ? "@echo off\r\nexit 0\r\n" : "#!/bin/sh\nexit 0\n";
const executableBits = !win;
const pythonRuns = process.platform !== "linux";

// VS Code's display language, and so Scholay's (English in the test instance, which has no language pack).
const language = vscode.env.language.toLowerCase();
const loc: Locale = language.startsWith("zh") ? "zh" : language.startsWith("ja") ? "ja" : "en";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * A message as the extension writes it in the interface's language, as a pattern: the English text is the key, the
 * catalogues give the rest; a placeholder given in `vars` is filled, any other matches anything. `at` anchors it.
 */
function said(en: string, vars: Record<string, string | number> = {}, at: "start" | "anywhere" = "anywhere") {
  const text = translate(loc, en);
  const pattern = text
    .split(/(\{\w+\})/)
    .map((part) => {
      const m = /^\{(\w+)\}$/.exec(part);
      if (!m) return escape(part);
      return m[1] in vars ? escape(translate(loc, "{v}", { v: vars[m[1]] })) : ".*";
    })
    .join("");
  return new RegExp(at === "start" ? `^${pattern}` : pattern);
}

const tests: { name: string; fn: () => Promise<void>; minutes: number }[] = [];
const test = (name: string, fn: () => Promise<void>, minutes = 5) => tests.push({ name, fn, minutes });
/** A test that could not check what it is for on this system: counted as skipped, never as passed. */
class Skipped extends Error {}
const skip = (reason: string): never => {
  throw new Skipped(reason);
};

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v as T;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${String(last)}` : ""}`);
}

let api: Api;
let client: EngineClient;

const labelOf = (i: vscode.TreeItem) => (typeof i.label === "string" ? i.label : (i.label?.label ?? ""));
async function children(label?: string) {
  const roots = await api.tree.getChildren();
  if (!label) return roots;
  const r = roots.find((x) => labelOf(x).startsWith(label));
  assert.ok(r, `no section ${label} in ${roots.map(labelOf).join(", ")}`);
  return api.tree.getChildren(r);
}

const history = () => client.call<any[]>("manuscript.history", { projectId });

test("the extension starts the engine for the data folder in its settings and finds the project", async () => {
  const ext = vscode.extensions.getExtension<Api>("scholay-workbench.scholay-workbench");
  assert.ok(ext, "the extension is installed for development");
  api = await ext.activate();
  await api.link.ensure();
  assert.equal(api.link.dataDir, data);
  assert.equal(api.link.started, true, "no engine ran, so the extension started one");
  const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
  process.kill(lock.pid, 0);
  assert.equal((await api.project.get())?.id, projectId);
  const c = await EngineClient.connect(lock.port, lock.token, {}, "integration check");
  client = c.client;
  const connections = JSON.stringify(await client.call("engine.connections"));
  assert.ok(connections.includes("vscode"), connections);
});

test("a workspace setting cannot name the engine or Node; the user's are used", async () => {
  const c = vscode.workspace.getConfiguration("scholay");
  assert.equal(c.get("enginePath"), process.env.SCHOLAY_TEST_KIT, "the folder's .vscode/settings.json names another script");
  assert.equal(api.link.enginePath(), process.env.SCHOLAY_TEST_KIT);
  assert.equal(fs.existsSync(process.env.SCHOLAY_TEST_PLANTED_MARKER!), false, "the workspace's script never ran");
});

test("the side bar shows parts, versions, the citation check's counts and purposes, read from the engine", async () => {
  await api.refresh();
  assert.deepEqual((await children()).map(labelOf), ["Parts", "Versions", "Citations", "Builds"]);
  const parts = await children("Parts");
  assert.equal(labelOf(parts[0]), "Introduction");
  assert.equal(parts[0].resourceUri?.fsPath, fsPathOf(chapterFile));
  const versions = await children("Versions");
  assert.match(labelOf(versions[0]), /^Version 1 of /);
  assert.equal(versions[0].description, "by hand");
  const citations = (await children("Citations")).map(labelOf);
  assert.deepEqual(citations, ["Cited and found (1)", "Cited with no record (1)", "In this project but not cited (0)"]);
  const purposes = (await children("Builds")).map(labelOf);
  const listed = (await client.call<{ purposes: { name: string }[] }>("purposes.list", { projectId })).purposes.map((p) => p.name);
  assert.deepEqual(purposes, listed);
});

test("the citation check's problem is in the Problems panel, where the key is", async () => {
  const ds = await until("a diagnostic for nobody2019", () => {
    const d = vscode.languages.getDiagnostics(chapterUri);
    return d.length ? d : null;
  });
  const missing = ds.find((d) => d.message.includes("@nobody2019"));
  assert.ok(missing, ds.map((d) => d.message).join(" | "));
  assert.equal(missing.source, "Scholay");
  assert.equal(missing.severity, vscode.DiagnosticSeverity.Warning);
  const doc = await vscode.workspace.openTextDocument(chapterUri);
  assert.equal(doc.getText(missing.range), "[@nobody2019]");
  const noFile = ds.find((d) => d.code === "no-file");
  assert.ok(noFile && doc.getText(noFile.range) === "[@smith2020, p. 3]", "the cited record has no file; said as information");
});

test("hovering a citation shows the record it stands for", async () => {
  const doc = await vscode.workspace.openTextDocument(chapterUri);
  await vscode.window.showTextDocument(doc);
  const at = doc.positionAt(doc.getText().indexOf("smith2020") + 2);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", chapterUri, at);
  const text = hovers.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : (c as vscode.MarkdownString).value))).join("\n");
  assert.match(text, /On Testing Editors/);
  assert.match(text, /The record has no file to open/);
  const atMissing = doc.positionAt(doc.getText().indexOf("nobody2019") + 2);
  const h2 = await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", chapterUri, atMissing);
  const t2 = h2.flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : (c as vscode.MarkdownString).value))).join("\n");
  assert.match(t2, /No record has the key @nobody2019/);
});

test("typing a citation offers keys from the library, by key and by title", async () => {
  const doc = await vscode.workspace.openTextDocument(chapterUri);
  const editor = await vscode.window.showTextDocument(doc);
  const end = doc.lineAt(doc.lineCount - 1).range.end;
  await editor.edit((e) => e.insert(end, "\nMore writing, see [@smi"));
  const pos = doc.lineAt(doc.lineCount - 1).range.end;
  const list = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", chapterUri, pos, "@");
  const keys = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
  assert.ok(keys.includes("smith2020"), keys.join(","));
  assert.ok(!keys.includes("doe2021"), "the engine filtered by the query");
  // By title: the engine matches what the key does not contain.
  await editor.edit((e) => e.replace(new vscode.Range(pos.translate(0, -3), pos), "Records"));
  const pos2 = doc.lineAt(doc.lineCount - 1).range.end;
  const list2 = await vscode.commands.executeCommand<vscode.CompletionList>("vscode.executeCompletionItemProvider", chapterUri, pos2);
  assert.ok(list2.items.some((i) => (typeof i.label === "string" ? i.label : i.label.label) === "doe2021"));
  // Finish the sentence as a writer would.
  await editor.edit((e) => e.replace(new vscode.Range(pos2.translate(0, -"Records".length), pos2), "doe2021]."));
});

test("a save is taken in by the engine as a version written by hand", async () => {
  const doc = await vscode.workspace.openTextDocument(chapterUri);
  const before = (await history()).filter((r) => r.version !== null).length;
  const recorded = new Promise((resolve) => {
    const sub = api.writing.onDidRecord((r) => {
      if (r.adopted) {
        sub.dispose();
        resolve(r);
      }
    });
  });
  assert.ok(await doc.save());
  await Promise.race([recorded, new Promise((_, reject) => setTimeout(() => reject(new Error("no version was recorded")), 15_000))]);
  const rows = await history();
  assert.equal(rows.filter((r) => r.version !== null).length, before + 1);
  assert.equal(rows[0].change.acceptedVia, "hand");
  assert.deepEqual(rows[0].change.paths, [chapterRel]);
  assert.match(fs.readFileSync(chapterFile, "utf8"), /see \[@doe2021\]\./);
  // The check now finds both works.
  await until("the side bar to count two cited works", async () => {
    await api.refresh();
    return (await children("Citations")).map(labelOf).includes("Cited and found (2)");
  });
  // Nothing more to take in: the command says so and records nothing.
  const again = await vscode.commands.executeCommand<any>("scholay.recordVersion");
  assert.equal(again.adopted, null);
});

async function propose(before: string, after: string, title: string) {
  const ch = await client.call<{ version: string }>("manuscript.chapter", { projectId, path: chapterRel });
  const r = await client.call<{ id: string; status: string }>("manuscript.propose", {
    projectId,
    change: { title, reason: "A test proposal", evidence: [], edits: [{ path: chapterRel, version: ch.version, before, after }] },
  });
  assert.equal(r.status, "proposed");
  await until("the proposal in the side bar", async () => {
    await api.refresh();
    return api.tree.waiting().some((w) => w.changeId === r.id);
  });
  return r.id;
}

test("a proposal is shown in the difference view and accepted through the engine", async () => {
  const changeId = await propose("More writing", "More careful writing", "Say it carefully");
  const sections = (await children()).map(labelOf);
  assert.equal(sections[0], "To decide 1");
  assert.equal(api.tree.waiting().length, api.tree.last.overview?.proposals, "the rows shown agree with the engine's count");
  const files = await api.tree.getChildren((await api.tree.getChildren(await api.tree.getChildren().then((r) => r[0])))[0]);
  assert.equal(files[0].command?.command, "scholay.showChange");
  await vscode.commands.executeCommand("scholay.showChange", { changeId, path: chapterRel });
  const tab = await until("a diff tab", () => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    return input instanceof vscode.TabInputTextDiff ? input : null;
  });
  assert.equal(tab.original.fsPath, fsPathOf(chapterFile));
  assert.equal(tab.modified.scheme, "scholay-proposal");
  const proposed = await vscode.workspace.openTextDocument(tab.modified);
  assert.match(proposed.getText(), /More careful writing, see/);
  assert.doesNotMatch(fs.readFileSync(chapterFile, "utf8"), /careful/, "nothing written before it is accepted");
  const r = await vscode.commands.executeCommand<any>("scholay.acceptChange", changeId);
  assert.equal(r.status, "accepted");
  assert.match(fs.readFileSync(chapterFile, "utf8"), /More careful writing, see/);
  const top = (await history())[0];
  assert.equal(top.changeId, changeId);
  assert.equal(top.change.acceptedVia, "app");
  await vscode.commands.executeCommand("workbench.action.closeAllEditors");
});

test("a declined proposal writes nothing and leaves the list", async () => {
  const changeId = await propose("A sentence that cites", "A sentence that wrongly cites", "Not this");
  const text = fs.readFileSync(chapterFile, "utf8");
  await vscode.commands.executeCommand("scholay.declineChange", changeId);
  assert.equal(fs.readFileSync(chapterFile, "utf8"), text);
  assert.ok(!(await history()).some((r) => r.changeId === changeId));
  await until("the side bar without it", async () => {
    await api.refresh();
    return !api.tree.waiting().some((w) => w.changeId === changeId);
  });
});

/**
 * The fonts the main repository's paper template names (templates/scholay-paper/<version>/defaults.yaml): fonts macOS ships.
 * Where the system has one of them not, XeLaTeX stops and the PDF is not built; that is the template's gap, not the
 * extension's, and it is said so, by name, rather than taken for a failure of the extension.
 */
const templateFonts = ["Times New Roman", "Songti SC", "Heiti SC", "Kaiti SC"];

async function buildAndOpen(purpose: string, extension: string): Promise<void> {
  const b = await vscode.commands.executeCommand<any>("scholay.build", purpose);
  assert.ok(b, `the build ran: ${api.builds.lastError}`);
  if (b.status !== "candidate") {
    const log = await client.call<{ text: string }>("outputs.log", { projectId, buildId: b.id }).catch(() => ({ text: "" }));
    const missing = /The font "([^"]+)" cannot be found/.exec(log.text)?.[1];
    // The fonts are macOS's, and Songti SC, Heiti SC and Kaiti SC are fonts macOS downloads on demand: a macOS
    // runner does not have them either.
    if (extension === ".pdf" && missing && templateFonts.includes(missing)) {
      skip(`on ${process.platform} the engine's paper template names the macOS font "${missing}", which this system does not have, so XeLaTeX made no PDF and nothing was opened (the template's gap, not the extension's)`);
    }
    throw new Error(`the build of ${purpose} ended ${b.status}: ${b.error ?? ""}\n${log.text.slice(-2000)}`);
  }
  const out = b.outputs.find((o: { path: string }) => o.path.endsWith(extension));
  assert.ok(out, `an ${extension} output among ${b.outputs.map((o: { path: string }) => o.path).join(", ")}`);
  // Opening asks the host to open the file the engine names. The test records the request instead of starting
  // the system's application on the machine running the tests.
  const real = api.opener.open;
  api.opener.open = async () => undefined;
  try {
    assert.equal(await vscode.commands.executeCommand("scholay.openOutput", { buildId: b.id, path: out.path }), true);
  } finally {
    api.opener.open = real;
  }
  const asked = api.opener.asked.at(-1)!;
  assert.equal(asked.fn, "open");
  assert.ok(asked.path.endsWith(extension) && fs.statSync(asked.path).size > 0, asked.path);
  assert.ok(!asked.path.startsWith(root), "outputs are kept in the engine's data folder, not the project");
  await api.refresh();
  const row = (await children("Builds")).find((i) => i.contextValue === "purpose" && (i as any).data.id === purpose);
  assert.match(String(row?.description), /^Candidate/);
}

/**
 * A build the tests before made and the engine keeps in its data folder, with its output: the PDF build when there is
 * one, else another (where the system lacks the paper template's fonts and no PDF was made).
 */
async function keptBuild() {
  const builds = (await client.call<{ builds: any[] }>("outputs.builds", { projectId, limit: 20 })).builds.filter(
    (b) => b.status === "candidate" && b.outputRoot === "data" && b.outputs.length > 0,
  );
  const build = builds.find((b) => b.outputs.some((o: { path: string }) => o.path.endsWith(".pdf"))) ?? builds[0];
  assert.ok(build, "a build kept in the engine's data folder, from the tests before");
  const output = (build.outputs.find((o: { path: string }) => o.path.endsWith(".pdf")) ?? build.outputs[0]).path as string;
  return { build, output };
}

test("a build the engine refuses ends as failed, and says why", async () => {
  const b = await vscode.commands.executeCommand<any>("scholay.build", "web-page");
  assert.equal(b.status, "failed");
  assert.match(b.error ?? "", /@nobody2019/);
  const log = await api.builds.showLog(projectId, b.id);
  const fromEngine = await client.call<{ text: string }>("outputs.log", { projectId, buildId: b.id });
  assert.equal(log, fromEngine.text, "the log shown is the engine's");
  await api.refresh();
  const row = (await children("Builds")).find((i) => i.contextValue === "purpose" && (i as any).data.id === "web-page");
  assert.match(String(row?.description), /^Failed/);
});

test("the missing key is fixed in the editor; the save is a version and the problem leaves the Problems panel", async () => {
  const doc = await vscode.workspace.openTextDocument(chapterUri);
  // The tests before changed the chapter on disk through the engine: the editor is edited once it holds that text, or
  // VS Code refuses the save ("File Modified Since"), as it would for a person typing into a stale buffer.
  const editor = await vscode.window.showTextDocument(doc);
  // Read again from disk, so the save's check of the file's time is against the file as it is now: VS Code's watcher
  // was seen on a macOS runner not to bring the buffer up to date at all. Nothing unsaved is lost: it is not dirty.
  assert.ok(!doc.isDirty, "nothing unsaved in the chapter's editor");
  await vscode.commands.executeCommand("workbench.action.files.revert");
  await until("the editor to hold the chapter as it is on disk", () => doc.getText() === fs.readFileSync(chapterFile, "utf8"));
  const at = doc.getText().indexOf("[@nobody2019]");
  await editor.edit((e) => e.replace(new vscode.Range(doc.positionAt(at), doc.positionAt(at + "[@nobody2019]".length)), "[@doe2021, p. 7]"));
  const recorded = new Promise((resolve) => {
    const sub = api.writing.onDidRecord((r) => {
      if (r.adopted) {
        sub.dispose();
        resolve(r);
      }
    });
  });
  assert.ok(await doc.save());
  await Promise.race([recorded, new Promise((_, reject) => setTimeout(() => reject(new Error("no version was recorded")), 15_000))]);
  await until("no missing key in the Problems panel", () => !vscode.languages.getDiagnostics(chapterUri).some((d) => d.code === "no-record"));
  const latest = (await history()).find((r) => r.kind === "change" && r.version !== null);
  assert.equal(latest.change.acceptedVia, "hand");
  assert.match(fs.readFileSync(chapterFile, "utf8"), /\[@doe2021, p\. 7\]/);
  const check = await client.call<{ missing: unknown[] }>("citations.check", { projectId });
  assert.equal(check.missing.length, 0);
});

test("a web page is built with progress, and the page it made is opened through the engine", async () => {
  await buildAndOpen("web-page", ".html");
});

/**
 * On macOS, the template's fonts that the system has not installed, asked of the system's font manager before any
 * build: XeLaTeX there looked for a missing one for some sixteen minutes before it said so. Null where it cannot be
 * asked (another system, or osascript failing): the build is then the test.
 */
function missingMacFonts(): string[] | null {
  if (process.platform !== "darwin") return null;
  try {
    const listed = execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); ObjC.deepUnwrap($.NSFontManager.sharedFontManager.availableFontFamilies).join("\\n")'], { encoding: "utf8", timeout: 30_000 });
    const have = new Set(listed.split("\n").map((f) => f.trim()));
    return templateFonts.filter((f) => !have.has(f));
  } catch {
    return null;
  }
}

test("a PDF is built with progress, and the PDF it made is opened through the engine", async () => {
  const missing = missingMacFonts();
  if (missing?.length)
    skip(`on darwin the engine's paper template names the macOS font${missing.length > 1 ? "s" : ""} ${missing.map((f) => `"${f}"`).join(", ")}, which this system has not installed (checked before building), so no PDF was built and nothing was opened (the template's gap, not the extension's)`);
  await buildAndOpen("review-copy", ".pdf");
  const build = (await client.call<{ builds: { purpose?: string; steps: { name: string }[] }[] }>("outputs.builds", { projectId, limit: 5 })).builds.find((b) => b.purpose === "review-copy")!;
  const names = build.steps.map((x) => x.name);
  assert.ok(api.builds.shownSteps.length > 0, "the progress named at least one step");
  for (const n of api.builds.shownSteps) assert.ok(names.includes(n), `${n} is one of the build's steps (${names.join(", ")})`);
  // XeLaTeX on a macOS runner looked for the template's fonts for some sixteen minutes before it said they were
  // missing (seen in the main repository's CI too).
}, 25);

test("the Word copy is built, and the document it made is opened through the engine", async () => {
  await buildAndOpen("editable-copy", ".docx");
});

test("a save made by auto save is not a version; the writing is taken in at the next fixed point the person makes", async () => {
  const files = vscode.workspace.getConfiguration("files");
  await files.update("autoSaveDelay", 200, vscode.ConfigurationTarget.Global);
  await files.update("autoSave", "afterDelay", vscode.ConfigurationTarget.Global);
  const versions = async () => (await history()).filter((r) => r.version !== null).length;
  const before = await versions();
  let adopted = 0;
  const sub = api.writing.onDidRecord((r) => void (r.adopted && adopted++));
  try {
    const doc = await vscode.workspace.openTextDocument(chapterUri);
    const editor = await vscode.window.showTextDocument(doc);
    await editor.edit((e) => e.insert(doc.lineAt(doc.lineCount - 1).range.end, "\nA line auto save wrote.\n"));
    await until("auto save to write the file", () => !doc.isDirty && fs.readFileSync(chapterFile, "utf8").includes("A line auto save wrote."));
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal(adopted, 0, "no fixed point followed the auto save");
    assert.equal(await versions(), before, "no version was recorded");
  } finally {
    sub.dispose();
    await files.update("autoSave", "off", vscode.ConfigurationTarget.Global);
  }
  const r = await vscode.commands.executeCommand<any>("scholay.recordVersion");
  assert.ok(r.adopted, "the person's own fixed point takes the writing in");
  assert.equal(await versions(), before + 1);
});

test("a protected file changed outside Scholay is held at the gate, shown to decide, and kept through the engine", async () => {
  const file = path.join(root, "scholay.project.json");
  // The same configuration written differently: the file changed, its meaning did not.
  fs.writeFileSync(file, JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8")), null, 4) + "\n");
  const r = await api.writing.record(false);
  const held = r?.held.find((h) => h.path === "scholay.project.json");
  assert.ok(held, `the gate held the change: ${JSON.stringify(r)}`);
  assert.equal(held.protected, true);
  await api.refresh();
  const decide = await children("To decide");
  const row = decide.find((i) => (i as any).data?.id === held.id);
  assert.equal(row?.contextValue, "held-protected");
  await vscode.commands.executeCommand("scholay.keepHeld", held.id);
  const overview = await client.call<{ held: { id: string }[] }>("manuscript.overview", { projectId });
  assert.ok(!overview.held.some((h) => h.id === held.id), "the engine no longer holds it");
  await api.refresh();
  assert.ok(!(await children()).map(labelOf).some((l) => l.startsWith("To decide")));
});

const servedState = () => client.call<{ listening: boolean; port?: number; origins?: string[] }>("engine.serveState");
const panelConnections = async () =>
  (await client.call<{ id: string; name: string; closedAt?: number }[]>("engine.connections")).filter((c) => c.name === "panel (VS Code)" && !c.closedAt);

test("the panel opens in a webview: the door takes the webview's origin, and the panel connects with the token it was posted", async () => {
  assert.equal((await servedState()).listening, false, "no door listened before");
  await vscode.commands.executeCommand("scholay.openLibrary");
  const conns = await until("the panel's WebSocket connection to the engine", async () => {
    const c = await panelConnections();
    return c.length ? c : null;
  }, 60_000).catch((e) => {
    throw new Error(`${e.message}; the panel's trace: ${api.panel.trace.join(" | ")}`);
  });
  assert.equal(conns.length, 1);
  const state = await servedState();
  assert.ok(state.listening);
  assert.equal(state.origins?.length, 1, JSON.stringify(state));
  assert.match(state.origins![0], /^vscode-webview:\/\/[a-z0-9-]+$/);
  assert.ok(api.panel.trace.includes(`door ${state.origins![0]}`), api.panel.trace.join(" | "));
  // The token reached the page only in the answer to its `door` message: it is not in the page the extension set.
  const token = JSON.parse(fs.readFileSync(path.join(data, "serve.json"), "utf8")).token as string;
  const html = api.panel.webview!.html;
  assert.ok(html.length > 0 && !html.includes(token));
  assert.match(html, /script-src 'nonce-[A-Za-z0-9_-]{16,}'/);
  assert.match(html, /#\/library\?project=/);
  console.log(`    ${api.panel.trace.join(" | ")}`);
});

test("a host request from the panel's connection is answered with VS Code's own file dialog", async () => {
  if (!process.env.SCHOLAY_TEST_DRIVEN) {
    skip("SCHOLAY_PLAYWRIGHT is not set, so nothing clicks in the webview");
  }
  const signals = process.env.SCHOLAY_TEST_SIGNALS!;
  const file = process.env.SCHOLAY_TEST_IMPORT!;
  const name = path.basename(file);
  const names = async () => (await client.call<{ assets: { name: string }[] }>("library.snapshot")).assets.map((a) => a.name);
  assert.ok(!(await names()).includes(name));
  // Opening a file must not start the user's applications in a test: the opener notes the path instead.
  const realOpen = api.opener.open;
  api.opener.open = async () => undefined;
  let done: any;
  // The panel's own navigation is shown only when its view is wider than 720 pixels (narrower, it folds into a
  // menu). On a small screen (Windows runners have 1024 by 768) the side bars leave the webview less than that, so
  // they are closed first, as a person on a small screen would close them.
  for (const command of ["workbench.action.closeSidebar", "workbench.action.closePanel", "workbench.action.closeAuxiliaryBar"])
    await vscode.commands.executeCommand(command).then(undefined, () => undefined);
  try {
    fs.writeFileSync(path.join(signals, "panel-ready.json"), JSON.stringify({ file, out: process.env.SCHOLAY_TEST_OUT }));
    done = await until("the driver to finish in the webview", () => {
      const f = path.join(signals, "panel-done.json");
      return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
    }, 120_000);
  } finally {
    api.opener.open = realOpen;
  }
  console.log(`    driver: ${JSON.stringify(done)}`);
  assert.ok(done.ok, done.error);
  assert.match(done.afterLink, /^#\/citations/, "the panel's own link moved the page");
  const listed = await until(`${name} in the library`, async () => ((await names()).includes(name) ? await names() : null), 30_000);
  assert.ok(listed.includes(name));
  assert.ok(api.panel.trace.includes("host pickFiles"), api.panel.trace.join(" | "));
  assert.ok(done.shown, "the panel shows the record it imported");
  // The record's file, opened from the panel: the engine's `open` came over the panel's connection, the extension
  // checked the path (in the library folder) and opened it.
  const asked = api.opener.asked.at(-1);
  assert.equal(asked?.fn, "open", api.panel.trace.join(" | "));
  assert.equal(path.basename(asked!.path), name);
  assert.ok(asked!.path.startsWith(fs.realpathSync.native(path.join(data, "Library"))), `${asked!.path} is in the test's library folder`);
  assert.ok(api.panel.trace.includes("host open"));
});

test("a page that reports an origin that is not a webview's is refused, and the door is not changed", async () => {
  const before = await servedState();
  // What the page's script could send: answered with an error, never added to the door.
  const refused = await (api.panel as any).door("http://127.0.0.1:1234").then(
    () => null,
    (e: Error) => e.message,
  );
  assert.ok(refused, "refused");
  const after = await servedState();
  assert.deepEqual(after.origins, before.origins);
  assert.equal(after.port, before.port);
});

test("a host request the engine sent and waits on is carried out once, with the engine's params, not the page's", async () => {
  // A connection of the test's own stands for a page: it answers `open`, and hands the request it answers to the
  // extension's bridge, as the panel's script does, with params of its own choosing. The extension checks the request
  // with host.pending over its own connection, then opens the path the engine gave.
  const { build, output } = await keptBuild();
  const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
  const host = (api.panel as any).host.bind(api.panel);
  const seen: { first?: unknown; second?: string; renamed?: string; pending?: any[] } = {};
  let page: { connection: string; key: string } = { connection: "", key: "" };
  const asker = await EngineClient.connect(
    lock.port,
    lock.token,
    {
      open: async (_params: unknown, request: { id: string | number; name: string }) => {
        seen.pending = await client.call<any[]>("host.pending", { connection: page.connection, key: page.key });
        const forwarded = { id: request.id, name: "open", connection: page.connection, key: page.key };
        // The id and key are genuine, but the page calls it a `reveal`: the engine lists it as an `open`, so no match.
        seen.renamed = await host("reveal", { path: "/etc" }, { ...forwarded, name: "reveal" }).then(
          () => "carried out as a reveal",
          (e: Error) => e.message,
        );
        seen.first = await host("open", { path: "/etc/hosts" }, forwarded);
        seen.second = await host("open", { path: "/etc/hosts" }, forwarded).then(
          () => "carried out twice",
          (e: Error) => e.message,
        );
        return true;
      },
    },
    "a page's stand-in",
  );
  page = { connection: asker.connection, key: asker.key };
  const realOpen = api.opener.open;
  const opened: string[] = [];
  api.opener.open = async (f: string) => void opened.push(f);
  try {
    await asker.client.call("outputs.open", { projectId, buildId: build.id, path: output });
  } finally {
    api.opener.open = realOpen;
    asker.client.close();
  }
  assert.equal(seen.pending?.length, 1, JSON.stringify(seen.pending));
  assert.equal(seen.pending![0].name, "open");
  assert.equal(seen.first, true);
  assert.equal(opened.length, 1, "opened once");
  assert.notEqual(opened[0], "/etc/hosts", "the page's path is not taken");
  assert.equal(opened[0], seen.pending![0].params.path, "the path the engine sent is opened");
  assert.ok(opened[0].endsWith(path.extname(output)) && fs.existsSync(opened[0]), opened[0]);
  assert.match(seen.second ?? "", /carried out already/);
  assert.match(seen.renamed ?? "", /not waiting/, "a genuine open passed off as a reveal is refused at the engine's list");
  assert.ok(!api.opener.asked.some((a) => a.fn === "reveal" && a.path === "/etc"));
});

test("an output that would run a program is refused by the engine: no host request waits, nothing reaches VS Code's opener", async () => {
  // What an assistant can write: a build record of the project naming outputs, and the files themselves. Here, in the
  // build's candidates folder: a script and (where the system runs one) a Python script, a plain file with the execute
  // bit (where the system has one), and a link named .pdf that leads to the script. Each is opened from a page's
  // stand-in through outputs.open.
  const pdfBuild = (await keptBuild()).build;
  const recordDir = path.join(root, ".scholay", "builds");
  const id = `${pdfBuild.id}-planted`;
  const dir = path.join(data, "candidates", projectId, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, script), scriptBody, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, "analysis.py"), "print('a script')\n");
  fs.writeFileSync(path.join(dir, "plot"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.symlinkSync(script, path.join(dir, "figure.pdf"));
  const names = [script, ...(pythonRuns ? ["analysis.py"] : []), ...(executableBits ? ["plot"] : []), "figure.pdf"];
  if (!pythonRuns) console.log("    analysis.py left out: a .py file is not a program Linux runs when it is opened");
  if (!executableBits) console.log("    plot left out: Windows has no execute bit, so a plain file is no program there");
  const template = pdfBuild.outputs[0];
  const record = { ...pdfBuild, id, createdAt: 1, purpose: undefined, purposeName: undefined, outputs: names.map((n) => ({ ...template, path: n, format: undefined })) };
  fs.writeFileSync(path.join(recordDir, `${id}.json`), JSON.stringify(record));
  const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
  const host = (api.panel as any).host.bind(api.panel);
  let asked = 0;
  const pendingSeen: number[] = [];
  let page: { connection: string; key: string } = { connection: "", key: "" };
  const stand = await EngineClient.connect(
    lock.port,
    lock.token,
    {
      open: async (_p: unknown, request: { id: string | number }) => {
        asked++;
        // Were one sent, the page would hand it on; the extension would carry it out only if the engine listed it.
        return host("open", {}, { id: request.id, name: "open", ...page });
      },
    },
    "a page's stand-in",
  );
  page = { connection: stand.connection, key: stand.key };
  const before = api.opener.asked.length;
  const traced = api.panel.trace.filter((x) => x.startsWith("host ")).length;
  const realOpen = api.opener.open;
  api.opener.open = async () => undefined;
  const refusals: string[] = [];
  try {
    for (const n of names) {
      const e = await stand.client.call("outputs.open", { projectId, buildId: id, path: n }).then(
        () => null,
        (err: Error) => err,
      );
      assert.ok(e, `${n} was opened`);
      assert.match(e.message, /does not open or show/, `${n}: ${e.message}`);
      refusals.push(`${n}: ${(e as any).data?.kind ?? (e as any).code ?? "refused"}`);
      pendingSeen.push((await client.call<any[]>("host.pending", { connection: page.connection, key: page.key })).length);
    }
  } finally {
    api.opener.open = realOpen;
    stand.client.close();
    fs.rmSync(path.join(recordDir, `${id}.json`), { force: true });
  }
  console.log(`    ${refusals.join("; ")}`);
  assert.equal(asked, 0, "the engine sent no open to the page");
  assert.deepEqual(pendingSeen, names.map(() => 0), "no host request waited");
  assert.equal(api.opener.asked.length, before, "nothing reached VS Code's opener");
  assert.equal(api.panel.trace.filter((x) => x.startsWith("host ")).length, traced);
});

/**
 * A build record planted in the project, as an assistant could write one, with its files in the build's candidates
 * folder; each file is made by its function, given the path of a real PDF the tests built. `remove` takes the record
 * away again.
 */
async function plantedBuild(suffix: string, files: Record<string, (file: string, pdf: string) => void>) {
  const { build: pdfBuild, output: pdfOut } = await keptBuild();
  const pdf = path.join(data, "candidates", projectId, pdfBuild.id, pdfOut);
  assert.ok(fs.existsSync(pdf), pdf);
  const id = `${pdfBuild.id}-${suffix}`;
  const dir = path.join(data, "candidates", projectId, id);
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, make] of Object.entries(files)) make(path.join(dir, name), pdf);
  const recordFile = path.join(root, ".scholay", "builds", `${id}.json`);
  const outputs = Object.keys(files).map((n) => ({ ...pdfBuild.outputs[0], path: n, format: undefined }));
  fs.writeFileSync(recordFile, JSON.stringify({ ...pdfBuild, id, createdAt: 2, purpose: undefined, purposeName: undefined, outputs }));
  return { id, dir: fs.realpathSync.native(dir), remove: () => fs.rmSync(recordFile, { force: true }) };
}

const mac = process.platform === "darwin";

test("a file swapped after the engine's check is refused by the extension's own check, for each reason; a plain document opens at the path the check answers", async () => {
  // Outputs the engine finds fine when it checks them: a plain file with no type and no execute bit, and PDFs. A
  // page's stand-in receives the engine's `open` (the path the engine checked and resolved), changes what is at that
  // path as a program running as the person could in the moment between, and hands the request to the extension's
  // bridge, as the panel's script does:
  // - notes: its execute bit is set (a refused program);
  // - figure.pdf: replaced by a link to the system's script (a swapped link);
  // - plain.pdf: replaced by a link to another PDF (a plain document, opened at the path the check answers).
  const planted = await plantedBuild("swapped", {
    [script]: (f) => fs.writeFileSync(f, scriptBody, { mode: 0o755 }),
    notes: (f) => fs.writeFileSync(f, "plain notes\n", { mode: 0o644 }),
    "figure.pdf": (f, pdf) => fs.copyFileSync(pdf, f),
    "plain.pdf": (f, pdf) => fs.copyFileSync(pdf, f),
    "other.pdf": (f, pdf) => fs.copyFileSync(pdf, f),
    ...(mac ? { "alias.pdf": (f: string, pdf: string) => fs.copyFileSync(pdf, f), "bound.pdf": (f: string, pdf: string) => fs.copyFileSync(pdf, f) } : {}),
  });
  const swaps: Record<string, (file: string) => void> = {
    // - alias.pdf (macOS): replaced by a Finder alias (bookmark data, which is what an alias holds today);
    // - bound.pdf (macOS): given a per-file Open With binding.
    "alias.pdf": (f) => fs.writeFileSync(f, Buffer.concat([Buffer.from("book\0\0\0\0mark", "latin1"), Buffer.alloc(64)])),
    "bound.pdf": (f) => execFileSync("/usr/bin/xattr", ["-w", "com.apple.LaunchServices.OpenWith", "bplist00", f]),
    notes: (f) => fs.chmodSync(f, 0o755),
    "figure.pdf": (f) => {
      fs.rmSync(f);
      fs.symlinkSync(script, f);
    },
    "plain.pdf": (f) => {
      fs.rmSync(f);
      fs.symlinkSync("other.pdf", f);
    },
  };
  const names = [...(executableBits ? ["notes"] : []), "figure.pdf", ...(mac ? ["alias.pdf", "bound.pdf"] : []), "plain.pdf"];
  if (!executableBits) console.log("    notes left out: Windows has no execute bit to set on it");
  const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
  const host = (api.panel as any).host.bind(api.panel);
  let page: { connection: string; key: string } = { connection: "", key: "" };
  const sent: string[] = [];
  const bridge: Record<string, string> = {};
  let current = "";
  const stand = await EngineClient.connect(
    lock.port,
    lock.token,
    {
      open: async (params: { path: string }, request: { id: string | number }) => {
        sent.push(params.path);
        swaps[current](params.path);
        try {
          await host("open", {}, { id: request.id, name: "open", ...page });
          bridge[current] = "opened";
          return true;
        } catch (e) {
          bridge[current] = (e as Error).message;
          throw e;
        }
      },
    },
    "a page's stand-in",
  );
  page = { connection: stand.connection, key: stand.key };
  const realOpen = api.opener.open;
  const opened: string[] = [];
  api.opener.open = async (f: string) => void opened.push(f);
  const answers: Record<string, string> = {};
  const refusedBefore = api.opener.refused.length;
  try {
    for (const n of names) {
      current = n;
      answers[n] = await stand.client.call("outputs.open", { projectId, buildId: planted.id, path: n }).then(
        () => "opened",
        (e: Error) => `refused: ${e.message}`,
      );
    }
  } finally {
    api.opener.open = realOpen;
    stand.client.close();
    planted.remove();
  }
  console.log(`    ${Object.entries(bridge).map(([n, m]) => `${n}: ${m}`).join("\n    ")}`);
  // The engine checked each path and sent it: the files were fine then.
  assert.deepEqual(sent, names.map((n) => path.join(planted.dir, n)));
  const before = "VS Code did not open or show {name}: checked just before opening, it ";
  const refusals: Record<string, RegExp> = {
    ...(executableBits
      ? { notes: said(`${before}is marked as a program that can run. If you mean to run it, open it yourself in the file manager.`, { name: "notes" }, "start") }
      : {}),
    "figure.pdf": said(`${before}is a file of type .{extension}, which runs a program when it is opened. If you mean to run it, open it yourself in the file manager.`, { name: "figure.pdf", extension: scriptExt }, "start"),
    ...(mac
      ? {
          "alias.pdf": said(`${before}is a Finder alias, which may lead to a program. If you mean to open it, open it yourself in the Finder.`, { name: "alias.pdf" }, "start"),
          "bound.pdf": said(`${before}is set to open in an application chosen for this one file, which may run it. If you mean to open it, open it yourself in the Finder.`, { name: "bound.pdf" }, "start"),
        }
      : {}),
  };
  for (const [n, pattern] of Object.entries(refusals)) {
    assert.match(bridge[n], pattern, `${n}: ${bridge[n]}`);
    assert.match(answers[n], /^refused: /, `${n}: ${answers[n]}`);
  }
  assert.equal(bridge["plain.pdf"], "opened");
  assert.equal(answers["plain.pdf"], "opened");
  // Only the plain document reached the system's opener, at the path the check answered (the link followed).
  assert.deepEqual(opened, [path.join(planted.dir, "other.pdf")]);
  assert.deepEqual(
    api.opener.refused.slice(refusedBefore).map((r) => [r.fn, path.basename(r.path)]),
    Object.keys(refusals).map((n) => ["open", n]),
  );
});

test("from the extension's own connection: an output is shown at the path the check answers, and a program the engine names is not opened in the editor", async () => {
  const planted = await plantedBuild("own", {
    "paper.pdf": (f, pdf) => fs.copyFileSync(pdf, f),
    "latest.pdf": (f) => fs.symlinkSync("paper.pdf", f),
    [script]: (f) => fs.writeFileSync(f, scriptBody, { mode: 0o755 }),
  });
  const realReveal = api.opener.reveal;
  const shown: string[] = [];
  api.opener.reveal = async (f: string) => void shown.push(f);
  try {
    assert.equal(await vscode.commands.executeCommand("scholay.revealOutput", { buildId: planted.id, path: "latest.pdf" }), true);
  } finally {
    api.opener.reveal = realReveal;
    planted.remove();
  }
  assert.deepEqual(shown, [path.join(planted.dir, "paper.pdf")]);
  assert.deepEqual(api.opener.asked.at(-1), { fn: "reveal", path: path.join(planted.dir, "paper.pdf") });
  // A chapter's row opens the chapter in VS Code's editor, which runs nothing: the system opener's check is not
  // applied there, only that the path is a file of the project. A path outside the project is not opened, even a
  // plain document; a chapter marked executable (as on a volume that marks every file so) or given its own Open With
  // binding opens, under the project's own path.
  // (The panel's tab stays open: the tests after this one use it.)
  const shownIn = (file: string) => vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => (t.input as any)?.uri?.fsPath === fsPathOf(file)));
  for (const outside of [path.join(planted.dir, script), path.join(planted.dir, "paper.pdf"), path.join(root, "..", path.basename(root) + "-other", "one.md"), path.join(root, "chapters", "..", "..", "x.md")])
    assert.equal(await vscode.commands.executeCommand("scholay.openFile", outside), false, outside);
  assert.ok(!vscode.window.tabGroups.all.some((g) => g.tabs.some((t) => (t.input as any)?.uri?.fsPath?.endsWith(script))), "no editor shows the program");
  const mode = fs.statSync(chapterFile).mode & 0o777;
  fs.chmodSync(chapterFile, 0o755);
  if (mac) execFileSync("/usr/bin/xattr", ["-w", "com.apple.LaunchServices.OpenWith", "bplist00", chapterFile]);
  try {
    assert.equal(await vscode.commands.executeCommand("scholay.openFile", chapterFile), true);
    await until("the chapter in the editor", () => vscode.window.activeTextEditor?.document.uri.fsPath === fsPathOf(chapterFile));
  } finally {
    fs.chmodSync(chapterFile, mode);
    if (mac) execFileSync("/usr/bin/xattr", ["-d", "com.apple.LaunchServices.OpenWith", chapterFile]);
  }
  const chapterTabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => (t.input as any)?.uri?.fsPath === fsPathOf(chapterFile));
  assert.equal(chapterTabs.length, 1, "the chapter is open once, under the project's path");
  await vscode.window.tabGroups.close(chapterTabs);
  assert.ok(!shownIn(chapterFile));
  // The difference view's left side is a file of the project too: a proposal path that leads out of it is not shown.
  const tabs = vscode.window.tabGroups.all.flatMap((g) => g.tabs).length;
  await vscode.commands.executeCommand("scholay.showChange", { changeId: "none", path: "../outside.md" });
  assert.equal(vscode.window.tabGroups.all.flatMap((g) => g.tabs).length, tabs, "nothing was opened for a path outside the project");
});

test("a forged host request is refused before any dialog or opening: a made-up id, a wrong key, another name, no key", async () => {
  const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
  const host = (api.panel as any).host.bind(api.panel);
  const other = await EngineClient.connect(lock.port, lock.token, { open: async () => true, confirm: async () => true }, "a forger's connection");
  const before = api.opener.asked.length;
  const traced = api.panel.trace.filter((x) => x.startsWith("host ")).length;
  try {
    const mine = { connection: other.connection, key: other.key };
    // Nothing waits on that connection: an id the engine's numbering would give is still refused.
    await assert.rejects(host("open", { path: chapterFile }, { id: "engine-1", name: "open", ...mine }), /not waiting/);
    await assert.rejects(host("confirm", { message: "Delete everything?" }, { id: "engine-2", name: "confirm", ...mine }), /not waiting/);
    // A wrong key, and a connection that is not the one the key belongs to, are refused by the engine alike.
    await assert.rejects(host("open", { path: chapterFile }, { id: "engine-1", name: "open", connection: other.connection, key: "x".repeat(32) }), /did not confirm/);
    // The panel's own connection, open since the panel test: another connection's key is refused for it.
    const panelConn = (await panelConnections())[0];
    assert.ok(panelConn, "the panel's connection is open, so a key given for another connection is tested against it");
    await assert.rejects(host("open", { path: chapterFile }, { id: "engine-1", name: "open", connection: panelConn.id, key: other.key }), /did not confirm/);
    // A request that names no key, or no id, is not checked at all.
    await assert.rejects(host("open", { path: chapterFile }, { id: "engine-1", name: "open", connection: other.connection }), /which request/);
    await assert.rejects(host("open", { path: chapterFile }, { id: null, name: "open", ...mine }), /which request/);
    await assert.rejects(host("open", { path: chapterFile }, { id: "engine-1", name: "reveal", ...mine }), /which request/);
    await assert.rejects(host("openVault", { path: root }, { id: "engine-1", name: "openVault", ...mine }), /not waiting/);
  } finally {
    other.client.close();
  }
  assert.equal(api.opener.asked.length, before, "nothing was opened or revealed");
  assert.equal(api.panel.trace.filter((x) => x.startsWith("host ")).length, traced, "no dialog was shown");
});

test("closing the panel closes the door the extension opened", async () => {
  const before = await servedState();
  assert.ok(before.listening);
  const panel = (api.panel as any).panel as vscode.WebviewPanel;
  panel.dispose();
  await until("the door to close", async () => !(await servedState()).listening).catch((e) => {
    throw new Error(`${e.message}; the panel's trace: ${api.panel.trace.join(" | ")}`);
  });
  await until("the panel's connection to end", async () => (await panelConnections()).length === 0);
});

export async function run() {
  const failed: string[] = [];
  const skipped: string[] = [];
  for (const t of tests) {
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A test that hangs (a build that never ends) fails by itself after its minutes (five, unless it says), and
      // the others still run.
      await Promise.race([
        t.fn(),
        new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`the test did not end within ${t.minutes} minutes`)), t.minutes * 60_000))),
      ]);
      console.log(`  ✔ ${t.name} (${Date.now() - started} ms)`);
    } catch (e: any) {
      if (e instanceof Skipped) {
        skipped.push(t.name);
        console.log(`  - ${t.name} (skipped after ${Date.now() - started} ms: ${e.message})`);
        continue;
      }
      failed.push(t.name);
      console.log(`  ✖ ${t.name}\n    ${String(e?.stack ?? e).split("\n").join("\n    ")}`);
    } finally {
      clearTimeout(timer);
    }
  }
  client?.close();
  console.log(`${tests.length - failed.length - skipped.length} passed, ${skipped.length} skipped, ${failed.length} failed`);
  if (skipped.length) console.log(`skipped (not checked on this system): ${skipped.join("; ")}`);
  if (failed.length) throw new Error(`${failed.length} integration tests failed: ${failed.join("; ")}`);
}
