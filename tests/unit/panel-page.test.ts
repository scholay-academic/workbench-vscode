/**
 * The webview's page and the checks on what the panel's page sends (src/panel-page.ts), in plain Node. The page itself
 * is made by the panel's own `webviewHtml` from vendor/panel; nothing stands in for it.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { inside, isProgram, panelHtml, panelRoute, resourceSource, webviewOrigin } from "../../src/panel-page";

const page = (route = panelRoute("library", "p-1")) =>
  panelHtml({ base: "https://file+.vscode-resource.vscode-cdn.net/ext/vendor/panel/dist/webview/", cspSource: "'self' https://*.vscode-cdn.net", nonce: "abcdefghijklmnopqrstuvwx", port: 41234, lang: "zh", route });

test("the page: the panel's policy with a nonce, the extension's one script before the panel's, and no token", () => {
  const html = page();
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)![1].replace(/&#39;|&apos;/g, "'");
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'nonce-abcdefghijklmnopqrstuvwx'(;|$)/);
  assert.match(csp, /connect-src http:\/\/127\.0\.0\.1:41234 ws:\/\/127\.0\.0\.1:41234/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(scripts.length, 2);
  for (const s of scripts) assert.match(s, /nonce="abcdefghijklmnopqrstuvwx"/);
  assert.ok(html.indexOf('location.hash = "#/library?project=p-1"') < html.indexOf("app.js"));
  assert.doesNotMatch(html, /token/i);
  assert.match(html, /<html lang="zh">/);
});

test("a route is only a page name and a query of plain characters", () => {
  assert.equal(panelRoute("output", "a b"), "#/output?project=a%20b");
  assert.equal(panelRoute("library", null), "#/library");
  assert.throws(() => page("#/library?x=</script><script>alert(1)</script>"));
  assert.throws(() => page("javascript:alert(1)"));
});

test("only a webview's origin is taken for the door", () => {
  assert.ok(webviewOrigin.test("vscode-webview://0a1b2c3d-4e5f"));
  for (const o of ["http://127.0.0.1:3000", "https://example.com", "vscode-webview://abc/path", "vscode-webview://abc vscode-webview://def", "vscode-webview://ABC", " vscode-webview://abc"])
    assert.ok(!webviewOrigin.test(o), o);
});

test("a path inside a root, and a program by its extension", () => {
  assert.ok(inside("/data/x/y.pdf", "/data"));
  assert.ok(inside("/data", "/data"));
  assert.ok(!inside("/data2/y.pdf", "/data"));
  assert.ok(!inside("/data/../etc/passwd", "/data"));
  for (const f of ["/a/Run.command", "/a/x.APP", "/a/s.sh", "/a/i.webloc"]) assert.ok(isProgram(f), f);
  for (const f of ["/a/thesis.pdf", "/a/thesis.docx", "/a/index.html"]) assert.ok(!isProgram(f), f);
});

test("VS Code's cspSource (more than one source) gives the one the panel's files are under", () => {
  const base = "https://file+.vscode-resource.vscode-cdn.net/ext/vendor/panel/dist/webview/";
  assert.equal(resourceSource("'self' https://*.vscode-cdn.net", base), "https://*.vscode-cdn.net");
  assert.equal(resourceSource("https://*.vscode-cdn.net", base), "https://*.vscode-cdn.net");
  assert.throws(() => resourceSource("'self' https://*.example.com", base));
  assert.throws(() => resourceSource("'self' https://a.vscode-cdn.net https://b.vscode-cdn.net", base));
  assert.throws(() => resourceSource("'self'", base));
});
