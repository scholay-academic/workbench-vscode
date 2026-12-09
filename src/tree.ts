/**
 * The side bar: the project's state as the engine reports it. Parts (`manuscript.overview`), what waits for the
 * person (held changes and open proposals, from `manuscript.overview` and `manuscript.history`), recent versions
 * (`manuscript.history`), the citation check's counts (`citations.check`) and builds by purpose (`purposes.list`,
 * `outputs.builds`). Each section is one or two operations; nothing here decides anything.
 */
import * as vscode from "vscode";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import { dateTime, t, tError } from "./i18n";

export type HistoryRow = {
  id: string;
  kind: string;
  version: number | null;
  at: number;
  changeId?: string;
  current?: boolean;
  stale: string | null;
  change?: { status: string; source: string; acceptedVia?: string; title?: string; reason?: string; paths: string[]; turn?: string | null };
};
export type HeldRow = { id: string; path: string; protected: boolean; at: number };
export type Overview = {
  title: string;
  format: string;
  chapters: { path: string; role: string; title: string; words: number; missing?: boolean }[];
  words: number;
  versions: number;
  /** Open proposals that can still be applied, as the engine counts them. */
  proposals: number;
  held: HeldRow[];
  job: string | null;
};
export type CitationReport = {
  cited: { key: string; title: string; uses?: number }[];
  missing: { key: string; text: string; uses?: number }[];
  uncited: { itemId: string; title: string }[];
};
export type Build = {
  id: string;
  createdAt: number;
  endedAt?: number;
  status: string;
  formats: string[];
  purpose?: string;
  purposeName?: string;
  steps: { name: string; status: string }[];
  outputs: { path: string; format?: string; size: number }[];
  error?: string;
  cleared?: number;
};
export type Purpose = { id: string; name: string; formats?: string[]; latest: Build | null };

export type Item = vscode.TreeItem & { children?: () => Promise<Item[]> | Item[]; data?: any };

const when = (at: number) => (at ? dateTime(at) : "");

/** The text of who made a version or a proposal, from the record's own fields. */
function byWhom(r: HistoryRow) {
  const c = r.change;
  if (!c) return "";
  if (c.acceptedVia === "hand" || c.source === "outside") return t("by hand");
  if (c.source === "ai") return t("the assistant");
  if (c.source === "import") return t("imported");
  return t("in Scholay");
}

export function buildStatusText(status: string) {
  const names: Record<string, string> = {
    running: t("Running…"),
    candidate: t("Candidate"),
    failed: t("Failed"),
    cancelled: t("Cancelled"),
    interrupted: t("Interrupted"),
    sealed: t("Sealed"),
  };
  return names[status] ?? status;
}

const section = (label: string, icon: string, children: () => Promise<Item[]>, description?: string): Item => {
  const it: Item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.Expanded);
  it.iconPath = new vscode.ThemeIcon(icon);
  it.children = children;
  it.description = description;
  it.contextValue = "section";
  return it;
};

const leaf = (label: string, props: Partial<Item> = {}): Item => Object.assign(new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None), props);

export class ProjectTree implements vscode.TreeDataProvider<Item> {
  private emitter = new vscode.EventEmitter<Item | undefined | void>();
  readonly onDidChangeTreeData = this.emitter.event;
  /** What the last refresh read: kept for the commands that act on a row, and for the tests. */
  last: { overview?: Overview; history?: HistoryRow[]; citations?: CitationReport; purposes?: Purpose[]; builds?: Build[]; error?: string } = {};
  private reading: Promise<void> | null = null;

  constructor(
    private readonly link: EngineLink,
    private readonly project: CurrentProject,
  ) {}

  refresh() {
    this.reading = null;
    this.emitter.fire();
  }

  /** Read everything the tree shows, once per refresh. */
  read(): Promise<void> {
    this.reading ??= this.load();
    return this.reading;
  }

  private async load() {
    const projectId = await this.project.id().catch((e) => {
      this.last = { error: tError(e) };
      return null;
    });
    if (!projectId) {
      if (!this.last.error) this.last = { error: t("This folder is not a Scholay project the engine knows.") };
      return;
    }
    const settle = <T>(p: Promise<T>) => p.then((v) => v, () => undefined);
    const [overview, history, citations, purposes, builds] = await Promise.all([
      settle(this.link.call<Overview>("manuscript.overview", { projectId })),
      settle(this.link.call<HistoryRow[]>("manuscript.history", { projectId })),
      settle(this.link.call<CitationReport>("citations.check", { projectId })),
      settle(this.link.call<{ purposes: Purpose[] }>("purposes.list", { projectId }).then((r) => r.purposes)),
      settle(this.link.call<{ builds: Build[] }>("outputs.builds", { projectId, limit: 20 }).then((r) => r.builds)),
    ]);
    this.last = { overview, history, citations, purposes, builds };
  }

  getTreeItem(e: Item) {
    return e;
  }

  async getChildren(e?: Item): Promise<Item[]> {
    if (e) return (await e.children?.()) ?? [];
    await this.read();
    const l = this.last;
    if (l.error) return [leaf(l.error, { iconPath: new vscode.ThemeIcon("warning") })];
    const roots: Item[] = [];
    const open = l.overview?.proposals ?? this.waiting().length;
    const held = l.overview?.held ?? [];
    if (open || held.length) roots.push(section(t("To decide {count}", { count: open + held.length }), "git-pull-request", async () => this.waitingItems()));
    roots.push(section(t("Parts"), "book", async () => this.partItems(), l.overview ? t("{count} words", { count: l.overview.words }) : undefined));
    roots.push(section(t("Versions"), "history", async () => this.versionItems(), l.overview ? String(l.overview.versions) : undefined));
    roots.push(section(t("Citations"), "quote", async () => this.citationItems()));
    roots.push(section(t("Builds"), "package", async () => this.buildItems()));
    return roots;
  }

  /**
   * Open proposals that can still be applied as they stand: the engine marks the others stale. The engine gives no
   * listing of them, only their count (`manuscript.overview`'s `proposals`), which it takes from the same history rows
   * with the same filter (`overview` in the main repository's packages/engine/manuscript/manuscript.ts). The count the
   * side bar shows is the engine's; the rows are these. An engine listing would let every shell drop this filter.
   */
  waiting(): HistoryRow[] {
    return (this.last.history ?? []).filter((r) => r.kind === "change" && r.version === null && !r.stale && !!r.changeId);
  }

  private waitingItems(): Item[] {
    const items: Item[] = [];
    for (const h of this.last.overview?.held ?? [])
      items.push(
        leaf(h.protected ? t("A protected file was changed outside Scholay: {path}", { path: h.path }) : t("Changed outside Scholay while a job ran: {path}", { path: h.path }), {
          iconPath: new vscode.ThemeIcon("warning"),
          contextValue: h.protected ? "held-protected" : "held",
          data: h,
          tooltip: when(h.at),
        }),
      );
    for (const r of this.waiting()) {
      const it: Item = new vscode.TreeItem(r.change?.title || r.change?.reason || t("Open proposal"), vscode.TreeItemCollapsibleState.Expanded);
      it.iconPath = new vscode.ThemeIcon("git-pull-request");
      it.description = [byWhom(r), when(r.at)].filter(Boolean).join(" · ");
      it.tooltip = r.change?.reason;
      it.contextValue = "proposal";
      it.data = r;
      it.children = () =>
        (r.change?.paths ?? []).map((p) =>
          leaf(p.split("/").pop() ?? p, {
            description: p,
            iconPath: new vscode.ThemeIcon("diff"),
            contextValue: "proposal-file",
            data: { changeId: r.changeId, path: p, row: r },
            command: { command: "scholay.showChange", title: t("Show the change"), arguments: [{ changeId: r.changeId, path: p }] },
          }),
        );
      items.push(it);
    }
    return items;
  }

  private partItems(): Item[] {
    const o = this.last.overview;
    if (!o) return [leaf(t("The engine did not answer"), { iconPath: new vscode.ThemeIcon("warning") })];
    return o.chapters.map((c) => {
      const file = this.project.file(c.path);
      return leaf(c.title || c.path, {
        description: c.missing ? t("missing") : t("{count} words", { count: c.words }),
        tooltip: c.path,
        iconPath: new vscode.ThemeIcon(c.missing ? "warning" : "file-text"),
        resourceUri: file ? vscode.Uri.file(file) : undefined,
        command: file && !c.missing ? { command: "vscode.open", title: t("Open"), arguments: [vscode.Uri.file(file)] } : undefined,
        contextValue: "part",
      });
    });
  }

  private versionItems(): Item[] {
    const rows = (this.last.history ?? []).filter((r) => r.version !== null && r.kind !== "start").slice(0, 10);
    if (!rows.length) return [leaf(t("The project has no recorded version yet"))];
    return rows.map((r) =>
      leaf(t("Version {n} of {date}", { n: r.version ?? 0, date: when(r.at) }), {
        description: byWhom(r),
        tooltip: [r.change?.title, r.change?.reason, ...(r.change?.paths ?? [])].filter(Boolean).join("\n"),
        iconPath: new vscode.ThemeIcon(r.current ? "circle-filled" : "circle-outline"),
        contextValue: "version",
        data: r,
      }),
    );
  }

  private citationItems(): Item[] {
    const c = this.last.citations;
    if (!c) return [leaf(t("The engine did not answer"), { iconPath: new vscode.ThemeIcon("warning") })];
    const missing: Item = new vscode.TreeItem(t("Cited with no record ({count})", { count: c.missing.length }), c.missing.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    missing.iconPath = new vscode.ThemeIcon(c.missing.length ? "error" : "pass");
    missing.contextValue = "citations-missing";
    missing.children = () => c.missing.map((m) => leaf(`@${m.key}`, { description: m.uses ? String(m.uses) : undefined, tooltip: m.text, contextValue: "citation-missing" }));
    missing.command = { command: "scholay.checkCitations", title: t("Show the citation problems") };
    const uncited: Item = new vscode.TreeItem(t("In this project but not cited ({count})", { count: c.uncited.length }), c.uncited.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
    uncited.iconPath = new vscode.ThemeIcon("circle-outline");
    uncited.children = () => c.uncited.map((u) => leaf(u.title));
    return [leaf(t("Cited and found ({count})", { count: c.cited.length }), { iconPath: new vscode.ThemeIcon("pass"), contextValue: "citations-cited" }), missing, uncited];
  }

  private buildItems(): Item[] {
    const purposes = this.last.purposes ?? [];
    const builds = this.last.builds ?? [];
    const items: Item[] = purposes.map((p) => {
      const latest = builds.find((b) => b.purpose === p.id) ?? p.latest;
      const it: Item = new vscode.TreeItem(t(p.name), latest?.outputs?.length && !latest.cleared ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      it.description = latest ? [buildStatusText(latest.status), when(latest.endedAt ?? latest.createdAt)].join(" · ") : t("not built yet");
      it.tooltip = latest?.error ?? (p.formats ?? []).join(", ");
      it.iconPath = new vscode.ThemeIcon(latest?.status === "failed" ? "error" : latest?.status === "running" ? "sync~spin" : latest ? "pass" : "circle-outline");
      it.contextValue = "purpose";
      it.data = p;
      if (latest && !latest.cleared)
        it.children = () =>
          latest.outputs.map((o) =>
            leaf(o.path.split("/").pop() ?? o.path, {
              description: o.format,
              iconPath: new vscode.ThemeIcon("file"),
              contextValue: "output",
              data: { buildId: latest.id, path: o.path },
              command: { command: "scholay.openOutput", title: t("Open"), arguments: [{ buildId: latest.id, path: o.path }] },
            }),
          );
      return it;
    });
    if (!items.length) items.push(leaf(t("The engine did not answer"), { iconPath: new vscode.ThemeIcon("warning") }));
    return items;
  }
}
