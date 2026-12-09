import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setLanguage } from "../../src/i18n";
import { checkedPath, OpenRefused } from "../../src/open-check";

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-open-check-")));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const refusal = async (file: string) => {
  const e = await checkedPath(file).then(
    () => null,
    (err: unknown) => err,
  );
  assert.ok(e instanceof OpenRefused, `${file} was not refused`);
  return e;
};

test("a plain document is answered with the path it resolves to, links followed", async () => {
  fs.writeFileSync(path.join(dir, "paper.pdf"), "%PDF-1.4\n");
  fs.symlinkSync("paper.pdf", path.join(dir, "latest.pdf"));
  assert.equal(await checkedPath(path.join(dir, "paper.pdf")), path.join(dir, "paper.pdf"));
  assert.equal(await checkedPath(path.join(dir, "latest.pdf")), path.join(dir, "paper.pdf"));
});

test("a program, a link to one, a file marked to run and nothing at all are refused, in the interface's language", async () => {
  fs.writeFileSync(path.join(dir, "run.command"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  fs.symlinkSync("run.command", path.join(dir, "figure.pdf"));
  fs.writeFileSync(path.join(dir, "plot"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    setLanguage("en");
    const link = await refusal(path.join(dir, "figure.pdf"));
    assert.equal(link.check.missing, false);
    assert.deepEqual(!link.check.missing && link.check.reason, { kind: "type", name: "figure.pdf", extension: "command" });
    assert.match(link.message, /^VS Code did not open or show figure\.pdf: .* \.command, which runs a program/);
    setLanguage("zh-cn");
    assert.match((await refusal(path.join(dir, "run.command"))).message, /^VS Code 没有打开或显示 run\.command：.*\.command 类型的文件/);
    setLanguage("ja");
    const marked = await refusal(path.join(dir, "plot"));
    assert.equal(!marked.check.missing && marked.check.reason.kind, "executable");
    assert.match(marked.message, /^VS Code は plot を開くことも表示することもしませんでした/);
    const missing = await refusal(path.join(dir, "gone.pdf"));
    assert.equal(missing.check.missing, true);
    assert.match(missing.message, /開く直前の確認で、そこには何もありませんでした/);
  } finally {
    setLanguage("en");
  }
});
