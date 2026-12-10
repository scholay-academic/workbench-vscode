/**
 * The host functions the engine may ask this interface for: file pickers, a confirmation, opening and revealing a
 * file. Each answers one request and decides nothing; a path to open or show is checked once more, immediately before
 * it is opened, with the protocol's rule (`./open-check.ts`). `openVault` (open a folder as an Obsidian vault) is not
 * answered here: an operation that needs it is refused by the engine with `unavailable`.
 */
import * as vscode from "vscode";
import type { HostHandlers } from "@scholay-workbench/protocol";
import { t } from "./i18n";
import { checkedPath, OpenRefused } from "./open-check";

/**
 * How a file is opened in the system's application or shown in the file manager. `open` and `reveal` are the system's
 * calls themselves, reached only through `openChecked`; they are replaced only by the integration tests, which must
 * not start the user's applications.
 */
export const opener = {
  open: async (file: string) => {
    const ok = await vscode.env.openExternal(vscode.Uri.file(file));
    if (!ok) throw new Error(t("The file could not be opened: {path}", { path: file }));
  },
  reveal: async (file: string) => {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(file));
  },
  /** Every path handed on to `open` or `reveal` after the check, newest last; read by the tests and nothing else. */
  asked: [] as { fn: "open" | "reveal"; path: string }[],
  /** Every path the check refused, newest last, with the message answered; read by the tests and nothing else. */
  refused: [] as { fn: "open" | "reveal"; path: string; message: string }[],
};

/**
 * Open or show a path the engine or the panel named. The protocol's check (`checkBeforeOpening`) is the very last
 * step before the system's call, and only the path it answers is handed on; a refusal is thrown, so the request is
 * answered with an error and nothing is opened.
 */
export async function openChecked(fn: "open" | "reveal", file: string) {
  let target: string;
  try {
    target = await checkedPath(file);
  } catch (e) {
    if (e instanceof OpenRefused) opener.refused.push({ fn, path: file, message: e.message });
    throw e;
  }
  opener.asked.push({ fn, path: target });
  await (fn === "open" ? opener.open(target) : opener.reveal(target));
}

export function hostFunctions(): HostHandlers {
  return {
    async pickFiles(p: { multiple?: boolean; folders?: boolean }) {
      const r = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: !!p.folders, canSelectMany: p.multiple !== false });
      return r?.length ? r.map((u) => u.fsPath) : null;
    },
    async pickSavePath(p: { defaultName?: string; extensions?: string[] }) {
      const r = await vscode.window.showSaveDialog({
        defaultUri: p.defaultName ? vscode.Uri.file(p.defaultName) : undefined,
        filters: p.extensions?.length ? { [p.extensions.join(", ")]: p.extensions } : undefined,
      });
      return r?.fsPath ?? null;
    },
    async confirm(p: { message: string; detail?: string; vars?: Record<string, string>; action?: string }) {
      const action = t(p.action ?? "OK");
      const r = await vscode.window.showWarningMessage(t(p.message, p.vars), { modal: true, detail: p.detail ? t(p.detail, p.vars) : undefined }, action);
      return r === action;
    },
    async open(p: { path: string }) {
      await openChecked("open", p.path);
      return true;
    },
    async reveal(p: { path: string }) {
      await openChecked("reveal", p.path);
      return true;
    },
  };
}
