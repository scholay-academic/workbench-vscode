import { test } from "node:test";
import assert from "node:assert/strict";
import { setLanguage, t, tError, tc } from "../../src/i18n";

test("English is the key; Chinese and Japanese come from the catalogues, the extension's own first", () => {
  setLanguage("en");
  assert.equal(t("Keep as a version"), "Keep as a version");
  setLanguage("zh-cn");
  assert.equal(t("Keep as a version"), "保留为一个版本");
  assert.equal(t("Show the log"), "查看日志");
  setLanguage("ja");
  assert.equal(t("No record has the key @{key}", { key: "smith2020" }), "キー @smith2020 を持つ記録はありません");
  assert.equal(t("A sentence no catalogue has"), "A sentence no catalogue has");
  setLanguage("en");
});

test("numbers are written for the locale, counts pick their noun, and an engine error is filled from its detail", () => {
  setLanguage("en");
  assert.equal(t("{count} words", { count: 12345 }), "12,345 words");
  assert.equal(tc(1, "{count} work", "{count} works"), "1 work");
  const e = Object.assign(new Error("The genre has no kind {kind}"), { detail: { kind: "design" } });
  assert.equal(tError(e), "The genre has no kind design");
});

test("times are written in the interface's language, not the system's", async () => {
  const { dateTime } = await import("../../src/i18n");
  const at = Date.UTC(2026, 11, 9, 10, 30);
  setLanguage("zh-cn");
  assert.equal(dateTime(at), new Date(at).toLocaleString("zh-CN"));
  setLanguage("ja");
  assert.equal(dateTime(at), new Date(at).toLocaleString("ja-JP"));
  setLanguage("en");
  assert.equal(dateTime(at), new Date(at).toLocaleString("en-US"));
});
