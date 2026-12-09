# Roadmap: the VS Code extension

No dates are promised.

## Depends on

- The local service of the main repository (line B of [workbench/ROADMAP.md](https://github.com/scholay-workbench/workbench/blob/main/ROADMAP.md)).
- The panel ([workbench-web](https://github.com/scholay-workbench/workbench-web)), embedded in a webview (W5).

## V1. A shell over the engine

- Open a Scholay project folder: the extension starts or attaches to the engine and shows the project's state in a side bar.
- The panel's pages in a webview: Library, Citations, Output, Assistant.

## V2. Writing in the editor

- Chapters are edited in VS Code's editor; a save is taken in by the engine as a recorded version, as a person's own writing is in the vault.
- Citation keys completed from the library; a hover shows the record.
- A proposal's changes shown in VS Code's own difference view, with accept and decline.

## V3. Builds and review

- Build commands and their progress; open the PDF or Word a build made.
- Problems the citation check finds listed in the Problems panel.

## V4. The marketplace

Publication to the VS Code Marketplace and Open VSX.
