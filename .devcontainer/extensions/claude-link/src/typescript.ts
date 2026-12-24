// TypeScript 7's diagnostics of a file over an API session on its server. No VS Code here.
//
// * The files its imports resolve to are looked for on disk, and those gone are told to a
// * snapshot derived for the read: the server
// * learns of a deletion only from VS Code's watcher, a moment later (a new file took about 1.6 s
// * to reach its project), and until then it reads the file it holds of one deleted, so
// * an importer read in that gap had no errors, its import of a file gone answered as fine.
// * Measured on a server never told (typescript.test.ts' case): its own snapshot kept the
// * importer clean, one derived with the file noted deleted (`fileNotifications.deleted`) reported
// * TS2307, Claude Code's copy laid over it too, the server's snapshot left as it was; the
// * importer's three imports resolved in 2.7 ms, the derived snapshot made in 1.8 ms. A file gone
// * deeper down breaks the file between, where TypeScript reports it; a file in a node_modules is
// * not looked for (a package install's churn is no move of the workspace's).
import fs from "node:fs"
import type { API, Program, Snapshot } from "@typescript/native/async"
import { flattenDiagnosticMessage } from "@typescript/native/async"
import { isStringLiteralLikeNode } from "@typescript/native/ast/is"

import { diagnostic } from "./lsp.ts"

/** A file's diagnostics as read, with the files its imports resolve to, gone ones among them. */
export interface Checked {
  readonly items: ReadonlyArray<unknown>
  readonly imports: ReadonlyArray<string>
}

/** Whether `file` is on disk. */
const onDisk = async (file: string): Promise<boolean> => {
  try {
    await fs.promises.stat(file)
    return true
  } catch {
    return false
  }
}

/** The files the imports of `file` resolve to in `program`, none in a node_modules. */
export const importsOf = async (program: Program, file: string): Promise<ReadonlyArray<string>> => {
  const source = await program.getSourceFile(file)
  if (source === undefined) return []
  const resolved = await Promise.all(
    source.imports
      .filter(isStringLiteralLikeNode)
      .map(async (specifier) => program.getResolvedModuleFromModuleSpecifier(specifier, file)),
  )
  return [
    ...new Set(
      resolved
        .filter((module) => module !== undefined)
        .map((module) => module.resolvedFileName)
        .filter((resolvedFile) => !resolvedFile.includes("/node_modules/")),
    ),
  ]
}

/** The syntactic, semantic (Effect's among them) and suggestion diagnostics of `file` in `program`. */
const read = async (program: Program, file: string): Promise<ReadonlyArray<unknown>> => {
  const found = await Promise.all([
    program.getSyntacticDiagnostics(file),
    program.getSemanticDiagnostics(file),
    program.getSuggestionDiagnostics(file),
  ])
  return found.flat().map((each) => diagnostic(each, flattenDiagnosticMessage(each, "\n")))
}

/**
 * The diagnostics of `file` in `program` of `snapshot`, read on a snapshot derived from it with
 * the files its imports resolve to that are gone from disk noted deleted, when there are any.
 */
const checked = async (snapshot: Snapshot, program: Program, file: string): Promise<Checked> => {
  const imports = await importsOf(program, file)
  const present = await Promise.all(imports.map(onDisk))
  const gone = imports.filter((_, index) => present[index] !== true)
  if (gone.length === 0) return { items: await read(program, file), imports }
  await using told = await snapshot.update({
    fileNotifications: { deleted: gone },
    ensurePrograms: true,
  })
  const holding = await told.getDefaultProjectForFile(file)
  if (holding === undefined) throw new Error(`no TypeScript project holds ${file}`)
  return { items: await read(holding.program, file), imports }
}

/**
 * TypeScript 7's diagnostics of `file`, of `text` (Claude Code's copy), at once: the server's
 * current snapshot as it is when its copy reads `text` and a tsconfig's project holds the file,
 * else Claude Code's copy laid over it, a snapshot derived from it (`update`: the copy as a
 * file-system layer, the file noted as changed, or as created and opened when no tsconfig's project
 * holds it yet, so their `include`s take it in), which the server never adopts; both released once
 * read; either checked on disk for what its imports resolve to (above). Without `text`, the
 * server's snapshot as it is.
 * Measured on the editor's server: a changed file laid over in 24 ms and read in 59, a
 * new file never on disk in 337 ms and 16, in its tsconfig's project with Effect's diagnostics as
 * `tsc` reports them, the server's own snapshot left as it was.
 */
export const diagnosticsOf = async (
  api: API<true>,
  file: string,
  text: string | undefined,
): Promise<Checked> => {
  await using current = await api.getCurrentLanguageServerSnapshot()
  const project = await current.getDefaultProjectForFile(file)
  const source = project === undefined ? undefined : await project.program.getSourceFile(file)
  const configured = project?.configFileName !== undefined && source !== undefined
  if (text === undefined || (configured && source.text === text)) {
    if (project === undefined) throw new Error(`no TypeScript project holds ${file}`)
    // Awaited here, so `current` is released only once it has been read.
    return await checked(current, project.program, file)
  }
  await using laid = await current.update({
    fileSystem: { kind: "layer", files: { [file]: text } },
    ...(configured
      ? { fileNotifications: { changed: [file] } }
      : { fileNotifications: { created: [file] }, openFiles: [file] }),
    ensurePrograms: true,
  })
  const holding = await laid.getDefaultProjectForFile(file)
  if (holding === undefined) throw new Error(`no TypeScript project holds ${file}`)
  return await checked(laid, holding.program, file)
}
