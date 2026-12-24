// What the bridge does to text, apart from VS Code: finding a symbol on a line and laying
// edits into a file's text.

const WORD = /[\w$]/u

/** An edit of a text: offsets into it, and the text that replaces what lies between them. */
export interface Edit {
  readonly start: number
  readonly end: number
  readonly newText: string
}

/** A line an edit wrote: its 1-based number in the edited text, and how it reads there. */
export interface Line {
  readonly line: number
  readonly text: string
}

/**
 * The 0-based column of the `occurrence`-th (1-based) whole-word match of `symbol` on `line`,
 * or -1, with how many matches the line has. A symbol of identifier characters only matches
 * where no identifier character touches it, so `cell` is not found inside `cells`; any other
 * symbol matches as plain text.
 */
export function findColumn(
  line: string,
  symbol: string,
  occurrence = 1,
): { column: number; count: number } {
  const whole = [...symbol].every((character) => WORD.test(character))
  const columns = Array.from({ length: line.length }, (_, at) => at).filter((at) => {
    if (!line.startsWith(symbol, at)) return false
    const before = at > 0 ? line.charAt(at - 1) : ""
    const after = line.charAt(at + symbol.length)
    return !whole || (!WORD.test(before) && !WORD.test(after))
  })
  return { column: columns[occurrence - 1] ?? -1, count: columns.length }
}

/** `edits` by where they start, then where they end. */
function inOrder(edits: ReadonlyArray<Edit>): Array<Edit> {
  return edits.toSorted((a, b) => a.start - b.start || a.end - b.end)
}

/**
 * `text` with every edit laid in. Edits may come in any order but must not overlap.
 */
export function applyEdits(text: string, edits: ReadonlyArray<Edit>): string {
  const sorted = inOrder(edits)
  // The first edit that starts before the one ahead of it ends.
  const clash = sorted.findIndex((edit, index) => {
    const ahead = sorted[index - 1]
    return ahead !== undefined && edit.start < ahead.end
  })
  const [previous, overlapping] = [sorted[clash - 1], sorted[clash]]
  if (previous !== undefined && overlapping !== undefined) {
    throw new Error(`overlapping edits at offsets ${previous.start} and ${overlapping.start}`)
  }
  // Each edit's text after the text between it and the edit before it, then the text's rest.
  const pieces = sorted.map(
    (edit, index) => text.slice(sorted[index - 1]?.end ?? 0, edit.start) + edit.newText,
  )
  return pieces.join("") + text.slice(sorted.at(-1)?.end ?? 0)
}

/** How much longer an edit makes the text (negative when shorter). */
function growth(edit: Edit): number {
  return edit.newText.length - (edit.end - edit.start)
}

/** The 0-based line holding `offset`, by its line's start among `starts` (ascending). */
function lineAt(starts: ReadonlyArray<number>, offset: number, low: number, high: number): number {
  if (low >= high) return low
  const middle = (low + high + 1) >> 1
  return (starts[middle] ?? 0) <= offset
    ? lineAt(starts, offset, middle, high)
    : lineAt(starts, offset, low, middle - 1)
}

/**
 * The lines of the edited text that the edits wrote into, numbered as the text reads after the
 * edits, so they are where the reader finds them next.
 */
export function changedLines(text: string, edits: ReadonlyArray<Edit>): Array<Line> {
  const after = applyEdits(text, edits)
  const starts = [0, ...Array.from(after.matchAll(/\n/gu), (newline) => newline.index + 1)]
  const lineOf = (offset: number): number => lineAt(starts, offset, 0, starts.length - 1)
  const sorted = inOrder(edits)
  const written = sorted.flatMap((edit, index) => {
    // where the edits before it have moved it to
    const start =
      edit.start + sorted.slice(0, index).reduce((sum, before) => sum + growth(before), 0)
    const end = start + edit.newText.length
    // a newline the edit ends with closes its last line rather than opening the next
    const last = end > start && after.charAt(end - 1) === "\n" ? end - 1 : end
    const first = lineOf(start)
    return Array.from({ length: Math.max(0, lineOf(last) - first + 1) }, (_, line) => first + line)
  })
  const lines = new Set(written)
  const all = after.split("\n")
  return [...lines]
    .toSorted((a, b) => a - b)
    .map((line) => ({ line: line + 1, text: all[line] ?? "" }))
}

/** "3, 10-12, 40": 1-based line numbers, sorted, runs joined. */
export function lineList(lines: ReadonlyArray<number>): string {
  const sorted = [...new Set(lines)].toSorted((a, b) => a - b)
  // a run starts at each line that does not follow the one before it, and ends before the next
  const starts = sorted.flatMap((line, index) =>
    index > 0 && line === (sorted[index - 1] ?? 0) + 1 ? [] : index,
  )
  return starts
    .map((start, run) => {
      const first = sorted[start] ?? 0
      const last = sorted[(starts[run + 1] ?? sorted.length) - 1] ?? first
      return last > first ? `${first}-${last}` : String(first)
    })
    .join(", ")
}
