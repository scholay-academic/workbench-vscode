/**
 * Citations in the editor. Completion: typing a key after `[@` (Markdown) or in `\cite{` (LaTeX) offers records
 * from `citations.candidates`, the project's scope first. Hover and the Problems panel: the engine's own reading of
 * the saved chapters (`citations.list`, which says where each citation is and what it stands for, and
 * `citations.at` for one citation's record and page). Which record a key stands for is the engine's one rule; the
 * extension never matches a key itself.
 */
import fs from "node:fs";
import * as vscode from "vscode";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import { t, tError } from "./i18n";
import { lineCharOf, typedKey } from "./text";

type Candidate = { itemId: string; citekey: string; title: string; authors: string; year: string; inScope: boolean; hasPdf: boolean };
export type Located = {
  key: string;
  locator: { raw: string } | null;
  start: number;
  end: number;
  path: string;
  status: "resolved" | "no-record" | "no-file" | "no-page";
  title?: string;
  pdfPage?: number;
};

export class Citations implements vscode.CompletionItemProvider, vscode.HoverProvider, vscode.Disposable {
  readonly diagnostics = vscode.languages.createDiagnosticCollection("scholay");
  private located: Promise<Located[]> | null = null;

  constructor(
    private readonly link: EngineLink,
    private readonly project: CurrentProject,
  ) {}

  /** The engine's reading of the saved chapters, once per change of the manuscript. */
  list(): Promise<Located[]> {
    this.located ??= (async () => {
      const projectId = await this.project.id();
      return projectId ? this.link.call<Located[]>("citations.list", { projectId }) : [];
    })().catch((e) => {
      this.located = null;
      throw e;
    });
    return this.located;
  }

  /** The manuscript or the library changed: read again, and put the problems in the Problems panel. */
  async refresh() {
    this.located = null;
    await this.publish();
  }

  async provideCompletionItems(doc: vscode.TextDocument, pos: vscode.Position) {
    const typed = typedKey(doc.lineAt(pos.line).text.slice(0, pos.character));
    if (!typed) return undefined;
    const projectId = await this.project.id().catch(() => null);
    let found: Candidate[] = [];
    try {
      found = await this.link.call<Candidate[]>("citations.candidates", { projectId, query: typed.query, limit: 30 });
    } catch {
      return undefined;
    }
    const range = new vscode.Range(pos.line, typed.start, pos.line, pos.character);
    const items = found.map((c, i) => {
      const it = new vscode.CompletionItem({ label: c.citekey, description: [c.authors, c.year].filter(Boolean).join(", ") }, vscode.CompletionItemKind.Reference);
      it.detail = c.title;
      it.documentation = [c.inScope ? t("in this project") : t("in the library"), c.hasPdf ? "" : t("no file")].filter(Boolean).join(" · ");
      it.insertText = c.citekey;
      it.range = range;
      // The engine found these by key, title, author or year; VS Code's own filter must not drop them.
      it.filterText = typed.query + c.citekey;
      it.sortText = String(i).padStart(4, "0");
      return it;
    });
    return new vscode.CompletionList(items, true);
  }

  async provideHover(doc: vscode.TextDocument, pos: vscode.Position) {
    // The engine read the file as saved; unsaved text has other places.
    if (doc.isDirty) return undefined;
    const rel = this.project.relative(doc.uri.fsPath);
    if (!rel) return undefined;
    const offset = doc.offsetAt(pos);
    const here = (await this.list().catch(() => [] as Located[])).filter((c) => c.path === rel && offset >= c.start && offset <= c.end);
    if (!here.length) return undefined;
    const projectId = await this.project.id();
    const md = new vscode.MarkdownString();
    md.supportThemeIcons = true;
    for (const c of here) {
      if (c.status === "no-record") {
        md.appendMarkdown(`$(warning) ${escape(t("No record has the key @{key}", { key: c.key }))}\n\n`);
        continue;
      }
      try {
        const r = await this.link.call<any>("citations.at", { projectId, key: c.key, locator: c.locator?.raw ?? "" });
        const cit = r.citation;
        md.appendMarkdown(`**${escape(cit.title ?? c.key)}** \`@${escape(c.key)}\`\n\n`);
        if (cit.status === "no-file") md.appendMarkdown(`${escape(t("The record has no file to open"))}\n\n`);
        if (cit.status === "no-page") md.appendMarkdown(`$(warning) ${escape(t("The file has no page {page}; check the page offset", { page: cit.pdfPage }))}\n\n`);
        if (r.page) {
          const p = r.page;
          const meta = [
            t("PDF page {page} of {count}", { page: p.page, count: p.count }),
            p.readable ? "" : t("no readable text"),
            p.pageChecked ? t("page text checked ✓") : "",
            p.made?.length ? t("{checked} of {made} slices checked", { checked: p.made.filter((s: any) => s.checked).length, made: p.made.length }) : "",
          ].filter(Boolean);
          md.appendMarkdown(`${escape(meta.join(" · "))}\n\n`);
          if (p.excerpt) md.appendMarkdown(`> ${escape(String(p.excerpt).replace(/\s+/g, " ").slice(0, 320))}…\n\n`);
        }
      } catch (e) {
        md.appendMarkdown(`${escape(tError(e))}\n\n`);
      }
    }
    const first = here[0];
    return new vscode.Hover(md, new vscode.Range(doc.positionAt(first.start), doc.positionAt(first.end)));
  }

  /** The citation check's problems, where they are in the saved chapters. */
  async publish() {
    let all: Located[];
    try {
      all = await this.list();
    } catch {
      // The engine did not answer: the problems shown stay as they were, rather than vanish.
      return;
    }
    const byFile = new Map<string, vscode.Diagnostic[]>();
    const texts = new Map<string, ((o: number) => vscode.Position) | null>();
    for (const c of all) {
      if (c.status === "resolved") continue;
      const file = this.project.file(c.path);
      if (!file) continue;
      if (!texts.has(file)) {
        let text: string | null = null;
        try {
          text = fs.readFileSync(file, "utf8");
        } catch {}
        const at = text === null ? null : lineCharOf(text);
        texts.set(file, at && ((o: number) => new vscode.Position(at(o).line, at(o).character)));
      }
      const at = texts.get(file);
      if (!at) continue;
      const range = new vscode.Range(at(c.start), at(c.end));
      const [message, severity] =
        c.status === "no-record"
          ? [t("No record has the key @{key}", { key: c.key }), vscode.DiagnosticSeverity.Warning]
          : c.status === "no-page"
            ? [t("The file has no page {page}; check the page offset", { page: c.pdfPage ?? "" }), vscode.DiagnosticSeverity.Warning]
            : [t("The record has no file to open"), vscode.DiagnosticSeverity.Information];
      const d = new vscode.Diagnostic(range, message, severity);
      d.source = "Scholay";
      d.code = c.status;
      (byFile.get(file) ?? byFile.set(file, []).get(file)!).push(d);
    }
    this.diagnostics.clear();
    for (const [file, ds] of byFile) this.diagnostics.set(vscode.Uri.file(file), ds);
  }

  dispose() {
    this.diagnostics.dispose();
  }
}

const escape = (s: string) => s.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (m) => "\\" + m);
