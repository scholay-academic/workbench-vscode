# Roadmap: the VS Code extension

No dates are promised.

## Depends on

- The local service of the main repository (line B of [workbench/ROADMAP.md](https://github.com/scholay-workbench/workbench/blob/main/ROADMAP.md)).
- The panel ([workbench-web](https://github.com/scholay-workbench/workbench-web)), embedded in a webview (W5).

## Status

| Step | State |
| --- | --- |
| V1 | Side bar built and tested (2026-12-09). Since the review of 2026-12-09: the engine is only the one the settings name (never a copy found in a project folder), the extension does not run in a folder that is not trusted, and a workspace cannot name the engine or Node. The panel's pages in a webview built and tested (2026-12-09, against the panel at workbench-web `bed9c5a`). Its host-request bridge checks each request from the page with the engine's `host.pending` (protocol 1.1) and carries out the engine's params, once; the extension's own list of folders and programs is gone, the engine's open guard being the rule, applied again by the extension as the last step before it opens or shows any path (the protocol's `checkBeforeOpening`, protocol 1.1.0 from the public workbench `4025b54`) (its macOS list holds `.py` and `.pyw`, which the extension's list had refused; `.rb`, `.pl` and `.php`, which open in an editor on macOS, it does not) |
| V2 | Built and tested (2026-12-09). Only a save the person makes is a version, not one auto save makes; it is recorded as written by hand (`manuscript.record`, `acceptedVia: hand`). `manuscript.write` (protocol 1.1) is not used: VS Code writes the file itself, so the fixed point is what records it. A held change to a protected file is produced and kept in the tests; a change held during a job (an assistant turn), `gate.undo`, and an assistant turn's change set (`changes.accept`, `changes.reject`) are answered but not produced in the tests |
| V3 | Built and tested (2026-12-09): web page, PDF and Word builds of a sample project, the step names the progress showed, and a failed build's log. Stopping a build (`outputs.stop`, from the progress notification's cancel) is not tested |
| V4 | Not started: nothing is published |

Tested means: the integration tests in a VS Code downloaded for testing (1.149.1 on macOS arm64), with a real engine on a temporary data folder and a project the engine made, and a second run with workspace trust on, a folder that is not trusted and the packaged extension installed. Not tried on Linux or Windows, in a VS Code shown in Chinese or Japanese (started with `--locale`), or on a real project.

Tested for the panel: the integration tests open the webview, see the door take the webview's origin and the panel connect with the token it was posted, and drive the webview from outside with Playwright over the test instance's debugging port: one of the panel's links, *Import files…* answered with VS Code's own file dialog (the engine's `pickFiles` on the panel's connection), and *Open the file* (the engine's `open`, checked with `host.pending`, the path noted, no application started). A connection of the test's own standing for a page shows a waiting request carried out once with the engine's path, not the page's; a made-up id, a wrong key, a key for the panel's own connection given by another connection (the test fails if the panel's connection is not open), a request with no key, and a genuine waiting `open` passed off as a `reveal` (refused at the engine's list) are refused with nothing shown or opened. Outputs that would run a program (a `.command`, a `.py`, a plain file with the execute bit, and a link named `.pdf` that leads to the `.command`, planted as an assistant could plant them in a build record) are refused by the engine on `outputs.open`: no host request waits and nothing reaches VS Code's opener. Files changed after the engine's check, in the moment before the extension opens them, are refused by the extension's own check: a page's stand-in receives the engine's `open` and, before handing it on, sets the execute bit of a plain file (a refused program) or replaces a PDF with a link to a `.command` (a swapped link); the request is answered with the extension's error and nothing reaches VS Code's opener. A PDF replaced by a link to another PDF (a plain document) is opened at the path the check answers. From the extension's own connection, an output reached through a link is shown at its resolved path, and a chapter row's command refuses a program and opens a chapter. A refused origin and the door closed with the panel are tested too. `pickSavePath`, `confirm` and `reveal` from the panel are not produced in the tests.

Asked of the engine: a listing of the open proposals. The engine gives their count (`manuscript.overview`) but not the rows, so the side bar picks them from `manuscript.history` with the filter the engine uses for the count.

## V1. A shell over the engine

- Open a Scholay project folder: the extension starts or attaches to the engine and shows the project's state in a side bar. **Done.**
- The panel's pages in a webview: Library, Citations, Output, Assistant. **Done** (the panel vendored in `vendor/panel`, loaded as the extension's own files under its nonce policy; the door opened with the webview's origin; the token given only by `postMessage`; host requests checked with `host.pending` and answered with VS Code's dialogs and the engine's params). Asked of the panel (W5): take VS Code's `webview.cspSource` as given, take the extension's messages although VS Code sets `window.parent = window`, and move the page on its own `#/` links although VS Code cancels link clicks; the extension does these in a script of its own until the panel does (README, "Not here yet, or not shown").

## V2. Writing in the editor

- Chapters are edited in VS Code's editor; a save is taken in by the engine as a recorded version, as a person's own writing is in the vault. **Done** (`manuscript.record` after a save the person makes, not after auto save; held changes kept or undone through `gate.keep` and `gate.undo`).
- Citation keys completed from the library; a hover shows the record. **Done** (`citations.candidates`, `citations.list`, `citations.at`; hover follows the saved text).
- A proposal's changes shown in VS Code's own difference view, with accept and decline. **Done.**

## V3. Builds and review

- Build commands and their progress; open the PDF or Word a build made. **Done.**
- Problems the citation check finds listed in the Problems panel. **Done.**

## V4. The marketplace

Publication to the VS Code Marketplace and Open VSX. Not started; `npm run package` makes a `.vsix` that is not published. Before anything is released, the vendored copies must be made again from public commits: `vendor/protocol` (protocol 1.1.0) is built from the public workbench checkout at `4025b54` (branch `platform-wave-1`), which is not yet pushed; `vendor/panel` is from workbench-web `bed9c5a`, which is not yet pushed. Run `npm run sync:protocol` against the public workbench checkout and `npm run sync:panel` against a pushed commit of workbench-web once both are published. Waits for the engine's release (line C of the main repository), so the extension can fetch an engine instead of needing one set.
