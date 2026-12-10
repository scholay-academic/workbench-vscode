/**
 * Scholay Workbench in VS Code: a shell over the engine. When a workspace folder is a Scholay project, the extension
 * starts or attaches to the one engine for the data folder set in its settings, shows the project's state in the
 * side bar, takes a save in through the engine, offers citation keys from the library, shows proposals in the
 * difference view, builds outputs, and shows the panel's pages (library, citations, outputs, assistant) in a webview. Every rule is the engine's; this calls its named operations.
 */
import path from "node:path";
import * as vscode from "vscode";
import { EngineLink, type LinkSettings } from "./engine-link";
import { hostFunctions, opener } from "./host";
import { CurrentProject } from "./project";
import { ProjectTree } from "./tree";
import { Writing } from "./writing";
import { ProposalDocuments, Proposals, proposalScheme } from "./proposals";
import { Citations } from "./citations";
import { Builds } from "./builds";
import { PanelView, type PanelPage } from "./panel";
import { setLanguage, t, tError } from "./i18n";

export type Api = {
  link: EngineLink;
  project: CurrentProject;
  tree: ProjectTree;
  writing: Writing;
  citations: Citations;
  builds: Builds;
  panel: PanelView;
  /** Read by the integration tests only. */
  opener: typeof opener;
  /** Everything read again; resolves once the side bar's data is in. */
  refresh(): Promise<void>;
};

const settings = (): LinkSettings => {
  const c = vscode.workspace.getConfiguration("scholay");
  return { dataFolder: c.get<string>("dataFolder", ""), enginePath: c.get<string>("enginePath", ""), nodePath: c.get<string>("nodePath", "") };
};

let current: EngineLink | null = null;

export async function activate(context: vscode.ExtensionContext): Promise<Api> {
  setLanguage(vscode.env.language);
  const link = new EngineLink(settings, hostFunctions(), "vscode", () => path.join(context.logUri.fsPath, "engine.log"));
  current = link;
  const project = new CurrentProject(link);
  const tree = new ProjectTree(link, project);
  const writing = new Writing(link, project);
  const citations = new Citations(link, project);
  const builds = new Builds(link, project);
  const previews = new ProposalDocuments(link);
  const panel = new PanelView(context, link, project);
  const proposals = new Proposals(link, project, () => tree.last.history ?? []);

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = "scholay.refresh";
  const showStatus = () => {
    status.text = link.connected ? `$(book) ${project.row?.name ?? "Scholay"}` : `$(debug-disconnect) Scholay`;
    status.tooltip = link.connected ? t("Scholay engine: {folder}", { folder: link.dataDir }) : link.lastError ? tError(new Error(link.lastError)) : t("Not connected to the engine");
    status.show();
  };

  const view = vscode.window.createTreeView("scholay.project", { treeDataProvider: tree, showCollapseAll: true });

  let pending: NodeJS.Timeout | null = null;
  const refresh = async () => {
    tree.refresh();
    await Promise.all([tree.read(), citations.refresh()]);
    previews.changed();
    showStatus();
  };
  const later = () => {
    if (pending) clearTimeout(pending);
    pending = setTimeout(() => {
      pending = null;
      void refresh();
    }, 200);
  };

  context.subscriptions.push(
    status,
    view,
    writing,
    citations,
    builds,
    panel,
    { dispose: () => link.close() },
    vscode.workspace.registerTextDocumentContentProvider(proposalScheme, previews),
    link.onEvent((e) => {
      const mine = (id: string) => !project.row || id === project.row.id;
      if ((e.type === "manuscript/changed" || e.type === "outputs/changed" || e.type === "project/changed") && mine(e.projectId)) later();
      else if (e.type === "library/changed" || e.type === "projects/changed") later();
    }),
    link.onConnected(() => {
      // An engine that restarted is asked again which project this is.
      project.reset();
      showStatus();
    }),
    link.onClosed(() => showStatus()),
    project.onDidChange((p) => void vscode.commands.executeCommand("setContext", "scholay.isProject", !!p)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("scholay.dataFolder") || e.affectsConfiguration("scholay.enginePath")) {
        link.close();
        project.reset();
        later();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      project.reset();
      later();
    }),
  );

  const selector: vscode.DocumentSelector = [
    { scheme: "file", language: "markdown" },
    { scheme: "file", language: "latex" },
    { scheme: "file", language: "tex" },
  ];
  context.subscriptions.push(
    vscode.languages.registerCompletionItemProvider(selector, citations, "@", "{", ","),
    vscode.languages.registerHoverProvider(selector, citations),
  );

  const command = (id: string, fn: (...args: any[]) => unknown) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));
  command("scholay.refresh", () => refresh());
  command("scholay.recordVersion", () => writing.record(true));
  command("scholay.build", (arg?: unknown) => builds.build(arg));
  command("scholay.openOutput", (arg) => builds.open(arg));
  command("scholay.revealOutput", (arg) => builds.reveal(arg));
  // A chapter the engine lists, opened in VS Code's editor. The editor shows text and runs nothing, so the system
  // opener's check (`./open-check.ts`) is not applied: a chapter on a volume that marks every file executable, or with
  // its own Open With binding, still opens. What is checked is that the path is a file of the project; it is opened
  // under the project's own path (a link is not resolved), so the citation marks, the proposal's difference view and
  // the project's context all name the same document.
  command("scholay.openFile", async (file: unknown) => {
    if (typeof file !== "string" || !path.isAbsolute(file)) return false;
    const rel = project.relative(file);
    const target = rel === null ? null : project.inProject(rel);
    if (!target) {
      void vscode.window.showErrorMessage(t("VS Code did not open {path}: it is not a file of this project.", { path: file }));
      return false;
    }
    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(target));
    return true;
  });
  command("scholay.showChange", (arg: { changeId: string; path: string } | { data?: { changeId: string; path: string } }) =>
    proposals.show("changeId" in arg ? arg : arg.data!),
  );
  command("scholay.acceptChange", (arg) => proposals.accept(arg));
  command("scholay.declineChange", (arg) => proposals.decline(arg));
  command("scholay.keepHeld", async (arg: { data?: { id: string } } | string) => {
    const id = typeof arg === "string" ? arg : arg?.data?.id;
    const projectId = await project.id();
    if (id && projectId) await writing.keep(projectId, id);
  });
  command("scholay.undoHeld", async (arg: { data?: { id: string } } | string) => {
    const id = typeof arg === "string" ? arg : arg?.data?.id;
    const projectId = await project.id();
    if (id && projectId) await writing.undo(projectId, id);
  });
  const pages: [string, PanelPage][] = [
    ["scholay.openPanel", "project"],
    ["scholay.openLibrary", "library"],
    ["scholay.openCitations", "citations"],
    ["scholay.openOutputs", "output"],
    ["scholay.openAssistant", "assistant"],
  ];
  for (const [id, page] of pages) command(id, () => panel.show(page));
  command("scholay.checkCitations", async () => {
    await citations.refresh();
    await vscode.commands.executeCommand("workbench.actions.view.problems");
  });

  // Connect now: the engine is started or attached to, the project found, and what was written while Scholay was
  // away taken in, as the Obsidian plugin does when a project's vault opens.
  const ready = (async () => {
    try {
      const p = await project.get();
      await vscode.commands.executeCommand("setContext", "scholay.isProject", !!p);
      if (p) await writing.record(false);
    } catch (e) {
      void vscode.window.showErrorMessage(t("The engine could not be reached: {reason}", { reason: tError(e) }));
    }
    await refresh();
  })();
  await ready;

  return { link, project, tree, writing, citations, builds, panel, opener, refresh };
}

export function deactivate() {
  current?.close();
  current = null;
}
