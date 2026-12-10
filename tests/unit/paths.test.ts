import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { inside } from "../../src/paths";

test("a path is in a folder only as written: no way out by .., and the folder itself is not a file in it", () => {
  const root = path.join(path.sep, "work", "Thesis");
  assert.equal(inside(root, path.join(root, "chapters", "one.md")), true);
  assert.equal(inside(root, path.join(root, "..doc.md")), true);
  assert.equal(inside(root, path.join(root, "chapters", "..", "..", "Other", "one.md")), false);
  assert.equal(inside(root, path.join(path.sep, "work", "Thesis2", "one.md")), false);
  assert.equal(inside(root, root), false);
  assert.equal(inside(root, path.join(path.sep, "etc", "passwd")), false);
});
