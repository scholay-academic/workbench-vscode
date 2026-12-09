/**
 * The panel (workbench-web, `@scholay-workbench/panel`) in a webview: Library, Citations, Output, Assistant and the
 * panel's other pages, loaded from the extension's own files (`vendor/panel/dist/webview/`), never from the served
 * door's address. What the panel needs it asks over `postMessage` (the panel's docs/embedding.md, "In a VS Code
 * webview"):
 *
 * - `door`: the served door's address and session token. The token goes to the page only in this answer, never in
 *   an address or the page's HTML. The door must take the webview's origin (`vscode-webview://<id>`), which VS Code
 *   does not tell the extension; the page reports it, the extension checks its form, and adds it to a door the
 *   extension opened (`engine.serve` with `origins`), at most one origin kept and at most one restart of the door
 *   per page the extension set.
 * - `host/<name>`: the engine's host requests to the panel's connection, answered with VS Code's own dialogs.
 *
 * The engine has no operation yet that tells a host which host requests wait on a connection, so the extension
 * cannot check that a `host/<name>` message answers a request the engine really sent (embedding.md, "What the host
 * should check"). Until it can, `open` and `reveal` from the panel are refused outside the data folder, the library
 * folder and the projects' folders, and `open` is refused for a folder and for a file that is a program; `openVault`
 * is refused. The dialogs (pick files, pick a save path, confirm) are the person's to answer.
 *
 * The panel's page holds no rule and neither does this: every decision is the engine's.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { HostHandlers } from "@scholay-workbench/protocol";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import { hostFunctions, opener } from "./host";
import { locale, t, tError } from "./i18n";
import { inside, isProgram, panelHtml, panelRoute, webviewOrigin, type PanelPage } from "./panel-page";

export type { PanelPage };

export const panelViewType = "scholay.panel";
const tag = "panel/1";
const hostNames = ["pickFiles", "pickSavePath", "confirm", "open", "reveal", "openVault"] as const;


type ServedState = { listening: boolean; url?: string; port?: number; origins?: string[] };
type ServeFile = { pid: number; port: number; url: string; token: string; startedAt: number };
/** What the extension keeps (globalState) of the door it opened: which door it is, and the webview origin it added. */
type Kept = { dataDir: string; pid?: number; startedAt?: number; origin?: string };

const keptKey = "scholay.panel.door";

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

export class PanelView implements vscode.Disposable {
  private panel: vscode.WebviewPanel | null = null;
  private port = 0;
  private route = panelRoute("project", null);
  /** The page set last: whether it may restart the door once, and whether it has. A page set after a restart may not. */
  private load = { n: 0, mayRestart: true, restarted: false };
  private readonly dialogs: HostHandlers = hostFunctions();
  private subs: vscode.Disposable[] = [];
  /** What happened, newest last: read by the integration tests and nothing else. */
  readonly trace: string[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly link: EngineLink,
    private readonly project: CurrentProject,
  ) {
    // An engine that restarted has a door of its own, if any, at another port: the page is set again.
    this.subs.push(link.onConnected(() => void (this.panel ? this.reload(true).catch((e) => this.fail(e)) : undefined)));
  }

  get webview() {
    return this.panel?.webview ?? null;
  }

  private get root() {
    return vscode.Uri.joinPath(this.context.extensionUri, "vendor", "panel", "dist", "webview");
  }

  private kept(): Kept | null {
    const k = this.context.globalState.get<Kept>(keptKey);
    return k && k.dataDir === this.link.dataDir ? k : null;
  }

  private async keep(k: Partial<Kept>) {
    await this.context.globalState.update(keptKey, { ...(this.kept() ?? {}), ...k, dataDir: this.link.dataDir });
  }

  private serveFile(): ServeFile | null {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.link.dataDir, "serve.json"), "utf8")) as ServeFile;
    } catch {
      return null;
    }
  }

  /** Whether the door that listens is the one this extension opened (its serve.json names the same process and start). */
  private ours(file = this.serveFile()) {
    const k = this.kept();
    return !!file && !!k && k.pid === file.pid && k.startedAt === file.startedAt;
  }

  /** Open the served door with these origins (at this port when given), and remember it as this extension's. */
  private async openDoor(origins: string[], port?: number): Promise<ServedState> {
    let state: ServedState;
    try {
      state = await this.link.call<ServedState>("engine.serve", { origins, ...(port ? { port } : {}) });
    } catch (e) {
      if (!port) throw e;
      // The port was taken meanwhile: any other one.
      state = await this.link.call<ServedState>("engine.serve", { origins });
    }
    const file = this.serveFile();
    if (!file || file.port !== state.port) throw new Error(t("The served door did not say where it listens"));
    await this.keep({ pid: file.pid, startedAt: file.startedAt });
    this.trace.push(`serve ${state.port} ${origins.join(" ")}`.trim());
    return state;
  }

  /** The door, opened if none listens (with the origin kept from the last time, so the page need not restart it). */
  private async ensureDoor(): Promise<ServedState> {
    const state = await this.link.call<ServedState>("engine.serveState");
    if (state.listening && state.port) return state;
    const origin = this.kept()?.origin;
    return this.openDoor(origin ? [origin] : []);
  }

  /** Show the panel at a page of the current project. */
  async show(page: PanelPage) {
    let projectId: string | null = null;
    try {
      projectId = await this.project.id();
    } catch (e) {
      if (page !== "library") return this.fail(e);
    }
    if (page !== "library" && !projectId) {
      void vscode.window.showWarningMessage(t("This folder is not a Scholay project the engine knows."));
      return;
    }
    this.route = panelRoute(page, projectId);
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(panelViewType, t("Scholay Workbench"), vscode.ViewColumn.Active, {
        enableScripts: true,
        enableCommandUris: false,
        enableForms: false,
        localResourceRoots: [this.root],
        retainContextWhenHidden: true,
      });
      this.panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, "media", "scholay.svg");
      const panel = this.panel;
      panel.webview.onDidReceiveMessage((m) => void this.receive(panel, m));
      panel.onDidDispose(() => void this.closed(panel));
    } else this.panel.reveal();
    try {
      await this.reload(true);
    } catch (e) {
      this.fail(e);
    }
  }

  private fail(e: unknown) {
    void vscode.window.showErrorMessage(t("The panel could not be opened: {reason}", { reason: tError(e) }));
  }

  /** Set the page again: at the door's port, with a fresh nonce, at the route asked last. */
  private async reload(mayRestart: boolean) {
    const panel = this.panel;
    if (!panel) return;
    const state = await this.ensureDoor();
    this.port = state.port!;
    this.load = { n: this.load.n + 1, mayRestart, restarted: false };
    panel.webview.html = panelHtml({
      base: panel.webview.asWebviewUri(this.root).toString() + "/",
      cspSource: panel.webview.cspSource,
      nonce: randomBytes(18).toString("base64url"),
      port: this.port,
      lang: locale(),
      route: this.route,
    });
    this.trace.push(`page ${this.load.n} ${this.port} ${this.route}`);
  }

  /** The panel was closed: a door this extension opened is closed too, so the engine may stop when idle. */
  private async closed(panel: vscode.WebviewPanel) {
    if (this.panel !== panel) return;
    this.panel = null;
    if (!this.link.connected || !this.ours()) return;
    try {
      await this.link.call("engine.serveStop");
      this.trace.push("serveStop");
    } catch {
      // The engine went away: its door with it.
    }
  }

  private post(panel: vscode.WebviewPanel, m: Record<string, unknown>) {
    if (this.panel !== panel) return;
    void panel.webview.postMessage({ scholay: tag, ...m });
  }

  private async receive(panel: vscode.WebviewPanel, data: unknown) {
    const m = data as { scholay?: unknown; id?: unknown; method?: unknown; params?: unknown; request?: unknown };
    if (!m || typeof m !== "object" || m.scholay !== tag || typeof m.id !== "number" || typeof m.method !== "string") return;
    const id = m.id;
    try {
      let result: unknown;
      if (m.method === "door") result = await this.door((m.params as { origin?: unknown } | undefined)?.origin);
      else if (m.method.startsWith("host/")) result = await this.host(m.method.slice(5), m.params, m.request);
      else throw new Error(t("The panel asked for something the extension does not give: {what}", { what: m.method }));
      this.post(panel, { id, result: result === undefined ? null : result });
    } catch (e) {
      this.trace.push(`refused ${m.method}: ${e instanceof Error ? e.message : String(e)}`);
      this.post(panel, { id, error: { message: tError(e) } });
    }
  }

  /** The door's address and token for the page, after the door is made to take the page's origin. */
  private async door(origin: unknown) {
    if (typeof origin !== "string" || !webviewOrigin.test(origin)) throw new Error(t("The panel did not give a webview's origin"));
    let state = await this.link.call<ServedState>("engine.serveState");
    const load = this.load;
    if (!state.listening) state = await this.openDoor([origin]);
    else if (!(state.origins ?? []).includes(origin)) {
      if (!this.ours()) throw new Error(t("The engine's served door was opened by another program and does not take this window. Close it there and open the panel again."));
      if (!load.mayRestart || load.restarted) throw new Error(t("The served door was opened again once for this page already; open the panel again."));
      load.restarted = true;
      const keptOrigin = this.kept()?.origin;
      // One origin per view type: the one kept is replaced, not added to.
      const origins = [...(state.origins ?? []).filter((o) => o !== keptOrigin), origin];
      await this.link.call("engine.serveStop");
      this.trace.push("serveStop");
      state = await this.openDoor(origins, state.port);
    }
    await this.keep({ origin });
    if (state.port !== this.port) {
      // The policy of the page names the old port: the page is set again, and its next `door` is answered.
      await this.reload(false);
      throw new Error(t("The served door moved; the panel loads again"));
    }
    const file = this.serveFile();
    if (!file || file.port !== state.port || !file.token) throw new Error(t("The served door did not say where it listens"));
    this.trace.push(`door ${origin}`);
    return { rpc: `ws://127.0.0.1:${file.port}/rpc`, http: `http://127.0.0.1:${file.port}/`, token: file.token };
  }

  /** The folders a path the panel asks to open or reveal must lie in: the data folder, the library's and the projects'. */
  private async allowedRoots() {
    const info = await this.link.call<{ dataDir: string; libraryRoot: string }>("engine.info");
    const projects = await this.link.call<{ root: string }[]>("projects.list");
    const roots = [this.link.dataDir, info.dataDir, info.libraryRoot, ...projects.map((p) => p.root)];
    return [...new Set(roots.filter(Boolean).map((r) => real(r)).filter((r): r is string => !!r))];
  }

  private async checkedPath(p: unknown, forOpen: boolean) {
    const given = (p as { path?: unknown } | undefined)?.path;
    if (typeof given !== "string" || !path.isAbsolute(given)) throw new Error(t("The panel did not name a file"));
    const file = real(given);
    if (!file) throw new Error(t("The file is not there: {path}", { path: given }));
    const roots = await this.allowedRoots();
    if (!roots.some((r) => inside(file, r))) throw new Error(t("The panel may open only files in Scholay's data folder, the library or a project: {path}", { path: given }));
    if (forOpen) {
      const st = fs.statSync(file);
      if (!st.isFile() || isProgram(file) || (process.platform !== "win32" && (st.mode & 0o111) !== 0))
        throw new Error(t("The panel may not open a folder or a program: {path}", { path: given }));
    }
    return file;
  }

  /** One of the engine's host requests, carried from the panel. */
  private async host(name: string, params: unknown, request: unknown) {
    if (!(hostNames as readonly string[]).includes(name)) throw new Error(t("The panel asked for something the extension does not give: {what}", { what: name }));
    const r = request as { id?: unknown; name?: unknown; connection?: unknown } | undefined;
    if (!r || r.name !== name || r.id === null || r.id === undefined || typeof r.connection !== "string" || !r.connection)
      throw new Error(t("The panel did not say which request of the engine's this answers"));
    this.trace.push(`host ${name}`);
    switch (name) {
      case "pickFiles":
        return this.dialogs.pickFiles!((params ?? {}) as never);
      case "pickSavePath":
        return this.dialogs.pickSavePath!((params ?? {}) as never);
      case "confirm": {
        const c = (params ?? {}) as { message?: unknown };
        if (typeof c.message !== "string") throw new Error(t("The panel did not give the question"));
        return this.dialogs.confirm!(c as never);
      }
      case "open": {
        const file = await this.checkedPath(params, true);
        opener.asked.push({ fn: "open", path: file });
        await opener.open(file);
        return true;
      }
      case "reveal": {
        const file = await this.checkedPath(params, false);
        opener.asked.push({ fn: "reveal", path: file });
        await opener.reveal(file);
        return true;
      }
      default:
        throw new Error(t("VS Code does not open Obsidian vaults"));
    }
  }

  dispose() {
    for (const s of this.subs) s.dispose();
    this.panel?.dispose();
  }
}
