// How this extension is bundled for VS Code's extension host, as the other local extensions are:
// its sources and what they import (Effect, TypeScript 7's JavaScript API) in one CommonJS file,
// dist/extension.cjs, the extension's `main`, which the host requires, giving it the `vscode`
// module; Node's own modules stay requires (platform node), for VS Code's Node 24. Unminified,
// every comment but a legal one left out. `rolldown -c` (`pnpm run build`) reads it.
import { defineConfig } from "rolldown"

export default defineConfig({
  input: "src/extension.ts",
  platform: "node",
  external: ["vscode"],
  // The host, @react-runtime/common-eslint-config/analysis, bundled from its sources; the rule sets a
  // package's analyze.config.ts names it loads from the workspace as it runs (its config.ts).
  resolve: { conditionNames: ["workspace-source", "import", "node", "default"] },
  transform: { target: "node24" },
  output: {
    file: "dist/extension.cjs",
    format: "cjs",
    // TypeScript 7's JavaScript API imports a module dynamically; inlined, so the bundle stays one
    // file, the `main` VS Code requires.
    codeSplitting: false,
    comments: { legal: true, annotation: false, jsdoc: false },
  },
})
