/**
 * Pure helpers for the editor, without `vscode`, so they are tested in plain Node. They recognise typing and convert
 * offsets; they decide nothing about citations or records.
 */

/**
 * Where the key being typed starts, if the text before the cursor is inside a citation: `[@`, `[see @a; @`, or a
 * LaTeX `\cite{`, `\parencite[p. 3]{a, `. This only tells the editor when to ask the engine for candidates.
 */
export function typedKey(before: string): { query: string; start: number } | null {
  const md = /\[(?:[^\]]*;\s*)?-?@([^\s;\],]*)$/.exec(before);
  if (md) return { query: md[1], start: before.length - md[1].length };
  const tex = /\\[A-Za-z]*cite[A-Za-z]*\*?(?:\[[^\]]*\]){0,2}\{(?:[^}]*,\s*)?([^,}\s]*)$/.exec(before);
  if (tex) return { query: tex[1], start: before.length - tex[1].length };
  return null;
}

/** Offsets of a text (UTF-16 code units, as the engine counts them) to a line and a character, both from 0. */
export function lineCharOf(text: string) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return (offset: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo, character: offset - starts[lo] };
  };
}
