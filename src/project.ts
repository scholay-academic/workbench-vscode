/**
 * Which Scholay project this window is: a workspace folder that holds `scholay.project.json` (the file the engine
 * writes when it makes a project), asked of the engine with `projects.at`. The engine decides; this only asks.
 */
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { EngineLink } from "./engine-link";
import { inside } from "./paths";

export type ProjectRow = { id: string; name: string; root: string };

export const projectMarker = "scholay.project.json";

/** The workspace folders that hold a project's marker file, first one first. */
export function candidateRoots(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath).filter((p) => fs.existsSync(path.join(p, projectMarker)));
}

// The system's own resolution: on Windows it also gives the drive letter and every name the case they have on the
// disk, where VS Code's fsPath gives the drive letter in lower case and the engine keeps the folder as it was given.
const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

export class CurrentProject {
  private found: Promise<ProjectRow | null> | null = null;
  row: ProjectRow | null = null;
  private changed = new vscode.EventEmitter<ProjectRow | null>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly link: EngineLink) {}

  /** The project, asked of the engine once, again after `reset`. */
  get(): Promise<ProjectRow | null> {
    this.found ??= this.resolve().catch((e) => {
      this.found = null;
      throw e;
    });
    return this.found;
  }

  async id() {
    return (await this.get())?.id ?? null;
  }

  reset() {
    this.found = null;
  }

  private async resolve(): Promise<ProjectRow | null> {
    for (const root of candidateRoots()) {
      // The engine keeps a project's folder as it was given; a folder reached through a link is asked both ways.
      for (const r of [...new Set([root, real(root)])]) {
        const p = await this.link.call<ProjectRow | null>("projects.at", { root: r });
        if (p) {
          const was = this.row?.id;
          this.row = p;
          if (was !== p.id) this.changed.fire(p);
          return p;
        }
      }
    }
    this.row = null;
    this.changed.fire(null);
    return null;
  }

  /** The absolute path of a project file named as the engine names it (relative, with forward slashes). */
  file(rel: string) {
    return this.row ? path.join(this.row.root, ...rel.split("/")) : null;
  }

  /**
   * The absolute path of a project file named as the engine names it, for VS Code's editor: null when the name leads
   * out of the project (judged on the path as written, `./paths.ts`).
   */
  inProject(rel: string) {
    const f = this.file(rel);
    return f && this.row && inside(this.row.root, f) ? f : null;
  }

  /** The project-relative path of a file, if it lies in the project. */
  relative(file: string): string | null {
    if (!this.row) return null;
    for (const root of new Set([this.row.root, real(this.row.root)]))
      for (const f of new Set([file, real(file)])) {
        const rel = path.relative(root, f);
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
      }
    return null;
  }
}
