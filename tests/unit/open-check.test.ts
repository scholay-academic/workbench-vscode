import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setLanguage } from "../../src/i18n";
import { execFileSync } from "node:child_process";
import { checkedPath, OpenRefused, refusalMessage, type Refused } from "../../src/open-check";

const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scholay-open-check-")));

// The script each system runs when it is opened, by the protocol's rule: `.command` on macOS, `.cmd` on Windows, `.sh`
// on Linux. Windows has no execute bit, so a plain file marked to run is a program on macOS and Linux only.
const win = process.platform === "win32";
const ext = win ? "cmd" : process.platform === "darwin" ? "command" : "sh";
const script = `run.${ext}`;
const body = win ? "@echo off\r\nexit 0\r\n" : "#!/bin/sh\nexit 0\n";
const re = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  fs.writeFileSync(path.join(dir, script), body, { mode: 0o755 });
  fs.symlinkSync(script, path.join(dir, "figure.pdf"));
  fs.writeFileSync(path.join(dir, "plot"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  try {
    setLanguage("en");
    const link = await refusal(path.join(dir, "figure.pdf"));
    assert.equal(link.check.missing, false);
    assert.deepEqual(!link.check.missing && link.check.reason, { kind: "type", name: "figure.pdf", extension: ext });
    assert.match(link.message, new RegExp(`^VS Code did not open or show figure\\.pdf: .* \\.${ext}, which runs a program`));
    setLanguage("zh-cn");
    assert.match((await refusal(path.join(dir, script))).message, new RegExp(`^VS Code 没有打开或显示 ${re(script)}：.*\\.${ext} 类型的文件`));
    setLanguage("ja");
    if (win) {
      // Windows has no execute bit: a file with no program's extension is a plain file there, and is opened.
      assert.equal(await checkedPath(path.join(dir, "plot")), path.join(dir, "plot"));
    } else {
      const marked = await refusal(path.join(dir, "plot"));
      assert.equal(!marked.check.missing && marked.check.reason.kind, "executable");
      assert.match(marked.message, /^VS Code は plot を開くことも表示することもしませんでした/);
    }
    const missing = await refusal(path.join(dir, "gone.pdf"));
    assert.equal(missing.check.missing, true);
    assert.match(missing.message, /開く直前の確認で、そこには何もありませんでした/);
  } finally {
    setLanguage("en");
  }
});

test("every reason the protocol gives has its own message, in each language", () => {
  const reasons: Refused[] = [
    { ok: false, missing: false, path: "/x/run.command", reason: { kind: "type", name: "run.command", extension: "command" } },
    { ok: false, missing: false, path: "/x/plot", reason: { kind: "executable", name: "plot" } },
    { ok: false, missing: false, path: "/x/paper.pdf", reason: { kind: "alias", name: "paper.pdf" } },
    { ok: false, missing: false, path: "/x/notes.txt", reason: { kind: "bound", name: "notes.txt" } },
    { ok: false, missing: true, path: "/x/gone.pdf" },
  ];
  const expected: Record<string, RegExp[]> = {
    en: [/^VS Code did not open or show run\.command: .*type \.command, which runs a program/, /^VS Code did not open or show plot: .*marked as a program that can run/, /^VS Code did not open or show paper\.pdf: .*a Finder alias/, /^VS Code did not open or show notes\.txt: .*an application chosen for this one file/, /^VS Code did not open \/x\/gone\.pdf: there was nothing there/],
    "zh-cn": [/^VS Code 没有打开或显示 run\.command：.*\.command 类型的文件/, /^VS Code 没有打开或显示 plot：.*可运行的程序/, /^VS Code 没有打开或显示 paper\.pdf：.*访达替身/, /^VS Code 没有打开或显示 notes\.txt：.*专为这一个文件选定的应用程序/, /^VS Code 没有打开 \/x\/gone\.pdf：.*什么都没有/],
    ja: [/^VS Code は run\.command を.*\.command 形式のファイル/, /^VS Code は plot を.*実行できるプログラムとして印/, /^VS Code は paper\.pdf を.*Finder のエイリアス/, /^VS Code は notes\.txt を.*このファイルだけに選ばれたアプリケーション/, /^VS Code は \/x\/gone\.pdf を開きませんでした：.*何もありませんでした/],
  };
  try {
    for (const [language, patterns] of Object.entries(expected)) {
      setLanguage(language);
      const messages = reasons.map(refusalMessage);
      messages.forEach((m, i) => assert.match(m, patterns[i], `${language}: ${m}`));
      assert.equal(new Set(messages).size, messages.length, `${language}: two reasons share a message`);
    }
  } finally {
    setLanguage("en");
  }
});

test("a reason this build does not know is named as unknown, not as another reason", () => {
  const later = { ok: false, missing: false, path: "/x/a", reason: { kind: "later", name: "a" } } as unknown as Refused;
  const m = refusalMessage(later);
  assert.match(m, /^VS Code did not open or show a: .*may run a program when it is opened \(later\)/);
  assert.doesNotMatch(m, /marked as a program/);
});

test("on macOS, a Finder alias and a file bound to its own application are refused with their own reasons", { skip: process.platform !== "darwin" && "macOS only" }, async () => {
  // A Finder alias today holds bookmark data; a per-file Open With binding is an extended attribute.
  fs.writeFileSync(path.join(dir, "alias.pdf"), Buffer.concat([Buffer.from("book\0\0\0\0mark", "latin1"), Buffer.alloc(64)]));
  fs.writeFileSync(path.join(dir, "bound.pdf"), "%PDF-1.4\n");
  execFileSync("/usr/bin/xattr", ["-w", "com.apple.LaunchServices.OpenWith", "bplist00", path.join(dir, "bound.pdf")]);
  try {
    for (const language of ["en", "zh-cn", "ja"]) {
      setLanguage(language);
      const alias = await refusal(path.join(dir, "alias.pdf"));
      assert.deepEqual(!alias.check.missing && alias.check.reason, { kind: "alias", name: "alias.pdf" });
      assert.equal(alias.message, refusalMessage(alias.check));
      const bound = await refusal(path.join(dir, "bound.pdf"));
      assert.deepEqual(!bound.check.missing && bound.check.reason, { kind: "bound", name: "bound.pdf" });
      assert.equal(bound.message, refusalMessage(bound.check));
    }
    setLanguage("zh-cn");
    assert.match((await refusal(path.join(dir, "alias.pdf"))).message, /访达替身/);
    setLanguage("ja");
    assert.match((await refusal(path.join(dir, "bound.pdf"))).message, /このファイルだけに選ばれたアプリケーション/);
  } finally {
    setLanguage("en");
  }
});
