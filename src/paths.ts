/**
 * Whether a path lies in a folder, judged on the path as written (no link followed). For opening a project's own file
 * in VS Code's editor (a chapter from the side bar, the left side of a proposal's difference view): the editor shows
 * text and runs nothing, so the system opener's check (`./open-check.ts`) is not applied there; what is asked is only
 * that the path the engine named is a file of the project, opened under the project's own path.
 */
import path from "node:path";

export function inside(root: string, file: string): boolean {
  const rel = path.relative(root, file);
  if (!rel || path.isAbsolute(rel)) return false;
  return rel.split(path.sep)[0] !== "..";
}
