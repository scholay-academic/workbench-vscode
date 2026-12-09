/**
 * The webview's page and the checks on what the panel's page sends, with no `vscode` import, so they are tested in
 * plain Node (tests/unit/panel-page.test.ts). The panel itself is `@scholay-workbench/panel`; `panel.ts` shows it.
 */
import path from "node:path";
import { webviewHtml } from "@scholay-workbench/panel/webview-html";

/** The pages the commands open; any other page of the panel is reached from its own side bar. */
export type PanelPage = "project" | "library" | "citations" | "output" | "assistant";

/** The page's origin as VS Code gives a webview: anything else is never added to the door. */
export const webviewOrigin = /^vscode-webview:\/\/[a-z0-9-]+$/;

/** Extensions of files that run as programs when opened with the system's application. */
const programs = new Set(
  [".app", ".command", ".tool", ".sh", ".bash", ".zsh", ".csh", ".fish", ".terminal", ".workflow", ".action", ".scpt", ".scptd", ".applescript", ".pkg", ".mpkg", ".dmg", ".jar", ".exe", ".msi", ".bat", ".cmd", ".com", ".ps1", ".vbs", ".js", ".mjs", ".cjs", ".py", ".pl", ".rb", ".php", ".desktop", ".appimage", ".run", ".bin", ".webloc", ".inetloc", ".url", ".fileloc", ".lnk", ".scr", ".reg"],
);

/** The page's route after `#`, as the panel reads it (`#/<page>?project=<id>`); nothing secret. */
export function panelRoute(page: PanelPage, projectId: string | null) {
  const q = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  return `#/${page}${q}`;
}

/**
 * The one source of `webview.cspSource` the panel's files are loaded from. VS Code gives more than one
 * (`'self' https://*.vscode-cdn.net` in 1.149), and the panel's `webviewHtml` takes exactly one source with no quote
 * or space; `'self'` (the webview's own origin) is not where the files are, so the host source alone is passed, and
 * only when the files' base is under it.
 */
export function resourceSource(cspSource: string, base: string) {
  const hosts = cspSource.trim().split(/\s+/).filter((s) => s && !s.startsWith("'"));
  if (hosts.length !== 1) throw new Error(`not one resource source in ${JSON.stringify(cspSource)}`);
  const m = /^(https?):\/\/(\*\.)?([^/*\s]+)$/.exec(hosts[0]);
  const u = new URL(base);
  const under = !!m && u.protocol === `${m[1]}:` && (m[2] ? u.hostname.endsWith(`.${m[3]}`) : u.hostname === m[3]);
  if (!under) throw new Error(`the panel's files (${u.origin}) are not under ${hosts[0]}`);
  return hosts[0];
}

/**
 * The webview's HTML: the panel's own page (`webviewHtml`), with one nonced script of the extension's that runs before
 * the panel's. It does three things the panel's webview build does not yet do for itself in VS Code (1.149):
 *
 * 1. It sets the route the command asked for (`#/<page>?project=<id>`; nothing secret).
 * 2. It makes the panel's own `#/` links work. VS Code's webview takes every click on a link (it scrolls to an element
 *    with the fragment's id, or hands the address to the editor) and cancels it, so the page would not move.
 * 3. It hands the extension's messages on to the panel. VS Code sets `window.parent = window` in the page, so the
 *    panel's check of a message's source (this window or its parent) refuses every message VS Code delivers, which
 *    come from the real outer frame. This script takes each message first: one from the page's own origin and from a
 *    window other than the page (VS Code's outer frame; the policy's `frame-src 'none'` lets the page open no other)
 *    is dispatched again with no source, which the panel takes; any other is dropped.
 */
export function panelHtml(o: { base: string; cspSource: string; nonce: string; port: number; lang: "en" | "zh" | "ja"; route: string }) {
  const page = webviewHtml({ base: o.base, cspSource: resourceSource(o.cspSource, o.base), nonce: o.nonce, port: o.port, lang: o.lang });
  if (!/^#\/[a-z][a-z0-9-]*(\?[A-Za-z0-9%._~=&-]*)?$/.test(o.route)) throw new Error("not a route of the panel's");
  const script = `<script nonce="${o.nonce}">(function () {
  location.hash = ${JSON.stringify(o.route).replace(/</g, "\\u003c")};
  addEventListener("click", function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest("a[href^='#/']") : null;
    if (a) location.hash = a.getAttribute("href");
  }, true);
  addEventListener("message", function (e) {
    if (!e.isTrusted) return;
    e.stopImmediatePropagation();
    if (e.origin !== location.origin || !e.source || e.source === window) return;
    dispatchEvent(new MessageEvent("message", { data: e.data, origin: e.origin }));
  }, true);
})();</script>
`;
  const at = page.indexOf("<link rel=\"stylesheet\"");
  if (at < 0) throw new Error("the panel's page is not as expected");
  return page.slice(0, at) + script + page.slice(at);
}

export const inside = (file: string, root: string) => {
  const rel = path.relative(root, file);
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
};
/** Whether a file would run as a program if opened with the system's application, by its extension. */
export const isProgram = (file: string) => programs.has(path.extname(file).toLowerCase());
