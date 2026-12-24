// How this extension is bundled for VS Code's extension host: its sources and what they import
// (Effect, and common-mcp's MCP protocol where it serves one) in one CommonJS file,
// dist/extension.cjs, the extension's `main`, which the host requires, giving it the `vscode`
// module; Node's own modules stay requires too (platform node), for VS Code's Node 24. Unminified,
// every comment but a legal one left out: with Effect's JSDoc kept the bundle came out about twice
// the size. `rolldown -c` (`pnpm run build`) reads it; each extension holds the same options.
import { defineConfig } from "rolldown"

export default defineConfig({
  input: "src/extension.ts",
  platform: "node",
  external: ["vscode"],
  transform: { target: "node24" },
  output: {
    file: "dist/extension.cjs",
    format: "cjs",
    comments: { legal: true, annotation: false, jsdoc: false },
  },
})
