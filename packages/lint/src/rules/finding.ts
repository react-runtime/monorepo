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
