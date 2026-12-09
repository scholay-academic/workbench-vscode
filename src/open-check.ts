/**
 * The last step before the extension hands a path to the system (its default application or file manager): the protocol's
 * `checkBeforeOpening` (`@scholay-workbench/protocol/open-check/node`), run here and now on the path the engine or the
 * panel named. Only the path it answers (every link followed) is opened; anything it refuses is answered with an
 * error and opened by nobody. The rule and its lists of programs are the protocol's: the extension holds none.
 *
 * The engine applies the same rule before it sends `open` or `reveal`; checking again here means a file swapped in
 * after the engine's check (a link pointed elsewhere, an execute bit set, a file replaced) is refused too.
 */
import { checkBeforeOpening, type OpenCheck } from "@scholay-workbench/protocol/open-check/node";
import { t } from "./i18n";

export type Refused = Exclude<OpenCheck, { ok: true }>;

/** Why a path was refused, in the interface's language. */
export function refusalMessage(check: Refused): string {
  if (check.missing) return t("VS Code did not open {path}: there was nothing there when it was checked just before opening.", { path: check.path });
  const r = check.reason;
  switch (r.kind) {
    case "type":
      return t("VS Code did not open or show {name}: checked just before opening, it is a file of type .{extension}, which runs a program when it is opened. If you mean to run it, open it yourself in the file manager.", { name: r.name, extension: r.extension });
    case "alias":
      return t("VS Code did not open or show {name}: checked just before opening, it is a Finder alias, which may lead to a program. If you mean to open it, open it yourself in the Finder.", { name: r.name });
    case "bound":
      return t("VS Code did not open or show {name}: checked just before opening, it is set to open in an application chosen for this one file, which may run it. If you mean to open it, open it yourself in the Finder.", { name: r.name });
    case "executable":
      return t("VS Code did not open or show {name}: checked just before opening, it is marked as a program that can run. If you mean to run it, open it yourself in the file manager.", { name: r.name });
    default: {
      // A reason a later protocol adds is a type error here until it has its own message; at run time, with a
      // protocol newer than this build, it is named for what it is: a reason this extension does not know.
      const unknown: never = r;
      return t("VS Code did not open or show {name}: checked just before opening, it may run a program when it is opened ({reason}). If you mean to open it, open it yourself in the file manager.", {
        name: (unknown as { name: string }).name,
        reason: (unknown as { kind: string }).kind,
      });
    }
  }
}

/** A refusal of the check, with what was found, for the error shown and the answer to the engine. */
export class OpenRefused extends Error {
  constructor(readonly check: Refused) {
    super(refusalMessage(check));
    this.name = "OpenRefused";
  }
}

/** Check a path immediately before it is opened or shown: the path to open, or an `OpenRefused`. */
export async function checkedPath(target: string): Promise<string> {
  const check = await checkBeforeOpening(target);
  if (!check.ok) throw new OpenRefused(check);
  return check.path;
}
