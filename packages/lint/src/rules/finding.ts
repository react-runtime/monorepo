// What a rule on TypeScript 7 reports, and where.
import type { Node, SourceFile } from "@typescript/native/ast"

/** A finding: where it is and what it says; lines and characters from 0, as LSP's. */
export interface Finding {
  readonly rule: string
  readonly fileName: string
  readonly start: { readonly line: number; readonly character: number }
  readonly end: { readonly line: number; readonly character: number }
  readonly message: string
  /** Information alone, shown in the editor (atom-service-chain-info); an error unset. */
  readonly severity?: "information"
}

/** A finding of `rule` at `node` of `file`. */
export const findingAt = (
  rule: string,
  file: SourceFile,
  node: Node,
  message: string,
  severity?: "information",
): Finding => ({
  rule,
  fileName: file.fileName,
  start: file.getLineAndCharacterOfPosition(node.getStart(file)),
  end: file.getLineAndCharacterOfPosition(node.end),
  message,
  ...(severity !== undefined && { severity }),
})

/** A file's path from a folder, with forward slashes; as it is when outside it. */
export const relativeTo = (folder: string, file: string): string => {
  const base = `${folder.replaceAll("\\", "/").replace(/\/$/u, "")}/`
  const path = file.replaceAll("\\", "/")
  return path.startsWith(base) ? path.slice(base.length) : path
}

/**
 * The program's file names by TypeScript's own paths for them, which a declaration's handle
 * gives: lowercased where the file system ignores case (macOS, Windows), so not to be compared
 * with a folder, a glob or a module's name as they are. A path of no file of the program is left
 * as it is.
 */
export const fileNamesByPath = (names: ReadonlyArray<string>): ((path: string) => string) => {
  const exact = new Set(names)
  const folded = new Map(names.map((name): readonly [string, string] => [name.toLowerCase(), name]))
  return (path) => (exact.has(path) ? path : (folded.get(path.toLowerCase()) ?? path))
}
