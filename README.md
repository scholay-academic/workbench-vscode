# Scholay Workbench for VS Code

学术工作台的 VS Code 扩展。

A VS Code extension for [Scholay Workbench](https://github.com/scholay-workbench/workbench), for people who write in an editor: the manuscript's chapters in VS Code's own editor, with Scholay's library, citations, versions, outputs and assistant beside them.

## State

V1 to V3 of `ROADMAP.md` are built from source and tested in a VS Code downloaded for testing, against a real engine on a temporary data folder. Nothing is published (V4). The engine is not bundled: when no engine runs for the data folder, the extension starts the one named in its settings (`scholay.enginePath`), and no other, until the engine is released as a package (line C of the main repository). It never starts a copy it finds in a project folder: such a copy may be older than the engine that last ran for the data folder, and a folder from someone else could hold any script under that name.

The extension does not run in a folder VS Code does not trust (Restricted Mode), and the engine's and Node's paths are machine settings: a folder's own `.vscode/settings.json` cannot set them.

What it does, each by the engine's named operations:

- **Project.** When a workspace folder holds `scholay.project.json`, the extension attaches to the engine for the data folder in its settings (`engine.lock`), or starts it, over door 1 with `@scholay-workbench/protocol/socket`, and asks the engine which project the folder is (`projects.at`). The side bar shows the parts (`manuscript.overview`), what waits for a decision (held changes, open proposals: `manuscript.history`), recent versions, the citation check's counts (`citations.check`) and each purpose with its latest build (`purposes.list`, `outputs.builds`). It follows the engine's events.
- **Writing.** Chapters are edited in VS Code's own editor. A save the person makes (Save, Save All) is followed by a fixed point (`manuscript.record`): the engine's gate takes the person's writing in as a version, or holds a change made during a job or to a protected file, which the person keeps (`gate.keep`) or undoes (`gate.undo`). The extension writes no record. A save made by VS Code's auto save is not followed by one, so that a pause in typing is not a version; what it wrote is taken in at the person's next save, by *Record a version now*, or when the project next opens. Turn it off with `scholay.recordOnSave`; *Record a version now* takes a fixed point by hand.
- **Citations.** Typing a key after `[@` or in `\cite{` offers records from `citations.candidates` (the project's scope first, then the library). Hovering a citation shows its record and page (`citations.list`, `citations.at`). Keys with no record, pages a file does not have and records with no file are in the Problems panel, where the engine found them. Hover and problems follow the saved text.
- **Proposals.** A proposal's files open in VS Code's difference view: the file as it stands beside the file as the proposal would leave it (`manuscript.preview`). Accept and decline are `manuscript.accept` and `manuscript.discard` (`changes.accept` and `changes.reject` for an assistant turn's change set).
- **Builds.** *Build…* lists the purposes the engine names; a build's steps are its progress, and it can be stopped (`outputs.build`, `outputs.builds`, `outputs.stop`). The files it made open in the system's application through the engine (`outputs.open`, which asks this interface's host function `open`); a failed build shows its log (`outputs.log`).
- **Languages.** English, Chinese and Japanese, following VS Code's display language: contributed text in `package.nls*.json`, run-time text through `t()` with the main repository's catalogues (`locales/`, copied by `npm run sync:locales -- <main repository>`) and the extension's own (`locales/vscode/`).

Not here yet:

- **The panel in a webview** (Library, Citations, Output, Assistant; W5 of workbench-web). A command that opens the served door's address in a webview is left out on purpose: the door takes its token only in a header, a WebSocket subprotocol or its sign-in page, never in an address, and the sign-in page's cookie is `SameSite=Strict`, which a browser does not send to a frame inside another site's page, as a webview's page is (reasoned from the door's design and the cookie rule; not tried). The way that works without a token in an address is the panel loaded as the extension's own local resources, given the token by `postMessage` and allowed by the door as the webview's origin (`--origin vscode-webview://…`). That waits for the panel's embedding package (W5).
- A change held during a job is answered (keep, undo) but was not produced in the tests: a job is an assistant turn, which needs an agent. A held change to a protected file is produced and kept in the tests; `gate.undo` is not tested.
- An assistant turn's change set takes the `changes.*` operations; the tests cover proposals of their own only.
- Stopping a build (the progress notification's cancel, `outputs.stop`) is not tested.

## Build

Node 23.3 or later.

```sh
npm install
npm run build     # esbuild: dist/extension.js (and dist/tests/)
SCHOLAY_KIT_ENGINE=/path/to/engine.mjs npm run check   # type check, i18n check, unit tests
SCHOLAY_KIT_ENGINE=/path/to/engine.mjs npm test        # integration tests in a VS Code downloaded for testing
npm run package   # dist-vsix/scholay-workbench.vsix, not published
```

`@scholay-workbench/protocol` is taken from a local build of the main repository's `packages/protocol` (`file:` in `package.json`, a path on the machine that made this checkout); it moves to the npm package once that is published. Until then `package-lock.json` records that path relative to the checkout, so `npm ci` fails in a checkout elsewhere ("Missing: @scholay-workbench/protocol from lock file"): point the `file:` dependency at your own build of `packages/protocol` and run `npm install`, which rewrites the lock. The bundle names the package by its place in `node_modules`, not by the build machine's path; the packaged `package.json` still carries the `file:` path until then.

`npm test` downloads a VS Code for testing into `SCHOLAY_VSCODE_TEST_CACHE` (by default `.vscode-test` in this checkout), starts it with its own `--user-data-dir` and `--extensions-dir` in a fresh short folder under the system's temporary folder (VS Code's IPC socket lives in the profile, and a socket path may not pass 103 bytes on macOS), and never touches an installed VS Code. Before it starts, a real engine (`SCHOLAY_KIT_ENGINE`, an `engine.mjs`; required) makes a project through its operations on a temporary data folder and is stopped, so the extension starts the engine itself; the engine is stopped and the temporary folders removed afterwards. A second run turns workspace trust on, installs the packaged extension into its own extensions folder, opens a folder that is not trusted and that names a script of its own as the engine, and checks that the extension stays inactive and nothing starts. The unit tests of the link use the same engine; without `SCHOLAY_KIT_ENGINE` they are skipped and say so.

An engine the extension starts writes its output to `engine.log` in the extension's log folder (VS Code's *Developer: Open Extension Logs Folder*), not to pipes held by the window, since the engine outlives it.

## Try it

1. Build the engine of the main repository (`npm run build` there). Use that build, the same one or newer than the engine that last ran for the data folder; do not use a copy from a project's or a vault's `.obsidian` folder, which may be older.
2. `npm run package`, then in a VS Code of your own: *Extensions: Install from VSIX…* and choose `dist-vsix/scholay-workbench.vsix`.
3. In the user settings (not a workspace's), set `scholay.enginePath` to that `engine.mjs`, and `scholay.dataFolder` to the data folder to use (empty: the engine's default, `SCHOLAY_DATA_DIR` or the system's application data folder). Try it on a copy first: the default data folder is your real one. When an engine already runs for the data folder (Obsidian started it), the extension attaches to it and starts nothing.
4. Open a project folder (the one with `scholay.project.json`) and trust it. The Scholay view in the activity bar shows the project; edit a chapter and save it; type `[@` to cite.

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
