/**
 * Builds. A purpose is chosen from the engine's list (`purposes.list`), built by `outputs.build`, and followed by
 * `outputs.builds` (on each `outputs/changed` event, and once a second) until it is no longer running: its steps are
 * the progress shown. Stopping is `outputs.stop`; opening an output is `outputs.open`, which asks this interface to
 * open the file the engine names (the host function `open`).
 */
import * as vscode from "vscode";
import type { EngineLink } from "./engine-link";
import type { CurrentProject } from "./project";
import { buildStatusText, type Build, type Purpose } from "./tree";
import { dateTime, t, tError } from "./i18n";

export class Builds implements vscode.Disposable {
  private log = vscode.window.createOutputChannel("Scholay");
  private wake = new Set<() => void>();
  private sub: vscode.Disposable;
  /** Why the last build did not start, as the engine said it: shown to the person, kept for the tests. */
  lastError = "";
  /** The step names the last build's progress showed, in order: kept for the tests. */
  shownSteps: string[] = [];

  constructor(
    private readonly link: EngineLink,
    private readonly project: CurrentProject,
  ) {
    this.sub = link.onEvent((e) => {
      if (e.type === "outputs/changed") for (const fn of this.wake) fn();
    });
  }

  private purposeOf(arg: unknown): string | null {
    if (typeof arg === "string") return arg;
    const a = arg as { data?: Purpose; id?: string } | undefined;
    return a?.data?.id ?? a?.id ?? null;
  }

  /** Build a purpose: the one given, or the one the person picks. Resolves with the build as it ended. */
  async build(arg?: unknown): Promise<Build | null> {
    const projectId = await this.project.id().catch(() => null);
    if (!projectId) {
      void vscode.window.showWarningMessage(t("This folder is not a Scholay project the engine knows."));
      return null;
    }
    let purpose = this.purposeOf(arg);
    if (!purpose) {
      let purposes: Purpose[];
      try {
        purposes = (await this.link.call<{ purposes: Purpose[] }>("purposes.list", { projectId })).purposes;
      } catch (e) {
        void vscode.window.showErrorMessage(tError(e));
        return null;
      }
      const pick = await vscode.window.showQuickPick(
        purposes.map((p) => ({
          label: t(p.name),
          description: (p.formats ?? []).join(", "),
          detail: p.latest ? `${buildStatusText(p.latest.status)} · ${dateTime(p.latest.endedAt ?? p.latest.createdAt)}` : t("not built yet"),
          id: p.id,
        })),
        { title: t("Build"), placeHolder: t("What to build") },
      );
      if (!pick) return null;
      purpose = pick.id;
    }
    let started: Build;
    this.lastError = "";
    try {
      started = await this.link.call<Build>("outputs.build", { projectId, purpose });
    } catch (e) {
      this.lastError = tError(e);
      void vscode.window.showErrorMessage(this.lastError);
      return null;
    }
    const name = started.purposeName ? t(started.purposeName) : purpose;
    const ended = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: t("Building {name}", { name }), cancellable: true },
      (progress, cancel) => this.follow(projectId, started, progress, cancel),
    );
    if (ended) void this.told(projectId, ended, name);
    return ended;
  }

  /** Follow a build until it is no longer running, saying which step runs. */
  private async follow(projectId: string, build: Build, progress: vscode.Progress<{ message?: string; increment?: number }>, cancel: vscode.CancellationToken) {
    let current = build;
    cancel.onCancellationRequested(() => void this.link.call("outputs.stop", { projectId, buildId: build.id }).catch(() => undefined));
    let shown = 0;
    this.shownSteps = [];
    // Until the build has ended and the engine no longer counts it as the project's running build.
    let busy = true;
    while (current.status === "running" || busy) {
      await new Promise<void>((resolve) => {
        const fn = () => {
          clearTimeout(timer);
          this.wake.delete(fn);
          resolve();
        };
        const timer = setTimeout(fn, 1000);
        this.wake.add(fn);
      });
      try {
        const r = await this.link.call<{ builds: Build[]; running: string | null }>("outputs.builds", { projectId, limit: 10 });
        current = r.builds.find((b) => b.id === build.id) ?? current;
        busy = r.running === build.id;
      } catch (e) {
        void vscode.window.showErrorMessage(tError(e));
        return null;
      }
      const steps = current.steps ?? [];
      const done = steps.filter((s) => s.status !== "pending" && s.status !== "running").length;
      const running = steps.find((s) => s.status === "running");
      const increment = steps.length ? (100 * done) / steps.length - shown : 0;
      shown += increment;
      progress.report({ message: running ? t(running.name) : undefined, increment });
      if (running && this.shownSteps.at(-1) !== running.name) this.shownSteps.push(running.name);
    }
    return current;
  }

  private async told(projectId: string, b: Build, name: string) {
    if (b.status === "candidate" || b.status === "sealed") {
      const files = b.outputs.map((o) => o.path);
      const pick = await vscode.window.showInformationMessage(t("Built: {name}", { name }), ...files.map((f) => f.split("/").pop() ?? f));
      const chosen = files.find((f) => (f.split("/").pop() ?? f) === pick);
      if (chosen) await this.open({ buildId: b.id, path: chosen });
      return;
    }
    const showLog = t("Show the log");
    const pick = await vscode.window.showErrorMessage(t("The build ended: {status}", { status: buildStatusText(b.status) }) + (b.error ? ` — ${t(b.error)}` : ""), showLog);
    if (pick === showLog) await this.showLog(projectId, b.id);
  }

  /** Show a build's log in the output panel; resolves with the text shown. */
  async showLog(projectId: string, buildId: string) {
    try {
      const r = await this.link.call<{ text: string; cut: boolean }>("outputs.log", { projectId, buildId });
      this.log.clear();
      this.log.append(r.text);
      this.log.show(true);
      return r.text;
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
      return null;
    }
  }

  /** Open an output a build made, in the application the system uses for it. */
  async open(arg: { buildId: string; path: string } | { data?: { buildId: string; path: string } }) {
    const a = "buildId" in arg ? arg : arg.data;
    const projectId = await this.project.id().catch(() => null);
    if (!a || !projectId) return false;
    try {
      await this.link.call("outputs.open", { projectId, buildId: a.buildId, path: a.path });
      return true;
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
      return false;
    }
  }

  async reveal(arg: { buildId: string; path: string } | { data?: { buildId: string; path: string } }) {
    const a = "buildId" in arg ? arg : arg.data;
    const projectId = await this.project.id().catch(() => null);
    if (!a || !projectId) return false;
    try {
      await this.link.call("outputs.reveal", { projectId, buildId: a.buildId, path: a.path });
      return true;
    } catch (e) {
      void vscode.window.showErrorMessage(tError(e));
      return false;
    }
  }

  dispose() {
    this.sub.dispose();
    this.log.dispose();
  }
}
