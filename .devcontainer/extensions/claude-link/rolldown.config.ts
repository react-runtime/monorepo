// How this extension is bundled for VS Code's extension host: its sources and what they import
// (Effect, and common-mcp's MCP protocol where it serves one) in one CommonJS file,
// dist/extension.cjs, the extension's `main`, which the host requires, giving it the `vscode`
// module; Node's own modules stay requires too (platform node), for VS Code's Node 24. Unminified,
// every comment but a legal one left out: with Effect's JSDoc kept the bundle came out about twice
// the size. `rolldown -c` (`pnpm run build`) reads it; each extension holds the same options.
//
// The lint worker is a second file, dist/lintWorker.cjs, a script the extension forks: Node runs
// it, not the extension host, so it requires no `vscode`.
import { defineConfig } from "rolldown"

export default defineConfig([
  {
    input: "src/extension.ts",
    platform: "node",
    external: ["vscode"],
    transform: { target: "node24" },
    output: {
      file: "dist/extension.cjs",
      format: "cjs",
      comments: { legal: true, annotation: false, jsdoc: false },
      // TypeScript 7's JavaScript API imports a module dynamically; inlined, so the bundle stays
      // one file, the `main` VS Code requires (eslint-link's too).
      codeSplitting: false,
    },
  },
  {
    input: "src/lintWorker.ts",
    platform: "node",
    transform: { target: "node24" },
    output: {
      file: "dist/lintWorker.cjs",
      format: "cjs",
      comments: { legal: true, annotation: false, jsdoc: false },
      codeSplitting: false,
    },
  },
])
