# Scholay Workbench for VS Code

学术工作台的 VS Code 扩展。

A VS Code extension for [Scholay Workbench](https://github.com/scholay-workbench/workbench), for people who write in an editor: the manuscript's chapters in VS Code's own editor, with Scholay's library, citations, versions, outputs and assistant beside them.

## State

V1 to V3 of `ROADMAP.md` are built from source and tested in a VS Code downloaded for testing, against a real engine on a temporary data folder, the panel's pages in a webview included. Nothing is published (V4). The panel's bridge carries out a host request only after the engine says it waits on the panel's connection (`host.pending`, protocol 1.1). The engine is not bundled: when no engine runs for the data folder, the extension starts the one named in its settings (`scholay.enginePath`), and no other, until the engine is released as a package (line C of the main repository). It never starts a copy it finds in a project folder: such a copy may be older than the engine that last ran for the data folder, and a folder from someone else could hold any script under that name.

The extension does not run in a folder VS Code does not trust (Restricted Mode), and the engine's and Node's paths are machine settings: a folder's own `.vscode/settings.json` cannot set them.

What it does, each by the engine's named operations:

- **Project.** When a workspace folder holds `scholay.project.json`, the extension attaches to the engine for the data folder in its settings (`engine.lock`), or starts it, over door 1 with `@scholay-workbench/protocol/socket`, and asks the engine which project the folder is (`projects.at`). The side bar shows the parts (`manuscript.overview`), what waits for a decision (held changes, open proposals: `manuscript.history`), recent versions, the citation check's counts (`citations.check`) and each purpose with its latest build (`purposes.list`, `outputs.builds`). It follows the engine's events.
- **Writing.** Chapters are edited in VS Code's own editor. A save the person makes (Save, Save All) is followed by a fixed point (`manuscript.record`): the engine's gate takes the person's writing in as a version recorded as written by hand (`acceptedVia: hand`), or holds a change made during a job or to a protected file, which the person keeps (`gate.keep`) or undoes (`gate.undo`). The extension writes no record. A save made by VS Code's auto save is not followed by one, so that a pause in typing is not a version; what it wrote is taken in at the person's next save, by *Record a version now*, or when the project next opens. Turn it off with `scholay.recordOnSave`; *Record a version now* takes a fixed point by hand. The extension does not save through `manuscript.write` (protocol 1.1), which is for a shell whose editor hands the engine the text to write: VS Code has written the chapter file by the time the extension hears of the save, so `manuscript.write` would take the writing in by the same fixed point and then find nothing to write, and it refuses during a job where the gate holds the save for the person to decide.
- **Citations.** Typing a key after `[@` or in `\cite{` offers records from `citations.candidates` (the project's scope first, then the library). Hovering a citation shows its record and page (`citations.list`, `citations.at`). Keys with no record, pages a file does not have and records with no file are in the Problems panel, where the engine found them. Hover and problems follow the saved text.
- **Proposals.** A proposal's files open in VS Code's difference view: the file as it stands beside the file as the proposal would leave it (`manuscript.preview`). Accept and decline are `manuscript.accept` and `manuscript.discard` (`changes.accept` and `changes.reject` for an assistant turn's change set).
- **Builds.** *Build…* lists the purposes the engine names; a build's steps are its progress, and it can be stopped (`outputs.build`, `outputs.builds`, `outputs.stop`). The files it made open in the system's application through the engine (`outputs.open`, which asks this interface's host function `open`); a failed build shows its log (`outputs.log`).
- **The panel.** *Open the panel*, *Open the library*, *Open the citations page*, *Open the outputs page* and *Open the assistant* show the panel of [workbench-web](https://github.com/scholay-workbench/workbench-web) (`@scholay-workbench/panel`, vendored in `vendor/panel`) in a webview, as its `docs/embedding.md` says. The page is the extension's own files, never the served door's address, under the panel's content security policy (scripts only with a nonce made fresh for each page, connections only to the door's loopback port). When no served door is open for the data folder, the extension opens one (`engine.serve`). The page reports its origin (`vscode-webview://<id>`); the extension takes only that form, and if the door it opened does not take it yet, opens the door again once with that origin added (`engine.serveStop`, `engine.serve` with `origins`, at the same port when it can), keeping one origin for the view. The session token reaches the page only in the answer to its `door` message, by `postMessage`: never in an address or in the page's HTML. The engine's host requests on the panel's connection are answered with VS Code's own dialogs: `pickFiles` and `pickSavePath` with the open and save dialogs, `confirm` with a modal message, `open` and `reveal` with the system's application and file manager; `openVault` is refused. Before any of them, the extension checks the page's word against the engine's: the page passes the request it answers (`{ id, name, connection, key }`, the key the engine gave the panel's connection in `initialize`), and the extension asks `host.pending` over its own door-1 connection with that connection and key. It carries the call out only when a request with that id and name waits there, only once (it keeps the ids it carried out until the engine stops listing them), and with the params the engine gave, never the page's: `open` and `reveal` open the path the engine checked (every link followed, no program: the engine's open guard). A wrong key, an id the engine is not waiting on, a second call for the same id and a request with no key are refused before any dialog or opening, and the engine then refuses the operation that asked. The extension keeps no list of its own of the folders or the programs it may open: that rule is the engine's. Closing the panel closes a door the extension opened. A door another program opened that does not take the webview's origin is left as it is, and the panel says so.
- **Languages.** English, Chinese and Japanese, following VS Code's display language: contributed text in `package.nls*.json`, run-time text through `t()` with the main repository's catalogues (`locales/`, copied by `npm run sync:locales -- <main repository>`) and the extension's own (`locales/vscode/`).

Not here yet, or not shown:

- **What the extension does in the panel's place.** Three things the panel's webview build (`bed9c5a`) does not do in VS Code 1.149, found here and done by one nonced script of the extension's that runs before the panel's (`src/panel-page.ts`): VS Code gives `webview.cspSource` as two sources (`'self' https://*.vscode-cdn.net`), which the panel's `webviewHtml` refuses, so the extension passes the one its files are under; VS Code sets `window.parent = window` in the page, so the panel's check of a message's source refused every answer the extension posted ("The extension did not answer door"), and the script hands on a message from the page's own origin and from a window other than the page with no source, dropping any other; and VS Code cancels every click on a link in a webview (it scrolls to a fragment instead), so the panel's own `#/` links did not move the page, and the script sets the address's fragment for such a link. Each belongs in the panel; the extension's script goes once the panel does them.
- That the webview's origin stays the same from one panel to the next is not relied on and not tested: a panel whose origin differs makes the extension open the door again once.
- A change held during a job is answered (keep, undo) but was not produced in the tests: a job is an assistant turn, which needs an agent. A held change to a protected file is produced and kept in the tests; `gate.undo` is not tested.
- An assistant turn's change set takes the `changes.*` operations; the tests cover proposals of their own only.
- Stopping a build (the progress notification's cancel, `outputs.stop`) is not tested.

## Build

Node 23.3 or later.

```sh
npm install
npm run build     # esbuild: dist/extension.js (and dist/tests/)
SCHOLAY_KIT_ENGINE=/path/to/engine.mjs npm run check   # type check, i18n check, unit tests
SCHOLAY_KIT_ENGINE=/path/to/engine.mjs SCHOLAY_PLAYWRIGHT=/path/to/node_modules/playwright npm test   # integration tests in a VS Code downloaded for testing
npm run package   # dist-vsix/scholay-workbench.vsix, not published
```

Two packages that are not published yet are vendored, built, in this repository, and `package.json` names them as `file:vendor/…`, so `npm ci` works in any clone:

- `vendor/protocol`: `@scholay-workbench/protocol`, built from `packages/protocol` of the public [workbench](https://github.com/scholay-workbench/workbench) by `npm run sync:protocol -- <a checkout of it>` (with this repository's TypeScript, in a temporary folder). `vendor/protocol/LICENSE` names the commit. The copy now vendored, protocol 1.1.0, was built the same way from the public tree as exported for publication, before a commit of that repository held it, so its `LICENSE` names no commit; the script is run again against the public checkout once the tree is pushed.
- `vendor/panel`: `@scholay-workbench/panel`, built from the public [workbench-web](https://github.com/scholay-workbench/workbench-web) by `npm run sync:panel -- <a checkout of it>`: its committed state is built with its own `pack:panel` in a temporary folder (nothing is written into the checkout), and only what the extension uses is kept (the webview build, `webview-html`, the licences and `docs/`). `vendor/panel/SOURCE.txt` names the commit.

Each script refuses a checkout none of whose remotes is the public repository. After either, run `npm install`. They move to the published packages once those are.

`npm test` downloads a VS Code for testing into `SCHOLAY_VSCODE_TEST_CACHE` (by default `.vscode-test` in this checkout), starts it with its own `--user-data-dir` and `--extensions-dir` in a fresh short folder under `SCHOLAY_TEST_TMP` (by default the system's temporary folder; VS Code's IPC socket lives in the profile, and a socket path may not pass 103 bytes on macOS), and never touches an installed VS Code. Before it starts, a real engine (`SCHOLAY_KIT_ENGINE`, an `engine.mjs`; required) makes a project through its operations on a temporary data folder and is stopped, so the extension starts the engine itself; the engine is stopped and the temporary folders removed afterwards. Every engine the tests start keeps its projects and library folders inside its temporary data folder (`SCHOLAY_PROJECTS_ROOT`, `SCHOLAY_LIBRARY_ROOT`).

The panel's webview is driven from outside VS Code when `SCHOLAY_PLAYWRIGHT` names a Playwright package folder (`…/node_modules/playwright`): the test instance gets a remote debugging port on the loopback address, and Playwright connects to its window, finds the panel's page in the webview, follows one of the panel's links, clicks *Import files…* in the library, answers VS Code's own file dialog (the simple dialog, drawn in the window) with a PDF, and clicks the record's *Open the file*. The suite checks against the engine that the record is in the library and that the engine's `open` came through the panel, passed the `host.pending` check and named the file in the test's library folder (the opener notes the path instead of starting an application). With or without Playwright, a connection of the test's own stands for a page: it answers `open` for `outputs.open` and hands the request to the extension's bridge with a path of its own; the suite checks that the extension opened the engine's path once and refused the same id a second time, and that a made-up id, a wrong key, a key given for another connection, a request with no key and a name that is not the request's are refused with nothing shown or opened. Screenshots go to `SCHOLAY_TEST_OUT`. Without `SCHOLAY_PLAYWRIGHT`, the panel is opened and its connection checked, and the driven test says it is skipped. A second run turns workspace trust on, installs the packaged extension into its own extensions folder, opens a folder that is not trusted and that names a script of its own as the engine, and checks that the extension stays inactive and nothing starts. The unit tests of the link use the same engine; without `SCHOLAY_KIT_ENGINE` they are skipped and say so.

An engine the extension starts writes its output to `engine.log` in the extension's log folder (VS Code's *Developer: Open Extension Logs Folder*), not to pipes held by the window, since the engine outlives it.

## Try it

1. Build the engine of the main repository (`npm run build` there). Use that build, the same one or newer than the engine that last ran for the data folder; do not use a copy from a project's or a vault's `.obsidian` folder, which may be older.
2. `npm run package`, then in a VS Code of your own: *Extensions: Install from VSIX…* and choose `dist-vsix/scholay-workbench.vsix`.
3. In the user settings (not a workspace's), set `scholay.enginePath` to that `engine.mjs`, and `scholay.dataFolder` to the data folder to use (empty: the engine's default, `SCHOLAY_DATA_DIR` or the system's application data folder). Try it on a copy first: the default data folder is your real one. When an engine already runs for the data folder (Obsidian started it), the extension attaches to it and starts nothing.
4. Open a project folder (the one with `scholay.project.json`) and trust it. The Scholay view in the activity bar shows the project; edit a chapter and save it; type `[@` to cite. *Scholay: Open the panel* (or the window button in the view's title) shows the panel's pages.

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
