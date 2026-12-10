import { test } from "node:test";
import assert from "node:assert/strict";
import { lineCharOf, typedKey } from "../../src/text";

test("a key being typed in Markdown is found after [@ and after ; @", () => {
  assert.deepEqual(typedKey("See [@smi"), { query: "smi", start: 6 });
  assert.deepEqual(typedKey("See [@a, p. 3; @"), { query: "", start: 16 });
  assert.deepEqual(typedKey("See [-@sm"), { query: "sm", start: 7 });
  assert.equal(typedKey("mail me at a@b"), null);
  assert.equal(typedKey("[@done] and"), null);
});

test("a key being typed in LaTeX is found in \\cite{ and after a comma", () => {
  assert.deepEqual(typedKey("as \\cite{smi"), { query: "smi", start: 9 });
  assert.deepEqual(typedKey("\\parencite[p. 3]{a, b"), { query: "b", start: 20 });
  assert.deepEqual(typedKey("\\textcite*{"), { query: "", start: 11 });
  assert.equal(typedKey("\\cite{a} then"), null);
});

test("offsets become a line and a character, counted in UTF-16 units as the engine counts them", () => {
  const text = "# 标题\n\nSome [@a] 文 [@b].\n";
  const at = lineCharOf(text);
  assert.deepEqual(at(0), { line: 0, character: 0 });
  assert.deepEqual(at(text.indexOf("[@a]")), { line: 2, character: 5 });
  assert.deepEqual(at(text.indexOf("[@b]")), { line: 2, character: 12 });
  assert.deepEqual(at(text.length), { line: 3, character: 0 });
});
