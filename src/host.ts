/**
 * The host functions the engine may ask this interface for: file pickers, a confirmation, opening and revealing a
 * file. Each answers one request and decides nothing. `openVault` (open a folder as an Obsidian vault) is not
 * answered here: an operation that needs it is refused by the engine with `unavailable`.
 */
import * as vscode from "vscode";
import type { HostHandlers } from "@scholay-workbench/protocol";
import { t } from "./i18n";

/** How a file is opened in the system's application. Replaced only by the integration tests, which must not start the user's applications. */
export const opener = {
  open: async (file: string) => {
    const ok = await vscode.env.openExternal(vscode.Uri.file(file));
    if (!ok) throw new Error(t("The file could not be opened: {path}", { path: file }));
  },
  reveal: async (file: string) => {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(file));
  },
  /** Every path the engine asked to open or reveal, newest last; read by the tests and nothing else. */
  asked: [] as { fn: "open" | "reveal"; path: string }[],
};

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
      opener.asked.push({ fn: "open", path: p.path });
      await opener.open(p.path);
      return true;
    },
    async reveal(p: { path: string }) {
      opener.asked.push({ fn: "reveal", path: p.path });
      await opener.reveal(p.path);
      return true;
    },
  };
}
