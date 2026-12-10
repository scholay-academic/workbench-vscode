/**
 * Interface text at run time. English text in the source is the key; the catalogues translate it. The extension's
 * own strings are in `locales/vscode/`; every other message (the engine's errors and what the Obsidian plugin also
 * says) comes from the main repository's catalogues, copied into `locales/` by `npm run sync:locales`. A key missing
 * from both falls back to English. Placeholders are written {name}. Contributed text (command titles, settings) is
 * in `package.nls*.json`, which VS Code reads itself.
 */
import zhMain from "../locales/zh.json";
import jaMain from "../locales/ja.json";
import zhOwn from "../locales/vscode/zh.json";
import jaOwn from "../locales/vscode/ja.json";

export type Locale = "en" | "zh" | "ja";
export type MessageVars = Record<string, string | number>;

const catalogues: Record<Exclude<Locale, "en">, Record<string, string>[]> = {
  zh: [zhOwn, zhMain],
  ja: [jaOwn, jaMain],
};
const tags: Record<Locale, string> = { en: "en-US", zh: "zh-CN", ja: "ja-JP" };

let current: Locale = "en";

/** VS Code's display language (`vscode.env.language`, such as `zh-cn` or `ja`) decides Scholay's. */
export function setLanguage(language: string) {
  const l = language.toLowerCase();
  current = l.startsWith("zh") ? "zh" : l.startsWith("ja") ? "ja" : "en";
}

export const locale = () => current;

/** A time as the interface's language writes it, not the operating system's. */
export const dateTime = (at: number) => new Date(at).toLocaleString(tags[current]);

export function translate(loc: Locale, text: string, vars?: MessageVars) {
  let message = text;
  if (loc !== "en") for (const c of catalogues[loc]) if (Object.hasOwn(c, text)) {
    message = c[text];
    break;
  }
  if (!vars) return message;
  return message.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name];
    if (value === undefined) return whole;
    return typeof value === "number" ? value.toLocaleString(tags[loc]) : value;
  });
}

/** An interface message, written in English and translated by the catalogues. */
export const t = (text: string, vars?: MessageVars) => translate(current, text, vars);

/** A count with its noun: `tc(n, "{count} work", "{count} works")`. */
export const tc = (count: number, one: string, many: string, vars?: MessageVars) => t(count === 1 ? one : many, { ...vars, count });

/** An error from the engine: its message is English with {placeholders}, filled from its detail and translated when a catalogue has it. */
export function tError(e: unknown) {
  const detail = (e as { detail?: unknown })?.detail;
  const vars: MessageVars = {};
  if (detail && typeof detail === "object")
    for (const [k, v] of Object.entries(detail)) vars[k] = Array.isArray(v) ? v.join(", ") : typeof v === "number" ? v : String(v);
  return t(e instanceof Error ? e.message : String(e), vars);
}
