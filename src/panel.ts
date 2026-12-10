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
 * Before the extension shows a dialog or opens anything for the panel, it asks the engine whether that host request
 * waits on the panel's connection (`host.pending`, over the extension's own door-1 connection, with the connection
 * and the key the page passes), and carries out the engine's params, never the page's. `openVault` is refused.
 *
 * The panel's page holds no rule and neither does this: every decision is the engine's. A path to open or show is
 * checked once more with the protocol's rule immediately before it is opened (`./open-check.ts`), and only the path
 * that check answers is opened.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import * as vscode from "vscode";
import type { HostHandlers } from "@scholay-workbench/protocol";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import { hostFunctions, openChecked } from "./host";
import { locale, t, tError } from "./i18n";
import { panelHtml, panelRoute, webviewOrigin, type PanelPage } from "./panel-page";

export type { PanelPage };

export const panelViewType = "scholay.panel";
const tag = "panel/1";
const hostNames = ["pickFiles", "pickSavePath", "confirm", "open", "reveal", "openVault"] as const;


/** A host request the engine says waits on a connection (`host.pending`). */
type Pending = { id: string; name: string; params: Record<string, unknown>; connection: string; sentAt: number };
type ServedState = { listening: boolean; url?: string; port?: number; origins?: string[] };
type ServeFile = { pid: number; port: number; url: string; token: string; startedAt: number };
/** What the extension keeps (globalState) of the door it opened: which door it is, and the webview origin it added. */
type Kept = { dataDir: string; pid?: number; startedAt?: number; origin?: string };

const keptKey = "scholay.panel.door";

export class PanelView implements vscode.Disposable {
  private panel: vscode.WebviewPanel | null = null;
  private port = 0;
  private route = panelRoute("project", null);
  /** The page set last: whether it may restart the door once, and whether it has. A page set after a restart may not. */
  private load = { n: 0, mayRestart: true, restarted: false };
  private readonly dialogs: HostHandlers = hostFunctions();
  /**
   * The host requests carried out, by connection and id, kept until the engine no longer lists them on that
   * connection, and dropped when the page is set again or the panel is closed: the page's connection then ends, and
   * the engine ends what waited on it.
   */
  private readonly carried = new Set<string>();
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

  /**
   * What this window last kept, held in memory as well. In VS Code 1.150 a value kept in globalState during the session
   * was seen read back as the one kept before it (the door opened again for the webview's origin was then taken for
   * another program's, and closing the panel left it open). The stored copy is read only when this window has kept
   * nothing yet, as after a restart.
   */
  private keptHere: Kept | null = null;

  private kept(): Kept | null {
    const k = this.keptHere ?? this.context.globalState.get<Kept>(keptKey);
    return k && k.dataDir === this.link.dataDir ? k : null;
  }

  private async keep(k: Partial<Kept>) {
    const next = { ...(this.kept() ?? {}), ...k, dataDir: this.link.dataDir } as Kept;
    this.keptHere = next;
    await this.context.globalState.update(keptKey, next);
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
    this.carried.clear();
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
    this.carried.clear();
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

  /**
   * One of the engine's host requests, carried from the panel. The page's word is taken for nothing but which request
   * it answers (`request`: `{ id, name, connection, key }`). The extension asks the engine over its own connection
   * (`host.pending` with the page's connection and key) which host requests wait there, and carries the call out only
   * when one with that id and name waits, only once, and with the params the engine gave, never the page's: for
   * `open` and `reveal` the path the engine checked. Anything else is refused, and the engine then refuses the
   * operation that asked.
   */
  private async host(name: string, _pageParams: unknown, request: unknown) {
    if (!(hostNames as readonly string[]).includes(name)) throw new Error(t("The panel asked for something the extension does not give: {what}", { what: name }));
    const r = request as { id?: unknown; name?: unknown; connection?: unknown; key?: unknown } | undefined;
    if (!r || r.name !== name || typeof r.id !== "string" || !r.id || typeof r.connection !== "string" || !r.connection || typeof r.key !== "string" || !r.key)
      throw new Error(t("The panel did not say which request of the engine's this answers"));
    let waiting: Pending[];
    try {
      waiting = await this.link.call<Pending[]>("host.pending", { connection: r.connection, key: r.key });
    } catch (e) {
      throw new Error(t("The engine did not confirm that it asked the panel for this: {reason}", { reason: tError(e) }));
    }
    const keyOf = (w: { connection: string; id: string }) => `${w.connection}\n${w.id}`;
    // An id the engine no longer lists on this connection was answered or ended: it is forgotten.
    const listed = new Set(waiting.map(keyOf));
    for (const k of this.carried) if (k.startsWith(`${r.connection}\n`) && !listed.has(k)) this.carried.delete(k);
    const match = waiting.find((w) => w.id === r.id && w.name === name && w.connection === r.connection);
    if (!match) throw new Error(t("The engine is not waiting on the panel for this request: {id}", { id: r.id }));
    if (this.carried.has(keyOf(match))) throw new Error(t("This request of the engine's was carried out already: {id}", { id: r.id }));
    this.carried.add(keyOf(match));
    const params = match.params;
    this.trace.push(`host ${name}`);
    switch (name) {
      case "pickFiles":
        return this.dialogs.pickFiles!(params as never, { id: match.id, name });
      case "pickSavePath":
        return this.dialogs.pickSavePath!(params as never, { id: match.id, name });
      case "confirm": {
        if (typeof params.message !== "string") throw new Error(t("The panel did not give the question"));
        return this.dialogs.confirm!(params as never, { id: match.id, name });
      }
      case "open":
      case "reveal": {
        // The path the engine sent: what its open guard resolved (links followed) and found not to be a program.
        // Never one the page names. It is checked again with the protocol's rule as the very last step, so a file
        // swapped in after the engine's check is refused, and only the path that check answers is opened.
        const file = params.path;
        if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error(t("The panel did not name a file"));
        await openChecked(name, file);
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
