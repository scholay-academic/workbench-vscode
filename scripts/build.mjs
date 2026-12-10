// Builds the extension into dist/extension.js (CommonJS, for VS Code's extension host) and the integration tests
// into dist/tests/. The protocol package and the catalogues are bundled in; `vscode` is the host's.
import { build } from "esbuild";

// preserveSymlinks: the protocol package is linked into node_modules (a `file:` dependency until it is published); its
// modules are named by that link in the bundle, not by where the build machine keeps the package.
const common = { bundle: true, platform: "node", target: "node20", format: "cjs", sourcemap: true, external: ["vscode"], logLevel: "info", preserveSymlinks: true, legalComments: "none" };
await build({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.js" });
await build({ ...common, entryPoints: ["tests/integration/suite.ts"], outfile: "dist/tests/suite.js" });
await build({ ...common, entryPoints: ["tests/integration/untrusted.ts"], outfile: "dist/tests/untrusted.js" });
