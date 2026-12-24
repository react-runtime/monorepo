// The relay bundled into dist/, untracked: relay.mjs, main.ts and what it imports (Effect among it)
// as one ES module for Node, which holds about 68 MB running against about 115 MB run from its
// TypeScript sources. The host of the rules on TypeScript 7 (@react-runtime/common-eslint-config/analysis),
// which the relay imports only when it runs TypeScript 7 of its own, is a chunk beside it, so a
// relay behind a window never loads it. Nothing is left to resolve: the image holds dist/ alone. The
// rule sets a package's analyze.config.ts names are the project's own, read from the project.
import { defineConfig } from "rolldown"

export default defineConfig({
  input: "main.ts",
  platform: "node",
  resolve: { conditionNames: ["workspace-source", "import", "node", "default"] },
  transform: { target: "node24" },
  output: {
    dir: "dist",
    entryFileNames: "relay.mjs",
    chunkFileNames: "[name].mjs",
    format: "esm",
    comments: { legal: true, annotation: false, jsdoc: false },
  },
})
