#!/usr/bin/env node
// The editor's TypeScript 7, the build the workspace type-checks and emits with
// (lib/typescript7.mts' executable()): `node_modules/.typescript7/tsc` at the workspace's root, a
// small script running that executable, which VS Code's TypeScript 7 (the TypeScript Native
// Preview extension) runs as its language server, `js/ts.tsdk.path` in .vscode/settings.json
// naming the folder. The root's postinstall writes it again after every install, so an upgrade of
// @effect/tsgo reaches the editor. Where @effect/tsgo is not installed, it writes nothing.
//
// A language server (`--lsp`) collects once its heap is 1.5x what it holds in use (GOGC=50), as
// ESLint's Node does (the lint config's --heap-growing-percent=50); anything else runs Go's
// default, and a GOGC already set is kept. The script execs the executable by its own path, so it
// finds its standard library beside it.
import fs from "node:fs"
import path from "node:path"
import { executable } from "../lib/typescript7.mts"

/** The executable, or nothing where @effect/tsgo or its platform's build is not installed. */
const found = ((): string | undefined => {
  try {
    const file = executable()
    return fs.existsSync(file) ? file : undefined
  } catch {
    return undefined
  }
})()

/** The script standing for `executable`: GOGC=50 for a language server, Go's default otherwise. */
const script = (executable: string): string =>
  [
    "#!/bin/sh",
    "# Written by @react-runtime/common-tsconfig's bin/editor.mts (the root's postinstall): the",
    "# workspace's TypeScript 7, Effect's build; a language server collects at 1.5x what it holds.",
    'case " $* " in',
    `  *" --lsp "*) GOGC="\${GOGC:-50}"; export GOGC ;;`,
    "esac",
    `exec ${JSON.stringify(executable)} "$@"`,
    "",
  ].join("\n")

if (found !== undefined) {
  const folder = path.join(process.cwd(), "node_modules", ".typescript7")
  const file = path.join(folder, path.basename(found))
  fs.mkdirSync(folder, { recursive: true })
  fs.rmSync(file, { force: true })
  fs.writeFileSync(file, script(found), { mode: 0o755 })
}
