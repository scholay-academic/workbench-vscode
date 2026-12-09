/**
 * A proposal's changes in VS Code's own difference view: the file as it stands on the left, and on the right the
 * file as the proposal would leave it (`manuscript.preview`), read through a virtual document. Accepting and
 * declining are the engine's operations: `manuscript.accept` and `manuscript.discard` for a proposal of its own,
 * `changes.accept` and `changes.reject` for an assistant turn's change set. Nothing is written by the extension.
 */
import * as vscode from "vscode";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import type { HistoryRow } from "./tree";
import { t, tError } from "./i18n";

export const proposalScheme = "scholay-proposal";

/** The virtual document of one file as a proposal would leave it. */
export function proposalUri(projectId: string, changeId: string, rel: string) {
  return vscode.Uri.from({ scheme: proposalScheme, path: "/" + rel, query: new URLSearchParams({ project: projectId, change: changeId }).toString() });
}

export class ProposalDocuments implements vscode.TextDocumentContentProvider {
  private emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;
  private open = new Set<string>();

  constructor(private readonly link: EngineLink) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const q = new URLSearchParams(uri.query);
    const rel = uri.path.replace(/^\//, "");
    this.open.add(uri.toString());
    try {
      const files = await this.link.call<{ path: string; after: string }[]>("manuscript.preview", { projectId: q.get("project"), changeId: q.get("change"), path: rel });
      return files.find((f) => f.path === rel)?.after ?? "";
    } catch (e) {
      return t("This proposal cannot be shown: {error}", { error: tError(e) });
    }
  }

  /** The engine said the manuscript changed: every open preview is read again. */
  changed() {
    for (const u of this.open) this.emitter.fire(vscode.Uri.parse(u));
  }
}

type ChangeSummary = { id: string; status: string; error?: string };

export class Proposals {
  constructor(
    private readonly link: EngineLink,
    private readonly project: CurrentProject,
    private readonly rows: () => HistoryRow[],
  ) {}

  private row(changeId: string) {
    return this.rows().find((r) => r.changeId === changeId) ?? null;
  }

  /**
   * Show one file of a proposal beside the file as it stands, in VS Code's difference view. As a chapter opened from
   * the side bar, it is shown in the editor, which runs nothing: the path the engine named must be a file of the
   * project (`CurrentProject.inProject`), and the system opener's check is not applied.
   */
  async show(arg: { changeId: string; path: string }) {
    const projectId = await this.project.id();
    const file = this.project.inProject(arg.path);
    if (!projectId) return;
    if (!file) {
      void vscode.window.showErrorMessage(t("VS Code did not open {path}: it is not a file of this project.", { path: arg.path }));
      return;
    }
    const row = this.row(arg.changeId);
    const title = t("{file}: as it stands ↔ as proposed", { file: arg.path.split("/").pop() ?? arg.path });
    const left = vscode.Uri.file(file);
    await vscode.commands.executeCommand("vscode.diff", left, proposalUri(projectId, arg.changeId, arg.path), row?.change?.title ? `${row.change.title} · ${title}` : title, { preview: true });
  }

  private changeIdOf(arg: unknown): string | null {
    if (typeof arg === "string") return arg;
    const a = arg as { data?: HistoryRow; changeId?: string } | undefined;
    return a?.data?.changeId ?? a?.changeId ?? null;
  }

  /** Accept: written as a version by the engine, whole or not at all. Returns what the engine answered. */
  async accept(arg: unknown) {
    const changeId = this.changeIdOf(arg);
    const projectId = await this.project.id();
    if (!changeId || !projectId) return null;
    const turn = !!this.row(changeId)?.change?.turn;
    try {
      if (turn) {
        const r = await this.link.call<{ accepted: string | null; left: string | null }>("changes.accept", { projectId, changeId });
        vscode.window.setStatusBarMessage(`$(check) ${t("Accepted and recorded as a version")}`, 5000);
        return r;
      }
      const r = await this.link.call<ChangeSummary>("manuscript.accept", { projectId, changeId });
      if (r.status === "accepted") vscode.window.setStatusBarMessage(`$(check) ${t("Accepted and recorded as a version")}`, 5000);
      else void vscode.window.showWarningMessage(t("Nothing was written: {why}", { why: t(r.error ?? r.status) }));
      return r;
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
      return null;
    }
  }

  /** Decline: nothing is written. */
  async decline(arg: unknown) {
    const changeId = this.changeIdOf(arg);
    const projectId = await this.project.id();
    if (!changeId || !projectId) return null;
    const turn = !!this.row(changeId)?.change?.turn;
    try {
      const r = turn ? await this.link.call("changes.reject", { projectId, changeId }) : await this.link.call("manuscript.discard", { projectId, changeId });
      vscode.window.setStatusBarMessage(`$(close) ${t("Declined; nothing was written")}`, 5000);
      return r;
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
      return null;
    }
  }
}
