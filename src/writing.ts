/**
 * A person's own writing, saved in VS Code's editor, taken in by the engine. VS Code writes the file, as any editor
 * does; the extension then asks the engine for a fixed point (`manuscript.record`). The engine's gate decides what
 * the save was: a chapter written by hand becomes a version; a change made while a job runs, or to a protected
 * file, is held until the person keeps it (`gate.keep`) or undoes it (`gate.undo`). The extension writes no record.
 *
 * Only a save the person makes (Save, Save All) is followed by a fixed point. A save made by VS Code's auto save
 * (after a delay, on a change of focus or window) is not: each pause in typing would otherwise be a version. What it
 * wrote is taken in at the person's next save of their own, by *Record a version now*, or when the project next opens.
 *
 * Why `manuscript.record` and not `manuscript.write`: both record the person's own writing (`acceptedVia: hand`).
 * `manuscript.write` is for a shell whose editor holds the text and hands it to the engine to write, against the
 * version it opened. Here VS Code writes the chapter file itself, as a person's editor does in the vault, so the
 * writing is already in the folder when the extension hears of the save; `manuscript.write` would first take it in
 * by the same fixed point and then find nothing left to write. The fixed point is the operation that records it, and
 * it also holds a save made during a job or to a protected file for the person to decide, where a write is refused.
 */
import * as vscode from "vscode";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import type { HeldRow } from "./tree";
import { t, tError } from "./i18n";

export type RecordResult = { adopted: { id: string } | null; held: HeldRow[]; waiting: HeldRow[] };

export class Writing implements vscode.Disposable {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<RecordResult | null> | null = null;
  private again = false;
  private subs: vscode.Disposable[] = [];
  /** Why each document is being saved, as VS Code said just before the save. */
  private reasons = new Map<string, vscode.TextDocumentSaveReason>();
  /** The last fixed point's answer: read by the tests. */
  last: RecordResult | null = null;
  private recorded = new vscode.EventEmitter<RecordResult>();
  readonly onDidRecord = this.recorded.event;

  constructor(
    private readonly link: EngineLink,
    private readonly project: CurrentProject,
  ) {
    this.subs.push(
      vscode.workspace.onWillSaveTextDocument((e) => this.reasons.set(e.document.uri.toString(), e.reason)),
      vscode.workspace.onDidSaveTextDocument((doc) => this.saved(doc)),
    );
  }

  private saved(doc: vscode.TextDocument) {
    const reason = this.reasons.get(doc.uri.toString());
    this.reasons.delete(doc.uri.toString());
    if (doc.uri.scheme !== "file") return;
    // A save VS Code made by itself is not a point the person chose. A save whose reason was not told is taken as theirs.
    if (reason === vscode.TextDocumentSaveReason.AfterDelay || reason === vscode.TextDocumentSaveReason.FocusOut) return;
    if (!vscode.workspace.getConfiguration("scholay").get<boolean>("recordOnSave", true)) return;
    const rel = this.project.relative(doc.uri.fsPath);
    // Scholay's own folders are the engine's; a save there is not writing.
    if (!rel || rel.startsWith(".scholay/") || rel.startsWith(".obsidian/") || rel.startsWith(".vscode/")) return;
    // Several files saved at once (Save All) make one fixed point.
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.record(false);
    }, 300);
  }

  /** A fixed point now. `tell`: say so even when nothing changed (the command), not only when something did (a save). */
  async record(tell: boolean): Promise<RecordResult | null> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.recordOnce(tell).finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.record(false);
      }
    });
    return this.running;
  }

  private async recordOnce(tell: boolean) {
    const projectId = await this.project.id().catch(() => null);
    if (!projectId) {
      if (tell) void vscode.window.showWarningMessage(t("This folder is not a Scholay project the engine knows."));
      return null;
    }
    let r: RecordResult;
    try {
      r = await this.link.call<RecordResult>("manuscript.record", { projectId });
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
      return null;
    }
    this.last = r;
    this.recorded.fire(r);
    if (r.adopted) vscode.window.setStatusBarMessage(`$(history) ${t("Your writing is recorded as a version")}`, 5000);
    else if (!r.held.length && tell) void vscode.window.showInformationMessage(t("Nothing has changed since the last version"));
    for (const h of r.held) void this.askHeld(projectId, h);
    return r;
  }

  /** A held change: the person keeps it as a version or puts the file back; nothing happens until they choose. */
  async askHeld(projectId: string, h: HeldRow) {
    const keep = h.protected ? t("Accept the change") : t("Keep as a version");
    const undo = t("Undo");
    const message = h.protected ? t("A protected file was changed outside Scholay: {path}", { path: h.path }) : t("Changed outside Scholay while a job ran: {path}", { path: h.path });
    const choice = await vscode.window.showWarningMessage(message, ...(h.protected ? [keep] : [keep, undo]));
    if (choice === keep) await this.keep(projectId, h.id);
    else if (choice === undo) await this.undo(projectId, h.id);
  }

  async keep(projectId: string, heldId: string) {
    try {
      await this.link.call("gate.keep", { projectId, heldId });
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
    }
  }

  async undo(projectId: string, heldId: string) {
    try {
      const r = await this.link.call<{ path: string; savedAs: string }>("gate.undo", { projectId, heldId });
      void vscode.window.showInformationMessage(t("The file is put back as it was recorded; the other text is kept at {path}", { path: r.savedAs }));
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
    }
  }

  dispose() {
    if (this.timer) clearTimeout(this.timer);
    for (const s of this.subs) s.dispose();
    this.recorded.dispose();
  }
}
