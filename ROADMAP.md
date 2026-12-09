# Roadmap: the VS Code extension

No dates are promised.

## Depends on

- The local service of the main repository (line B of [workbench/ROADMAP.md](https://github.com/scholay-workbench/workbench/blob/main/ROADMAP.md)).
- The panel ([workbench-web](https://github.com/scholay-workbench/workbench-web)), embedded in a webview (W5).

## Status

| Step | State |
| --- | --- |
| V1 | Side bar built and tested (2026-12-09); the panel's pages in a webview wait for W5 |
| V2 | Built and tested (2026-12-09); held changes and an assistant turn's change set answered but not produced in the tests |
| V3 | Built and tested (2026-12-09): web page, PDF and Word builds of a sample project |
| V4 | Not started: nothing is published |

Tested means: the integration tests in a VS Code downloaded for testing (1.149.1 on macOS arm64), with a real engine on a temporary data folder and a project the engine made. Not tried on Linux or Windows, in a VS Code shown in Chinese or Japanese, or on a real project.

## V1. A shell over the engine

- Open a Scholay project folder: the extension starts or attaches to the engine and shows the project's state in a side bar. **Done.**
- The panel's pages in a webview: Library, Citations, Output, Assistant. **Waits for W5.** Opening the served door's address in a webview is left out: the token is never put in an address, and the sign-in page's cookie (`SameSite=Strict`) would not be sent from a frame inside a webview (reasoned, not tried). The panel is to be loaded as the extension's local resources, given the token by `postMessage`, with the webview's origin allowed by the door.

## V2. Writing in the editor

- Chapters are edited in VS Code's editor; a save is taken in by the engine as a recorded version, as a person's own writing is in the vault. **Done** (`manuscript.record` after a save; held changes kept or undone through `gate.keep` and `gate.undo`).
- Citation keys completed from the library; a hover shows the record. **Done** (`citations.candidates`, `citations.list`, `citations.at`; hover follows the saved text).
- A proposal's changes shown in VS Code's own difference view, with accept and decline. **Done.**

## V3. Builds and review

- Build commands and their progress; open the PDF or Word a build made. **Done.**
- Problems the citation check finds listed in the Problems panel. **Done.**

## V4. The marketplace

Publication to the VS Code Marketplace and Open VSX. Not started; `npm run package` makes a `.vsix` that is not published. Waits for the engine's release (line C of the main repository), so the extension can fetch an engine instead of needing one set.
