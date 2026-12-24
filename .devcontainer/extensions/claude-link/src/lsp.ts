// VS Code's answers in the Language Server Protocol's shapes: what relay-claude-common hands Claude
// Code when this window answers for it (link.ts). VS Code's objects are classes that do not
// serialize as the protocol reads them (a Range is written as a pair of positions, a Uri as its
// parts, a SymbolKind counts from 0 where the protocol's counts from 1), so each is copied out
// field by field. Plain shapes in, so the tests need no VS Code.

/** A position in a document: a 0-based line and UTF-16 character, as both VS Code and LSP count. */
export interface Position {
  readonly line: number
  readonly character: number
}

/** A range in a document. */
export interface Range {
  readonly start: Position
  readonly end: Position
}

/** A Uri: what it is written as. */
export interface UriLike {
  readonly toString: () => string
}

/** A place in a file (VS Code's Location). */
export interface LocationLike {
  readonly uri: UriLike
  readonly range: Range
}

/** A place in a file, with the part of it the name spans (VS Code's LocationLink). */
export interface LocationLinkLike {
  readonly targetUri: UriLike
  readonly targetRange: Range
  readonly targetSelectionRange?: Range | undefined
}

/** A piece of a hover: a MarkdownString (its value), a MarkedString's code, or plain text. */
export type Marked = string | { readonly value: string; readonly language?: string | undefined }

/** A hover, as one provider answered it. */
export interface HoverLike {
  readonly contents: ReadonlyArray<Marked>
  readonly range?: Range | undefined
}

/** A symbol of a document, with what it holds (VS Code's DocumentSymbol). */
export interface DocumentSymbolLike {
  readonly name: string
  readonly detail?: string | undefined
  readonly kind: number
  readonly tags?: ReadonlyArray<number> | undefined
  readonly range: Range
  readonly selectionRange: Range
  readonly children: ReadonlyArray<DocumentSymbolLike>
}

/** A symbol and where it is (VS Code's SymbolInformation). */
export interface SymbolInformationLike {
  readonly name: string
  readonly kind: number
  readonly tags?: ReadonlyArray<number> | undefined
  readonly containerName?: string | undefined
  readonly location: LocationLike
}

/** A function, method or constructor in a call hierarchy (VS Code's CallHierarchyItem). */
export interface CallHierarchyItemLike {
  readonly name: string
  readonly kind: number
  readonly tags?: ReadonlyArray<number> | undefined
  readonly detail?: string | undefined
  readonly uri: UriLike
  readonly range: Range
  readonly selectionRange: Range
}

/** A position as the protocol has it. */
export const position = ({ line, character }: Position): Position => ({ line, character })

/** A range as the protocol has it. */
export const range = ({ start, end }: Range): Range => ({
  start: position(start),
  end: position(end),
})

/** A place as the protocol's Location: a link's name, else its whole target. */
export const location = (
  found: LocationLike | LocationLinkLike,
): { readonly uri: string; readonly range: Range } =>
  "targetUri" in found
    ? {
        uri: found.targetUri.toString(),
        range: range(found.targetSelectionRange ?? found.targetRange),
      }
    : { uri: found.uri.toString(), range: range(found.range) }

/** A piece of a hover as Markdown: code fenced in its language. */
const markdownOf = (content: Marked): string => {
  if (typeof content === "string") return content
  return content.language === undefined
    ? content.value
    : `\`\`\`${content.language}\n${content.value}\n\`\`\``
}

/**
 * The hovers every provider answered as the protocol's one: their Markdown in the order VS Code
 * gave it, apart by rules, the first's range. None when none answered.
 */
export const hover = (
  hovers: ReadonlyArray<HoverLike>,
): {
  readonly contents: { readonly kind: "markdown"; readonly value: string }
  readonly range?: Range
} | null => {
  const value = hovers
    .flatMap((each) => each.contents.map(markdownOf))
    .filter((text) => text.trim() !== "")
    .join("\n\n---\n\n")
  if (value === "") return null
  const first = hovers.find((each) => each.range !== undefined)?.range
  return {
    contents: { kind: "markdown", value },
    ...(first !== undefined && { range: range(first) }),
  }
}

/** VS Code's SymbolKind as the protocol's: one more (File is 0 in VS Code, 1 in LSP). */
export const symbolKind = (kind: number): number => kind + 1

/** Tags, when there are any. */
const tagsOf = (
  tags: ReadonlyArray<number> | undefined,
): { readonly tags?: ReadonlyArray<number> } =>
  tags !== undefined && tags.length > 0 ? { tags: [...tags] } : {}

/** A symbol of a document as the protocol's DocumentSymbol, what it holds too. */
export const documentSymbol = (symbol: DocumentSymbolLike): unknown => ({
  name: symbol.name,
  ...(symbol.detail !== undefined && symbol.detail !== "" && { detail: symbol.detail }),
  kind: symbolKind(symbol.kind),
  ...tagsOf(symbol.tags),
  range: range(symbol.range),
  selectionRange: range(symbol.selectionRange),
  children: symbol.children.map(documentSymbol),
})

/** A symbol and its place as the protocol's SymbolInformation. */
export const symbolInformation = (symbol: SymbolInformationLike): unknown => ({
  name: symbol.name,
  kind: symbolKind(symbol.kind),
  ...tagsOf(symbol.tags),
  location: location(symbol.location),
  ...(symbol.containerName !== undefined &&
    symbol.containerName !== "" && { containerName: symbol.containerName }),
})

/** Whether VS Code answered a document's symbols as a tree (DocumentSymbol) rather than a list. */
const isTree = (symbol: DocumentSymbolLike | SymbolInformationLike): symbol is DocumentSymbolLike =>
  "selectionRange" in symbol && "children" in symbol

/** Whether VS Code answered a symbol with its place (SymbolInformation). */
const isPlaced = (
  symbol: DocumentSymbolLike | SymbolInformationLike,
): symbol is SymbolInformationLike => "location" in symbol

/**
 * A document's symbols as the protocol's: a tree when VS Code answered one (its answers are often
 * both shapes at once), else a list.
 */
export const documentSymbols = (
  found: ReadonlyArray<DocumentSymbolLike | SymbolInformationLike>,
): ReadonlyArray<unknown> =>
  found.every(isTree) ? found.map(documentSymbol) : found.filter(isPlaced).map(symbolInformation)

/**
 * A call hierarchy item as the protocol's, its `data` the key this window keeps the item by: the
 * calls in and out are asked of VS Code with its own item, which a copy is not.
 */
export const callHierarchyItem = (item: CallHierarchyItemLike, key: string): unknown => ({
  name: item.name,
  kind: symbolKind(item.kind),
  ...tagsOf(item.tags),
  ...(item.detail !== undefined && item.detail !== "" && { detail: item.detail }),
  uri: item.uri.toString(),
  range: range(item.range),
  selectionRange: range(item.selectionRange),
  data: { link: key },
})

/** The key a call hierarchy item the protocol hands back carries, if it is one of ours. */
export const keyOf = (item: unknown): string | undefined => {
  const data: unknown =
    typeof item === "object" && item !== null ? Reflect.get(item, "data") : undefined
  const key: unknown =
    typeof data === "object" && data !== null ? Reflect.get(data, "link") : undefined
  return typeof key === "string" ? key : undefined
}

/** One of the rules' findings, as eslint-link's `eslint-link.findings` command answers it. */
export interface FindingLike {
  readonly rule: string
  readonly message: string
  readonly severity: string
  readonly start: Position
  readonly end: Position
}

/**
 * The rules' errors among a file's findings, in the shape relay-claude-common pushes them in when
 * it judges them itself (relay.ts's diagnosticOf): each rule's full name split, its rule set's name
 * the source and its own the code; its information findings left out, as the relay never reported
 * them.
 */
export const rulesErrors = (findings: ReadonlyArray<FindingLike>): ReadonlyArray<unknown> =>
  findings
    .filter((finding) => finding.severity !== "information")
    .map((finding) => {
      const slash = finding.rule.lastIndexOf("/")
      return {
        range: { start: position(finding.start), end: position(finding.end) },
        severity: 1,
        source: slash === -1 ? finding.rule : finding.rule.slice(0, slash),
        code: finding.rule.slice(slash + 1),
        message: finding.message,
      }
    })

/** A diagnostic as TypeScript 7's API answers it (its DiagnosticResponse), its message apart. */
export interface ApiDiagnosticLike {
  readonly startPosition?: Position | undefined
  readonly endPosition?: Position | undefined
  readonly category: number
  readonly code: number
  readonly reportsUnnecessary?: boolean | undefined
  readonly reportsDeprecated?: boolean | undefined
}

/** TypeScript's DiagnosticCategory (Warning 0, Error 1, Suggestion 2, Message 3) as LSP's severity. */
const SEVERITIES: ReadonlyArray<number> = Object.freeze([2, 1, 4, 3])

/**
 * A diagnostic of TypeScript 7's API as the protocol's, `message` its text with its chain
 * (flattenDiagnosticMessage): a suggestion a hint, unnecessary and deprecated code tagged (1, 2).
 */
export const diagnostic = (found: ApiDiagnosticLike, message: string): unknown => {
  const start = position(found.startPosition ?? { line: 0, character: 0 })
  const tags = [
    ...(found.reportsUnnecessary === true ? [1] : []),
    ...(found.reportsDeprecated === true ? [2] : []),
  ]
  return {
    range: { start, end: position(found.endPosition ?? start) },
    severity: SEVERITIES[found.category] ?? 1,
    code: found.code,
    source: "ts",
    message,
    ...(tags.length > 0 && { tags }),
  }
}

/**
 * A diagnostic as VS Code holds it (its Diagnostic), any extension's: what the window's language
 * servers reported, for a file TypeScript 7's API does not answer.
 */
export interface EditorDiagnosticLike {
  readonly range: Range
  readonly message: string
  /** VS Code's DiagnosticSeverity: Error 0, Warning 1, Information 2, Hint 3. */
  readonly severity: number
  readonly source?: string | undefined
  readonly code?: string | number | { readonly value: string | number } | undefined
  /** VS Code's DiagnosticTag, numbered as the protocol's: Unnecessary 1, Deprecated 2. */
  readonly tags?: ReadonlyArray<number> | undefined
}

/** A diagnostic VS Code holds as the protocol's: its severity counted from 1, its code's value. */
export const editorDiagnostic = (found: EditorDiagnosticLike): unknown => {
  const code = typeof found.code === "object" ? found.code.value : found.code
  const tags = found.tags ?? []
  return {
    range: { start: position(found.range.start), end: position(found.range.end) },
    severity: found.severity + 1,
    ...(code !== undefined && { code }),
    ...(found.source !== undefined && { source: found.source }),
    message: found.message,
    ...(tags.length > 0 && { tags: [...tags] }),
  }
}

/** One of ESLint's or Oxlint's messages (lint.ts's LintMessage): 1-based, its end optional. */
export interface LintMessageLike {
  readonly source: string
  readonly ruleId: string | null
  readonly severity: number
  readonly message: string
  readonly line: number
  readonly column: number
  readonly endLine?: number | undefined
  readonly endColumn?: number | undefined
}

/**
 * One of ESLint's or Oxlint's messages as the protocol's diagnostic, as VS Code's ESLint extension
 * shows ESLint's: 0-based, an error for severity 2 and a warning for 1, its rule as the code, its
 * linter as the source ("eslint", "oxlint"); a message with no end (a parse error) spans nothing.
 */
export const lintDiagnostic = (found: LintMessageLike): unknown => {
  const start = { line: Math.max(0, found.line - 1), character: Math.max(0, found.column - 1) }
  const end =
    found.endLine === undefined
      ? start
      : {
          line: Math.max(0, found.endLine - 1),
          character: Math.max(0, (found.endColumn ?? found.column) - 1),
        }
  return {
    range: { start, end },
    severity: found.severity === 2 ? 1 : 2,
    ...(found.ruleId !== null && { code: found.ruleId }),
    source: found.source,
    message: found.message,
  }
}
