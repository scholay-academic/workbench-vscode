// Every interface string the extension's source passes to t() or tc() must have a Chinese and a Japanese text: in
// the extension's own catalogues (locales/vscode/) or in the main repository's (locales/). Every key of the
// contributed text (package.nls.json) must be in package.nls.zh-cn.json and package.nls.ja.json. And an entry of
// the extension's own catalogues that the main repository also has is reported, so the shared text is used.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), "utf8"));
const main = { zh: read("locales/zh.json"), ja: read("locales/ja.json") };
const own = { zh: read("locales/vscode/zh.json"), ja: read("locales/vscode/ja.json") };
const problems = [];

const strings = new Set();
const files = fs.readdirSync(path.join(root, "src")).filter((f) => f.endsWith(".ts"));
for (const f of files) {
  const text = fs.readFileSync(path.join(root, "src", f), "utf8");
  // t("…"), and the English messages of the link's own errors, shown through tError.
  for (const m of text.matchAll(/\b(?:t|new LinkError)\(\s*"((?:[^"\\]|\\.)*)"/g)) strings.add(JSON.parse(`"${m[1]}"`));
  for (const m of text.matchAll(/\btc\(\s*[^,]+,\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"/g)) {
    strings.add(JSON.parse(`"${m[1]}"`));
    strings.add(JSON.parse(`"${m[2]}"`));
  }
}
let shared = 0;
for (const s of strings)
  for (const l of ["zh", "ja"]) {
    if (Object.hasOwn(own[l], s)) continue;
    if (Object.hasOwn(main[l], s)) {
      if (l === "zh") shared++;
      continue;
    }
    problems.push(`${l}: no translation of ${JSON.stringify(s)}`);
  }
for (const l of ["zh", "ja"])
  for (const k of Object.keys(own[l])) {
    if (Object.hasOwn(main[l], k) && main[l][k] !== own[l][k]) problems.push(`${l}: ${JSON.stringify(k)} differs from the main repository's catalogue; use its text`);
    if (!strings.has(k)) problems.push(`${l}: ${JSON.stringify(k)} is not used in src/`);
  }
const nls = read("package.nls.json");
for (const f of ["package.nls.zh-cn.json", "package.nls.ja.json"]) {
  const other = read(f);
  for (const k of Object.keys(nls)) if (!Object.hasOwn(other, k)) problems.push(`${f}: no ${k}`);
}
const pkg = fs.readFileSync(path.join(root, "package.json"), "utf8");
for (const m of pkg.matchAll(/"%([^%"]+)%"/g)) if (!Object.hasOwn(nls, m[1])) problems.push(`package.nls.json: no ${m[1]}`);
if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`i18n: ${strings.size} strings in src/ (${shared} from the main repository's catalogues, ${strings.size - shared} the extension's own), and ${Object.keys(nls).length} contributed texts, translated into Chinese and Japanese`);
