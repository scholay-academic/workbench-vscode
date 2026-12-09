# Scholay Workbench for VS Code

学术工作台的 VS Code 扩展。

A VS Code extension for [Scholay Workbench](https://github.com/scholay-workbench/workbench), for people who write in an editor: the manuscript's chapters in VS Code's own editor, with Scholay's library, citations, versions, outputs and assistant beside them.

## State

V1 to V3 of `ROADMAP.md` are built from source and tested in a VS Code downloaded for testing, against a real engine on a temporary data folder. Nothing is published (V4). The engine is not bundled: the extension uses the engine a project's vault carries, or the one named in its settings, until the engine is released as a package (line C of the main repository).

What it does, each by the engine's named operations:

- **Project.** When a workspace folder holds `scholay.project.json`, the extension attaches to the engine for the data folder in its settings (`engine.lock`), or starts it, over door 1 with `@scholay-workbench/protocol/socket`, and asks the engine which project the folder is (`projects.at`). The side bar shows the parts (`manuscript.overview`), what waits for a decision (held changes, open proposals: `manuscript.history`), recent versions, the citation check's counts (`citations.check`) and each purpose with its latest build (`purposes.list`, `outputs.builds`). It follows the engine's events.
- **Writing.** Chapters are edited in VS Code's own editor. A save is followed by a fixed point (`manuscript.record`): the engine's gate takes the person's writing in as a version, or holds a change made during a job or to a protected file, which the person keeps (`gate.keep`) or undoes (`gate.undo`). The extension writes no record. Turn it off with `scholay.recordOnSave`; *Record a version now* takes a fixed point by hand.
- **Citations.** Typing a key after `[@` or in `\cite{` offers records from `citations.candidates` (the project's scope first, then the library). Hovering a citation shows its record and page (`citations.list`, `citations.at`). Keys with no record, pages a file does not have and records with no file are in the Problems panel, where the engine found them. Hover and problems follow the saved text.
- **Proposals.** A proposal's files open in VS Code's difference view: the file as it stands beside the file as the proposal would leave it (`manuscript.preview`). Accept and decline are `manuscript.accept` and `manuscript.discard` (`changes.accept` and `changes.reject` for an assistant turn's change set).
- **Builds.** *Build…* lists the purposes the engine names; a build's steps are its progress, and it can be stopped (`outputs.build`, `outputs.builds`, `outputs.stop`). The files it made open in the system's application through the engine (`outputs.open`, which asks this interface's host function `open`); a failed build shows its log (`outputs.log`).
- **Languages.** English, Chinese and Japanese, following VS Code's display language: contributed text in `package.nls*.json`, run-time text through `t()` with the main repository's catalogues (`locales/`, copied by `npm run sync:locales -- <main repository>`) and the extension's own (`locales/vscode/`).

Not here yet:

- **The panel in a webview** (Library, Citations, Output, Assistant; W5 of workbench-web). A command that opens the served door's address in a webview is left out on purpose: the door takes its token only in a header, a WebSocket subprotocol or its sign-in page, never in an address, and the sign-in page's cookie is `SameSite=Strict`, which a browser does not send to a frame inside another site's page, as a webview's page is (reasoned from the door's design and the cookie rule; not tried). The way that works without a token in an address is the panel loaded as the extension's own local resources, given the token by `postMessage` and allowed by the door as the webview's origin (`--origin vscode-webview://…`). That waits for the panel's embedding package (W5).
- Held changes are answered (keep, undo) but were not produced in the tests: that needs a job running or a protected file.
- An assistant turn's change set takes the `changes.*` operations; the tests cover proposals of their own only.

## Build

Node 23.3 or later.

```sh
npm install
npm run build     # esbuild: dist/extension.js (and dist/tests/suite.js)
npm run check     # type check, i18n check, unit tests (a real engine for the link's tests, when one is given)
npm test          # integration tests in a VS Code downloaded for testing
npm run package   # dist-vsix/scholay-workbench.vsix, not published
```

`@scholay-workbench/protocol` is taken from a local build of the main repository's `packages/protocol` (`file:` in `package.json`); it moves to the npm package once that is published.

`npm test` downloads a VS Code for testing into `SCHOLAY_VSCODE_TEST_CACHE` (by default a scratch folder), starts it with its own `--user-data-dir` and `--extensions-dir` in a fresh folder, and never touches an installed VS Code. Before it starts, a real engine (`SCHOLAY_KIT_ENGINE`, an `engine.mjs`) makes a project through its operations on a temporary data folder and is stopped, so the extension starts the engine itself; the engine is stopped and the temporary folders removed afterwards. The unit tests of the link use the same engine; without one they are skipped and say so.

## Try it

1. Build the engine of the main repository, or use the one a project's vault carries (`.obsidian/plugins/scholay-workbench/engine.mjs` in a project the engine made).
2. `npm run package`, then in a VS Code of your own: *Extensions: Install from VSIX…* and choose `dist-vsix/scholay-workbench.vsix`.
3. Set `scholay.dataFolder` to the data folder to use (empty: the engine's default, `SCHOLAY_DATA_DIR` or the system's application data folder), and `scholay.enginePath` if the project's vault carries no engine. Try it on a copy first: the default data folder is your real one.
4. Open a project folder (the one with `scholay.project.json`). The Scholay view in the activity bar shows the project; edit a chapter and save it; type `[@` to cite.

## The family

| Repository | What it is |
| --- | --- |
| [workbench](https://github.com/scholay-workbench/workbench) | The engine, its rules and its protocol; the command line and the local service |
| [workbench-web](https://github.com/scholay-workbench/workbench-web) | The panel: one interface for the browser, the desktop application and VS Code |
| [workbench-obsidian](https://github.com/scholay-workbench/workbench-obsidian) | The Obsidian plugin |
| [workbench-desktop](https://github.com/scholay-workbench/workbench-desktop) | The desktop application |
| [workbench-vscode](https://github.com/scholay-workbench/workbench-vscode) | The VS Code extension |
| [workbench-examples](https://github.com/scholay-workbench/workbench-examples) | Sample projects |

The whole plan, with the order the lines depend on each other in, is in [workbench/ROADMAP.md](https://github.com/scholay-workbench/workbench/blob/main/ROADMAP.md).

## Licence

MIT. See `LICENSE`.
