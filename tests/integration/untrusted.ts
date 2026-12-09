/**
 * Run inside a VS Code downloaded for testing with workspace trust on and the folder not trusted, with the packaged
 * extension installed. The folder holds a project marker, a script where a vault's engine would be, and a workspace
 * setting naming that script as the engine and as Node. The user settings name a real engine and a fresh data
 * folder. Nothing may start: the extension does not activate in a folder that is not trusted.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";

const data = process.env.SCHOLAY_TEST_DATA!;
const marker = process.env.SCHOLAY_TEST_MARKER!;
const extensions = process.env.SCHOLAY_TEST_EXTENSIONS!;

const tests: { name: string; fn: () => Promise<void> }[] = [];
const test = (name: string, fn: () => Promise<void>) => tests.push({ name, fn });

test("in a folder that is not trusted, the extension does not activate and no engine starts", async () => {
  assert.equal(vscode.workspace.isTrusted, false, "the folder is not trusted");
  assert.ok(
    fs.readdirSync(extensions).some((d) => d.startsWith("scholay-workbench.scholay-workbench-")),
    "the packaged extension is installed in this instance",
  );
  // Give a folder that holds scholay.project.json time to activate the extension, as it would if trusted.
  await new Promise((r) => setTimeout(r, 4000));
  const ext = vscode.extensions.getExtension("scholay-workbench.scholay-workbench");
  assert.ok(!ext?.isActive, "not activated (VS Code disables it in Restricted Mode)");
  assert.equal(fs.existsSync(path.join(data, "engine.lock")), false, "no engine runs for the data folder");
  assert.equal(fs.existsSync(marker), false, "the folder's own script did not run");
});

export async function run() {
  const failed: string[] = [];
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`  ✔ ${t.name}`);
    } catch (e: any) {
      failed.push(t.name);
      console.log(`  ✖ ${t.name}\n    ${String(e?.stack ?? e).split("\n").join("\n    ")}`);
    }
  }
  console.log(`${tests.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) throw new Error(`${failed.length} integration tests failed: ${failed.join("; ")}`);
}
