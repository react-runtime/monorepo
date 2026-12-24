// The VS Code window for Claude Code: a server on 127.0.0.1:8890 whose MCP tools (.mcp.json's
// claude-link) rename a symbol, move a file with its imports updated, and list and apply code
// actions, through the language servers this window already runs (Pylance, TypeScript) with the
// workspace's own settings; and whose /link answers relay-claude-common through them (link.ts), so
// the relay starts no TypeScript 7 server of its own while this window is open.
//
// No edit is saved through VS Code: this workspace formats on save and runs code actions on save
// (black, organize imports, remove unused imports), so a save rewrites far more than a rename; VS
// Code's own save of a refactoring (files.refactoring.autoSave) does the same. The edits are worked
// out by the language servers and written to the files here, as Claude's own edits are, and VS
// Code's copies follow the files. The one exception is Pylance's import update on a Python move,
// which VS Code saves itself as a file operation's edit, without the save actions (checked the same
// day).

import fs from "node:fs"
import path from "node:path"
import * as vscode from "vscode"
import { Effect, MutableRef, Ref, Stream } from "effect"
import { ToolError, serve, type Tool } from "common-mcp"

import { link } from "./link.ts"

import { applyEdits, changedLines, findColumn, lineList, type Edit, type Line } from "./text.ts"

const PORT = 8890
const JS_TS = /\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/iu
const INDEX = /^index\.(?:cjs|cts|js|jsx|mjs|mts|ts|tsx)$/iu
const BOM = "\u{FEFF}"

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * Whether `holds` comes to hold within `ms`: looked at once, and again each time VS Code changes or
 * saves one of `documents` (onDidChangeTextDocument, which a reload from disk and a change of the
 * dirty state fire too; onDidSaveTextDocument), false once `ms` passed without it. Listened to
 * before the first look, so no change can come between the two. What `holds` throws is thrown.
 */
async function whenHolds(
  holds: () => boolean | Promise<boolean>,
  documents: ReadonlyArray<vscode.TextDocument>,
  ms: number,
): Promise<boolean> {
  const keys = new Set(documents.map((document) => document.uri.toString()))
  return new Promise((resolve, reject) => {
    const finished = MutableRef.make(false)
    const listening = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (keys.has(event.document.uri.toString())) void look()
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (keys.has(document.uri.toString())) void look()
      }),
    ]
    const timer = setTimeout(() => {
      finish(() => {
        resolve(false)
      })
    }, ms)
    void look()
    function finish(settle: () => void): void {
      if (MutableRef.get(finished)) return
      MutableRef.set(finished, true)
      clearTimeout(timer)
      listening.forEach((disposable) => {
        disposable.dispose()
      })
      settle()
    }
    async function look(): Promise<void> {
      try {
        if (await holds()) {
          finish(() => {
            resolve(true)
          })
        }
      } catch (error) {
        finish(() => {
          reject(error instanceof Error ? error : new Error(String(error)))
        })
      }
    }
  })
}

/** `step` over `items`, one after another: each begun once the one before it is done. */
async function inSequence<T extends object | string, R>(
  items: ReadonlyArray<T>,
  step: (item: T) => Promise<R>,
): Promise<Array<R>> {
  const [first, ...rest] = items
  if (first === undefined) return []
  const done = await step(first)
  return [done, ...(await inSequence(rest, step))]
}

/** What activate() hands the tools: the Output channel and the extension's storage folder. */
interface Host {
  readonly log: vscode.LogOutputChannel
  readonly storage: vscode.Uri
}

/** The arguments of a tool call, as the client sent them. */
type Arguments = Readonly<Record<string, unknown>>

/** Whether an argument is given: any value but false, 0, "", null or undefined. */
const given: (value: unknown) => boolean = Boolean

/** An error's message, or the error itself as text when it has none. */
function messageOf(error: unknown): string {
  const message: unknown =
    typeof error === "object" && error !== null && "message" in error ? error.message : undefined
  return typeof message === "string" && message !== "" ? message : String(error)
}

const rel = (uri: vscode.Uri): string => vscode.workspace.asRelativePath(uri, false)
const same = (a: vscode.Uri, b: vscode.Uri): boolean => a.toString() === b.toString()

function roots(): Array<string> {
  const folders = vscode.workspace.workspaceFolders ?? []
  return folders.filter((folder) => folder.uri.scheme === "file").map((folder) => folder.uri.fsPath)
}

const inWorkspace = (file: string): boolean =>
  roots().some((root) => file === root || file.startsWith(`${root}${path.sep}`))

/** A path argument, absolute or relative to the first workspace folder, inside the workspace. */
function resolvePath(value: unknown, name: string): vscode.Uri {
  if (typeof value !== "string" || value === "") throw new ToolError(`${name} is required`)
  const [first] = roots()
  if (first === undefined) throw new ToolError("VS Code has no workspace folder open")
  const file = path.resolve(first, value)
  if (!inWorkspace(file)) {
    throw new ToolError(`${value} is outside the workspace (${roots().join(", ")})`)
  }
  return vscode.Uri.file(file)
}

/** A file's text as it is on disk, and the byte order mark it starts with, if any. */
interface Disk {
  readonly bom: string
  readonly text: string
}

/** A file's text, or undefined when it cannot be read. */
async function readText(file: string): Promise<string | undefined> {
  try {
    return await fs.promises.readFile(file, "utf8")
  } catch {
    return undefined
  }
}

async function readDisk(uri: vscode.Uri): Promise<Disk> {
  const raw = await fs.promises.readFile(uri.fsPath, "utf8")
  return raw.startsWith(BOM) ? { bom: BOM, text: raw.slice(1) } : { bom: "", text: raw }
}

/** The file as readDisk reads it, or undefined when it cannot be read. */
async function readDiskIfAny(uri: vscode.Uri): Promise<Disk | undefined> {
  try {
    return await readDisk(uri)
  } catch {
    return undefined
  }
}

/**
 * VS Code's copy of `uri` once it reads what is on disk: a file Claude has just written reaches
 * VS Code (and the language servers) through a file watcher a moment later, and an edit worked
 * out on the copy before then would land on the wrong text. Refused while it has unsaved
 * changes.
 */
async function synced(uri: vscode.Uri): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(uri)
  const reads = async (): Promise<boolean> => {
    if (document.isDirty) {
      throw new ToolError(`${rel(uri)} has unsaved changes in VS Code; save or revert it first`)
    }
    const disk = await readDisk(uri)
    return document.getText() === disk.text
  }
  if (await whenHolds(reads, [document], 5000)) return document
  throw new ToolError(
    `VS Code's copy of ${rel(uri)} still differs from the file on disk; try again in a moment`,
  )
}

/** A file an edit will write: VS Code's copy it was worked out on, and the text it will hold. */
interface Planned {
  readonly uri: vscode.Uri
  readonly document: vscode.TextDocument
  readonly before: string
  readonly text: string
  readonly edits: ReadonlyArray<Edit>
  readonly lines: ReadonlyArray<Line>
}

/**
 * The text edits of a WorkspaceEdit as files to write, each checked against VS Code's copy.
 * Edits outside the workspace (the anchor of a TypeScript move) are left out. Creating,
 * renaming or deleting files is refused unless the caller does that part itself.
 */
async function plan(
  edit: vscode.WorkspaceEdit,
  { fileOperations = false }: { readonly fileOperations?: boolean } = {},
): Promise<Array<Planned>> {
  const entries = edit.entries()
  if (!fileOperations && edit.size > entries.length) {
    throw new ToolError(
      "This change also creates, renames or deletes files; to rename a module or move a file use rename_file",
    )
  }
  const kept = entries.filter(
    ([uri, edits]) => edits.length > 0 && uri.scheme === "file" && inWorkspace(uri.fsPath),
  )
  // One file at a time, each checked as it is now.
  return inSequence(kept, async ([uri, edits]): Promise<Planned> => {
    const document = await synced(uri)
    const offsets = edits.map((textEdit) => {
      // A snippet edit (VS Code's SnippetTextEdit) carries a snippet in place of newText.
      const newText: unknown = textEdit.newText
      if (typeof newText !== "string") {
        throw new ToolError(`an edit to ${rel(uri)} is a snippet, which is not applied here`)
      }
      return {
        start: document.offsetAt(textEdit.range.start),
        end: document.offsetAt(textEdit.range.end),
        newText,
      }
    })
    const before = document.getText()
    return {
      uri,
      document,
      before,
      text: applyEdits(before, offsets),
      edits: offsets,
      lines: changedLines(before, offsets),
    }
  })
}

/**
 * Writes the planned files, all or none: each must still read on disk what the plan was made
 * from. Then waits for VS Code's copies to read the new text, so the language servers have it
 * before the next call; names any that had not after 5 s.
 */
async function write(files: ReadonlyArray<Planned>): Promise<Array<string>> {
  // In order: the first file changed is the one named.
  const boms = await inSequence(files, async (file) => {
    const disk = await readDisk(file.uri)
    if (disk.text !== file.before) {
      throw new ToolError(`${rel(file.uri)} changed on disk meanwhile; nothing was written`)
    }
    return disk.bom
  })
  // One file after another, in the order checked.
  await inSequence(
    files.map((file, index) => ({ file, bom: boms[index] ?? "" })),
    async ({ file, bom }) => fs.promises.writeFile(file.uri.fsPath, bom + file.text, "utf8"),
  )
  const unread = (): ReadonlyArray<Planned> =>
    files.filter((file) => file.document.getText() !== file.text)
  await whenHolds(
    () => unread().length === 0,
    files.map((file) => file.document),
    5000,
  )
  return unread().map((file) => rel(file.uri))
}

const editCount = (files: ReadonlyArray<Planned>): number =>
  files.reduce((count, file) => count + file.edits.length, 0)
/** Each file with the lines the edits wrote, numbered as the file now reads. */
const fileLines = (files: ReadonlyArray<Planned>): Array<string> =>
  files.map((file) => `  ${rel(file.uri)}: line ${lineList(file.lines.map((line) => line.line))}`)
const lateNote = (late: ReadonlyArray<string>): Array<string> =>
  late.length > 0 ? [`VS Code had not read the new text of ${late.join(", ")} after 5 s.`] : []

/** Each line the edits would write, as it would read and where, for a dry run. */
function preview(files: ReadonlyArray<Planned>): Array<string> {
  const entries = files.flatMap((file) => [
    { text: `  ${rel(file.uri)}`, isLine: false },
    ...file.lines.map(({ line, text }) => ({ text: `    ${line}: ${text.trim()}`, isLine: true })),
  ])
  // cut at the first line to come after 200 entries
  const cut = entries.findIndex((entry, index) => entry.isLine && index >= 200)
  const shown = cut === -1 ? entries : entries.slice(0, cut)
  return [...shown.map((entry) => entry.text), ...(cut === -1 ? [] : ["  …"])]
}

/** Where a tool acts: a file, VS Code's copy of it, and a range of it. */
interface Located {
  readonly uri: vscode.Uri
  readonly document: vscode.TextDocument
  readonly range: vscode.Range
}

/** The position of `symbol` on `line` (1-based) of `path`. */
async function locate(args: Arguments): Promise<Located & { readonly position: vscode.Position }> {
  const uri = resolvePath(args.path, "path")
  const document = await synced(uri)
  const line = Number(args.line)
  if (!Number.isSafeInteger(line) || line < 1 || line > document.lineCount) {
    throw new ToolError(`line must be 1 to ${document.lineCount} in ${rel(uri)}`)
  }
  const { symbol } = args
  if (typeof symbol !== "string" || symbol === "") throw new ToolError("symbol is required")
  const { text } = document.lineAt(line - 1)
  const occurrence = args.occurrence === undefined ? 1 : Number(args.occurrence)
  const { column, count } = findColumn(text, symbol, occurrence)
  if (column < 0) {
    throw new ToolError(
      count > 0
        ? `${rel(uri)}:${line} has ${count} occurrence(s) of "${symbol}", not ${occurrence}: ${text.trim()}`
        : `"${symbol}" is not on ${rel(uri)}:${line}, which reads: ${text.trim()}`,
    )
  }
  const position = new vscode.Position(line - 1, column)
  return {
    uri,
    document,
    position,
    range: new vscode.Range(position, position.translate(0, symbol.length)),
  }
}

/** A symbol's range, or whole lines from `line` to `end_line`. */
async function locateRange(args: Arguments): Promise<Located> {
  if (given(args.symbol)) return locate(args)
  const uri = resolvePath(args.path, "path")
  const document = await synced(uri)
  const first = Number(args.line)
  const last = args.end_line === undefined ? first : Number(args.end_line)
  if (
    [first, last].some((line) => !Number.isSafeInteger(line)) ||
    first < 1 ||
    last < first ||
    last > document.lineCount
  ) {
    throw new ToolError(
      `line and end_line must be 1 to ${document.lineCount} in ${rel(uri)}, line first`,
    )
  }
  const range = new vscode.Range(first - 1, 0, last - 1, document.lineAt(last - 1).text.length)
  return { uri, document, range }
}

/**
 * A VS Code command's answer, as `run` types it (VS Code's API commands are typed by the
 * caller); a refusal is the language server's.
 */
async function command<T>(run: () => Thenable<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw new ToolError(`The language server refused: ${messageOf(error)}`, { cause: error })
  }
}

async function renameSymbol({ log }: Host, args: Arguments): Promise<string> {
  const { uri, position } = await locate(args)
  const newName = args.new_name
  if (typeof newName !== "string" || newName.trim() === "") {
    throw new ToolError("new_name is required")
  }
  const asked = Date.now()
  const edit = await command(async () =>
    vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>(
      "vscode.executeDocumentRenameProvider",
      uri,
      position,
      newName,
    ),
  )
  log.info(`the language server answered in ${Date.now() - asked} ms`)
  const symbol = String(args.symbol)
  if (edit === undefined || edit.size === 0) {
    throw new ToolError(
      `No language server renamed "${symbol}" at ${rel(uri)}:${String(args.line)}`,
    )
  }
  const files = await plan(edit)
  const head = `${symbol} → ${newName}: ${editCount(files)} edit(s) in ${files.length} file(s)`
  if (given(args.dry_run)) {
    return [`Would rename ${head}; nothing written.`, ...preview(files)].join("\n")
  }
  const late = await write(files)
  return [`Renamed ${head}, written to disk.`, ...fileLines(files), ...lateNote(late)].join("\n")
}

/**
 * The text of every file under `uri` (a file or a folder) as it is on disk, dependency and
 * cache folders left out, at most 2000 files: the first found, as filesUnder finds them.
 */
const SKIPPED = Object.freeze(["node_modules", ".git", "__pycache__", ".venv", "dist"])
async function contents(uri: vscode.Uri): Promise<ReadonlyMap<string, string | undefined>> {
  const found = await Effect.runPromise(
    filesUnder(uri.fsPath).pipe(Stream.take(2000), Stream.runCollect),
  )
  return new Map(found)
}

/** `work`'s outcome as an effect: what it resolves to, or the very value it rejects with. */
function attempt<T>(work: () => Promise<T>): Effect.Effect<T, unknown> {
  return Effect.tryPromise({ try: work, catch: (error) => error })
}

/**
 * Each file under `file` (a file or a folder) with its text, depth first in the order its
 * folders list them, dependency and cache folders left out. Lazy: a file is looked at, and
 * read, only once the one before it has been taken, so a stream cut short reads no further.
 */
function filesUnder(file: string): Stream.Stream<readonly [string, string | undefined], unknown> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const stat = yield* attempt(async () => fs.promises.stat(file))
      if (!stat.isDirectory()) {
        const text = yield* Effect.promise(async () => readText(file))
        return Stream.make([file, text] as const)
      }
      const names = yield* attempt(async () => fs.promises.readdir(file))
      return Stream.fromIterable(names.filter((name) => !SKIPPED.includes(name))).pipe(
        Stream.flatMap((name) => filesUnder(path.join(file, name))),
      )
    }),
  )
}

/** Deletes `file`, if it is there still. */
async function removeQuietly(file: string): Promise<void> {
  try {
    await fs.promises.unlink(file)
  } catch {
    // gone already
  }
}

async function hasJsTs(uri: vscode.Uri): Promise<boolean> {
  const files = await contents(uri)
  return [...files.keys()].some((file) => JS_TS.test(file))
}

/**
 * TypeScript's own import updates for moving `from` (a module, or a folder with an index
 * module) to `to`: the edits it gives renaming an import path to `from`, which are its
 * getEditsForFileRename over every project it has loaded, the moved file's own imports
 * included. The import is a file in this extension's storage, outside the workspace.
 */
async function typescriptMove(
  { storage }: Host,
  from: vscode.Uri,
  to: vscode.Uri,
  folder: boolean,
): Promise<vscode.WorkspaceEdit> {
  const target = folder ? await indexModule(from) : path.basename(from.fsPath)
  // a folder's import names the folder, so TypeScript moves the folder; a file's names the file
  // without its extension, /index kept, so TypeScript moves the file and not its folder
  const specifier = folder
    ? from.fsPath
    : from.fsPath
        .replace(/\.(?:js|jsx|ts|tsx)$/iu, "")
        .replace(/\.mts$/iu, ".mjs")
        .replace(/\.cts$/iu, ".cjs")
  // the moved module open first, so TypeScript has loaded its project (the importers beside it);
  // TypeScript drops a project once none of its files is open, and the import below alone loads
  // only a project of its own
  await synced(folder ? vscode.Uri.file(path.join(from.fsPath, target)) : from)
  await fs.promises.mkdir(storage.fsPath, { recursive: true })
  const anchor = vscode.Uri.file(path.join(storage.fsPath, `move-${process.pid}-${Date.now()}.ts`))
  await fs.promises.writeFile(anchor.fsPath, `import ${JSON.stringify(specifier)};\n`)
  try {
    const document = await vscode.workspace.openTextDocument(anchor)
    const position = new vscode.Position(0, 9)
    const found = await command(async () =>
      vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink> | undefined>(
        "vscode.executeDefinitionProvider",
        document.uri,
        position,
      ),
    )
    const resolved = (found ?? []).map(
      (definition) => ("targetUri" in definition ? definition.targetUri : definition.uri).fsPath,
    )
    const expected = folder ? path.join(from.fsPath, target) : from.fsPath
    if (!resolved.includes(expected)) {
      throw new ToolError(
        `TypeScript resolves an import of ${rel(from)} to ${resolved.length > 0 ? resolved.join(", ") : "nothing"}; nothing was moved`,
      )
    }
    const newName = path.relative(path.dirname(from.fsPath), to.fsPath)
    const edit = await command(async () =>
      vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>(
        "vscode.executeDocumentRenameProvider",
        document.uri,
        position,
        newName,
      ),
    )
    if (edit === undefined) {
      throw new ToolError("TypeScript gave no edits for the move; nothing was moved")
    }
    return edit
  } finally {
    void removeQuietly(anchor.fsPath)
  }
}

/** The index module of the folder `folder`, which a TypeScript move of a folder needs. */
async function indexModule(folder: vscode.Uri): Promise<string> {
  const names = await fs.promises.readdir(folder.fsPath)
  const index = names.find((name) => INDEX.test(name))
  if (index === undefined) {
    throw new ToolError(
      "A folder holding TypeScript or JavaScript moves here only with an index module in it; move its files one at a time",
    )
  }
  return index
}

const tabOf = (uri: vscode.Uri): vscode.Tab | undefined =>
  vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .find((tab) => tab.input instanceof vscode.TabInputText && same(tab.input.uri, uri))

/**
 * Saves a document VS Code left with unsaved changes (a move's import updates, after its
 * prompt was answered) without the save actions: VS Code's Save without Formatting, which acts
 * on the active editor alone, so the document is shown in a preview tab, focus left where it
 * is, and saved only once it is the active editor; the tab is closed again if it was not open,
 * and the editor that was active is shown again. True when the file then reads the text the
 * document held.
 */
async function saveWithoutActions(document: vscode.TextDocument): Promise<boolean> {
  const expected = document.getText()
  const previous = vscode.window.activeTextEditor
  const wasOpen = tabOf(document.uri) !== undefined
  await vscode.window.showTextDocument(document, { preview: true, preserveFocus: true })
  const active = vscode.window.activeTextEditor
  if (active?.document !== document) return false
  await vscode.commands.executeCommand("workbench.action.files.saveWithoutFormatting")
  // Saved: its dirty state cleared, for at most 2 s.
  await whenHolds(() => !document.isDirty, [document], 2000)
  const tab = tabOf(document.uri)
  if (!wasOpen && tab !== undefined && !document.isDirty) {
    await vscode.window.tabGroups.close(tab, true)
  }
  if (previous !== undefined && previous.document !== document && !previous.document.isClosed) {
    await vscode.window.showTextDocument(previous.document, {
      ...(previous.viewColumn !== undefined && { viewColumn: previous.viewColumn }),
      preserveFocus: true,
    })
  }
  const disk = await readDiskIfAny(document.uri)
  return !document.isDirty && disk?.text === expected
}

const under = (file: string, directory: string): boolean =>
  file === directory || file.startsWith(`${directory}${path.sep}`)
const movedPath = (file: string, from: string, to: string): string =>
  under(file, from) ? to + file.slice(from.length) : file

/**
 * Moves through VS Code (so its editors follow) and waits for the edits the move brings: a Python
 * move's import updates, which Pylance makes once VS Code's prompt for them is answered (OK with
 * "Do not ask me again" stops it asking). VS Code saves them, or leaves them unsaved, and those are
 * saved here without the save actions. Returns the files whose text the move changed, by where they
 * are now, and any left unsaved.
 */
async function moveThroughVSCode(
  { log }: Host,
  from: vscode.Uri,
  to: vscode.Uri,
): Promise<{ updated: Array<string>; unsaved: Array<string> }> {
  const mapped = (file: string): string => movedPath(file, from.fsPath, to.fsPath)
  const before = await contents(from)
  const dirtyBefore = new Set(
    vscode.workspace.textDocuments
      .filter((document) => document.isDirty)
      .map((document) => mapped(document.uri.fsPath)),
  )
  const changes = Ref.makeUnsafe<Changes>({ files: new Set(), last: Date.now() })
  const listener = vscode.workspace.onDidChangeTextDocument((event) => {
    if (event.contentChanges.length === 0 || event.document.uri.scheme !== "file") return
    const file = mapped(event.document.uri.fsPath)
    Effect.runSync(
      Ref.update(changes, ({ files }) => ({ files: new Set([...files, file]), last: Date.now() })),
    )
  })
  try {
    const moving = Date.now()
    const edit = new vscode.WorkspaceEdit()
    edit.renameFile(from, to, { overwrite: false })
    if (!(await vscode.workspace.applyEdit(edit))) throw new ToolError("VS Code did not move it")
    log.info(
      `moved in ${Date.now() - moving} ms (Pylance's import updates, and VS Code's prompt for them, included)`,
    )
    // edits still arriving (TypeScript's own update of a moved file comes a little later)
    await settled(changes, Date.now())
  } finally {
    listener.dispose()
  }
  const changed = Effect.runSync(Ref.get(changes)).files
  const saving = Date.now()
  // One at a time: each save needs its editor active.
  const unsaved = await inSequence(
    vscode.workspace.textDocuments,
    async (document): Promise<ReadonlyArray<string>> => {
      if (!document.isDirty || !changed.has(document.uri.fsPath)) return []
      const kept = dirtyBefore.has(document.uri.fsPath) || !(await saveWithoutActions(document))
      return kept ? [rel(document.uri)] : []
    },
  )
  log.info(`settled, then saved what VS Code left unsaved in ${Date.now() - saving} ms`)
  const files = [...changed].toSorted((a, b) => (a < b ? -1 : Number(a > b)))
  // One file at a time, in order.
  const updated = await inSequence(files, async (file): Promise<ReadonlyArray<string>> => {
    const old = movedPath(file, to.fsPath, from.fsPath)
    if (!before.has(old)) return [file]
    const now = await readText(file)
    return now === before.get(old) ? [] : [file]
  })
  return { updated: updated.flat(), unsaved: unsaved.flat() }
}

/**
 * The files whose text changes while a move settles (by where they are once moved), and when
 * the last change came.
 */
interface Changes {
  readonly files: ReadonlySet<string>
  readonly last: number
}

/**
 * Waits while a move settles, from `settling` on: until 600 ms have gone and 400 ms have gone since
 * the last change, or 10 s have. Woken at the first moment it can settle, and again at the next
 * when a change came meanwhile.
 */
async function settled(changes: Ref.Ref<Changes>, settling: number): Promise<void> {
  const { last } = Effect.runSync(Ref.get(changes))
  const wake = Math.min(settling + 10_000, Math.max(settling + 600, last + 400))
  const now = Date.now()
  if (now >= wake) return
  await sleep(wake - now)
  await settled(changes, settling)
}

/** `uri`'s stat; refused, as `named`, when there is nothing there. */
async function existing(uri: vscode.Uri, named: unknown): Promise<fs.Stats> {
  try {
    return await fs.promises.stat(uri.fsPath)
  } catch (error) {
    throw new ToolError(`${String(named)} does not exist`, { cause: error })
  }
}

async function renameFile(host: Host, args: Arguments): Promise<string> {
  const from = resolvePath(args.from, "from")
  const to = resolvePath(args.to, "to")
  const stat = await existing(from, args.from)
  if (fs.existsSync(to.fsPath)) throw new ToolError(`${String(args.to)} already exists`)
  const folder = stat.isDirectory()
  const typescript = folder ? await hasJsTs(from) : JS_TS.test(from.fsPath)
  const dirtyPython = vscode.workspace.textDocuments
    .filter(
      (document) =>
        document.isDirty && document.uri.scheme === "file" && /\.pyi?$/iu.test(document.uri.fsPath),
    )
    .map((document) => rel(document.uri))
  if (!typescript && dirtyPython.length > 0) {
    throw new ToolError(
      `VS Code has unsaved changes in ${dirtyPython.join(", ")}; save or revert them first (a Python move can update any of them)`,
    )
  }
  if (!typescript && given(args.dry_run)) {
    return "A dry run only works out a TypeScript or JavaScript move: Pylance updates a Python move's imports as it happens."
  }
  const files = typescript
    ? await plan(await typescriptMove(host, from, to, folder), { fileOperations: true })
    : []
  if (typescript && given(args.dry_run)) {
    return [
      `Would move ${rel(from)} → ${String(args.to)}, updating ${editCount(files)} import(s) in ${files.length} file(s); nothing written.`,
      ...preview(files),
    ].join("\n")
  }
  const late = files.length > 0 ? await write(files) : []
  const moved = await moveThroughVSCode(host, from, to)
  const written = files.map((file) => ({
    ...file,
    uri: vscode.Uri.file(movedPath(file.uri.fsPath, from.fsPath, to.fsPath)),
  }))
  const lines = [
    `Moved ${rel(from)} → ${rel(to)}.`,
    ...(written.length > 0
      ? [
          `TypeScript's import updates, written to disk: ${editCount(written)} edit(s)`,
          ...fileLines(written),
        ]
      : []),
    ...(moved.updated.length > 0
      ? [
          typescript
            ? "Also changed in VS Code as it moved (TypeScript's own import update on a move):"
            : "Pylance's import updates, saved without the save actions:",
          ...moved.updated.map((file) => `  ${rel(vscode.Uri.file(file))}`),
        ]
      : []),
    ...(written.length === 0 && moved.updated.length === 0 ? ["No imports needed updating."] : []),
    ...(moved.unsaved.length > 0
      ? [`Left with unsaved changes in VS Code: ${moved.unsaved.join(", ")}`]
      : []),
    ...lateNote(late),
  ]
  return lines.join("\n")
}

/**
 * A code action as vscode.executeCodeActionProvider answers it: a CodeAction, or a Command for
 * an action that only runs one, read alike.
 */
interface Action {
  readonly title: string
  readonly kind?: vscode.CodeActionKind | undefined
  readonly disabled?: { readonly reason: string } | undefined
  readonly edit?: vscode.WorkspaceEdit | undefined
  readonly command?: vscode.Command | string | undefined
}

/** The code actions at a symbol or lines, resolved so each carries its edit. */
async function actionsAt(
  args: Arguments,
): Promise<{ uri: vscode.Uri; range: vscode.Range; actions: Array<Action> }> {
  const { uri, range } = await locateRange(args)
  const kind = typeof args.kind === "string" && args.kind !== "" ? args.kind : undefined
  const found = await command(async () =>
    vscode.commands.executeCommand<Array<Partial<Action>> | undefined>(
      "vscode.executeCodeActionProvider",
      uri,
      range,
      kind,
      1000,
    ),
  )
  const actions = (found ?? []).filter(
    (action): action is Action => typeof action.title === "string",
  )
  return { uri, range, actions }
}

function describe(action: Action, index: number): string {
  const kind =
    action.kind === undefined || action.kind.value === "" ? "" : ` [${action.kind.value}]`
  const disabled = action.disabled === undefined ? "" : ` (disabled: ${action.disabled.reason})`
  const runs = action.edit === undefined ? " (runs a command only; not applied here)" : ""
  return `${index + 1}. ${action.title}${kind}${disabled}${runs}`
}

async function codeActions(args: Arguments): Promise<string> {
  const { uri, range, actions } = await actionsAt(args)
  const lines = range.end.line > range.start.line ? `-${range.end.line + 1}` : ""
  const where = `${rel(uri)}:${range.start.line + 1}${lines}`
  return actions.length === 0
    ? `No code actions at ${where}.`
    : [`Code actions at ${where}:`, ...actions.map(describe)].join("\n")
}

async function applyCodeAction(args: Arguments): Promise<string> {
  const { title } = args
  if (typeof title !== "string" || title === "") {
    throw new ToolError("title is required, as code_actions lists it")
  }
  const { actions } = await actionsAt(args)
  const action = actions.find((candidate) => candidate.title === title)
  if (action === undefined) {
    throw new ToolError(
      [`No code action titled "${title}" here. There are:`, ...actions.map(describe)].join("\n"),
    )
  }
  if (action.disabled !== undefined) {
    throw new ToolError(`"${action.title}" is disabled: ${action.disabled.reason}`)
  }
  if (action.edit === undefined) {
    throw new ToolError(
      `"${action.title}" works through a command (it may ask for input), which this bridge does not run; use it in VS Code`,
    )
  }
  const files = await plan(action.edit)
  if (files.length === 0) return `"${action.title}" changes nothing.`
  if (given(args.dry_run)) {
    return [
      `Would apply "${action.title}": ${editCount(files)} edit(s); nothing written.`,
      ...preview(files),
    ].join("\n")
  }
  const late = await write(files)
  const followUp =
    typeof action.command === "object"
      ? [`(Its follow-up command, ${action.command.command}, was not run.)`]
      : []
  return [
    `Applied "${action.title}", written to disk:`,
    ...fileLines(files),
    ...followUp,
    ...lateNote(late),
  ].join("\n")
}

const LOCATION = Object.freeze({
  path: Object.freeze({
    type: "string",
    description: "The file, absolute or relative to the workspace folder.",
  }),
  line: Object.freeze({
    type: "integer",
    minimum: 1,
    description: "1-based line number, as Read shows it.",
  }),
  symbol: Object.freeze({
    type: "string",
    description:
      "The text to act on as it appears on that line: an identifier (matched as a whole word) or any other text.",
  }),
  occurrence: Object.freeze({
    type: "integer",
    minimum: 1,
    description: "Which match of `symbol` on the line, when it appears more than once. Default 1.",
  }),
})
const DRY_RUN = Object.freeze({
  type: "boolean",
  description: "Only show what would change; write nothing.",
})
const WRITES = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
})

function tools(host: Host): Array<Tool> {
  return [
    {
      name: "rename_symbol",
      description:
        "Rename an identifier everywhere it is referenced, with the editor's language server (Pylance for Python, TypeScript's server for TS/JS), so only real references change: not strings, comments or unrelated names that happen to match. Prefer it to editing each occurrence by hand. The edits are written to disk directly (VS Code's format and code actions on save do not run). A TypeScript rename reaches only the projects TypeScript has loaded: for an export used by other packages, check the other packages afterwards (Grep). Refused when an affected file has unsaved changes in VS Code.",
      inputSchema: {
        type: "object",
        properties: {
          ...LOCATION,
          new_name: { type: "string", description: "The new name." },
          dry_run: DRY_RUN,
        },
        required: ["path", "line", "symbol", "new_name"],
        additionalProperties: false,
      },
      annotations: { title: "Rename symbol", ...WRITES },
      run: async (args) => renameSymbol(host, args),
    },
    {
      name: "rename_file",
      description:
        "Move or rename a file or folder and update the imports that refer to it, as VS Code does: Python imports by Pylance, TypeScript/JavaScript imports (and the moved file's own relative imports) by TypeScript's server. A folder holding TypeScript moves only if it has an index module. Prefer it to `mv` plus hand edits when moving code. Paths in configs, docs, compose files, Dockerfiles, sys.path or parents[N] lookups are not updated: Grep for those. dry_run shows a TypeScript move's edits.",
      inputSchema: {
        type: "object",
        properties: {
          from: {
            type: "string",
            description:
              "The file or folder to move, absolute or relative to the workspace folder.",
          },
          to: { type: "string", description: "Its new path, which must not exist yet." },
          dry_run: DRY_RUN,
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
      annotations: { title: "Move file", ...WRITES },
      run: async (args) => renameFile(host, args),
    },
    {
      name: "code_actions",
      description:
        "List the code actions (refactorings, quick fixes, source actions) the language servers offer at a symbol or a range of lines, such as Extract function, Extract constant, Move to a new file, Organize imports, Add import.",
      inputSchema: {
        type: "object",
        properties: {
          ...LOCATION,
          symbol: {
            ...LOCATION.symbol,
            description: `${LOCATION.symbol.description} Without it, the whole lines line to end_line.`,
          },
          end_line: {
            type: "integer",
            minimum: 1,
            description: "Last line of the range when no symbol is given. Default: line.",
          },
          kind: {
            type: "string",
            description:
              "Only actions of this kind, such as refactor, refactor.extract, quickfix, source.organizeImports.",
          },
        },
        required: ["path", "line"],
        additionalProperties: false,
      },
      annotations: { title: "List code actions", readOnlyHint: true, openWorldHint: false },
      run: codeActions,
    },
    {
      name: "apply_code_action",
      description:
        "Apply one code action that code_actions listed, by its exact title, at the same location. Its edits are written to disk directly. An action that only runs a command (it may ask for input in VS Code) is refused. An extraction names the new symbol with a default (newFunction, newLocal…): rename it with rename_symbol afterwards.",
      inputSchema: {
        type: "object",
        properties: {
          ...LOCATION,
          symbol: {
            ...LOCATION.symbol,
            description: `${LOCATION.symbol.description} Without it, the whole lines line to end_line.`,
          },
          end_line: {
            type: "integer",
            minimum: 1,
            description: "Last line of the range when no symbol is given.",
          },
          kind: { type: "string", description: "The kind code_actions was asked for, if any." },
          title: {
            type: "string",
            description: "The action's title, exactly as code_actions listed it.",
          },
          dry_run: DRY_RUN,
        },
        required: ["path", "line", "title"],
        additionalProperties: false,
      },
      annotations: { title: "Apply code action", ...WRITES },
      run: applyCodeAction,
    },
  ]
}

const INSTRUCTIONS =
  "Refactorings by the VS Code window's language servers (Pylance, TypeScript). Use rename_symbol to rename a Python or TypeScript identifier and rename_file to move a module, instead of editing each reference: they change only real references and update imports. Edits are written to disk; VS Code's save actions do not run. They need the VS Code window connected."

/** The extension's version, as the package.json VS Code loaded it from names it. */
function versionOf(context: vscode.ExtensionContext): string {
  const manifest: unknown = context.extension.packageJSON
  return typeof manifest === "object" && manifest !== null && "version" in manifest
    ? String(manifest.version)
    : ""
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Claude Link", { log: true })
  const host: Host = { log, storage: context.globalStorageUri }
  const linked = link(log, context.asAbsolutePath("dist/lintWorker.cjs"))
  context.subscriptions.push(
    log,
    linked,
    serve({
      name: "claude-link",
      version: versionOf(context),
      instructions: INSTRUCTIONS,
      tools: tools(host),
      upgrades: { "/link": linked.upgrade },
      port: PORT,
      log,
    }),
  )
}
