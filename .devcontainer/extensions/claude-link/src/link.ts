// This window's language servers for relay-claude-common: /link, a WebSocket beside /mcp, answers
// what Claude Code asks its language servers, so a relay this window answers for starts no server
// of its own (two Claude Code sessions' TypeScript 7 each held 0.5 to 0.8 GB beside VS Code's),
// and tells each relay as a file's diagnostics change.
//
// - Queries (definition, implementation, references, hover, a document's symbols, the
//   workspace's, the call hierarchy: what Claude Code 2.1.332 asks) go through VS Code's commands
//   for them, every provider's answer for the file, in the protocol's shapes (lsp.ts).
// - Diagnostics are asked of the TypeScript 7 server itself, over an API session of the link's
//   (`initializeAPIConnection`): its program's syntactic, semantic (Effect's among them) and
//   suggestion diagnostics of Claude Code's copy, laid over the server's snapshot when the server
//   has not read it yet, the files its imports resolve to looked for on disk (typescript.ts). A
//   file a relay was answered about whose imports lose a file later is told to that relay as
//   changed once what the deletion ties together goes untouched for a while. VS Code's own
//   reports would not do: its TypeScript 7 extension pulls them for files in tabs alone. A file TypeScript 7 does not answer is answered at once
//   with what VS Code holds of it, every extension's: opened in the window (no tab) so its language
//   servers read it. It reaches the servers that push their errors as a file opens or changes
//   (GraphQL's, markdownlint, flake8), not those VS Code asks only for files in tabs, unless the
//   file is in one. No server is asked anything. What a server reports after the answer, pushed or
//   pulled for a tab, reaches Claude Code all the same: every relay is told on its socket which
//   files' diagnostics changed, and asks again those it has open, its errors pushed. Beside it,
//   ESLint's findings on Claude Code's copy, linted by the link's own lint worker: VS Code's ESLint
//   extension pulls too, and its server answers no one else; any file a package's ESLint config
//   lints. A TypeScript file has them too, and Oxlint's, from the same worker
//   (typescriptDiagnostics).
// - Our rules' errors (link/rules), as eslint-link judges the file on asking (its
//   `eslint-link.findings` command): one analysis of the rules for the editor and Claude Code both,
//   the relay judging none of its own.
//
// Each request on a relay's socket is `{ id, method, params, text? }`, answered `{ id, result }` or
// `{ id, error }`, `text` being Claude Code's copy of the file asked about, which VS Code's must
// read first for a query (it follows the file on disk); a change is sent as
// `{ event: "changed", uris }`.
import { createHash } from "node:crypto"
import * as vscode from "vscode"
import { API } from "@typescript/native/async"
import type { ExtensionAPI, TypeScriptSDK } from "@typescript/native/vscode"
import { MutableHashMap, MutableRef, Option } from "effect"
import type { Upgrade } from "common-mcp"
import { type RawData, WebSocket, WebSocketServer } from "ws"

import {
  callHierarchyItem,
  documentSymbols,
  editorDiagnostic,
  lintDiagnostic,
  hover,
  keyOf,
  location,
  range,
  rulesErrors,
  symbolInformation,
  type FindingLike,
} from "./lsp.ts"
import { deletions as makeDeletions } from "./deletions.ts"
import { linter as makeLinter } from "./linter.ts"
import { diagnosticsOf } from "./typescript.ts"

/** The TypeScript 7 extension, whose server answers TypeScript files. */
const TYPESCRIPT_7 = "typescriptteam.native-preview"

/** The files TypeScript 7's API answers diagnostics of; VS Code's own answer the rest. */
const TYPESCRIPT_FILES = /\.(?:[cm]?[jt]s|[jt]sx)$/u

/** How long VS Code's copy of a file may take to read what Claude Code has. */
const CATCH_UP_MS = 5000

/** How many call hierarchy items are kept for their calls to be asked. */
const KEPT_ITEMS = 1000

/** eslint-link's command judging a file by our rules (its findings), in this window. */
const RULES_COMMAND = "eslint-link.findings"

/** What the relay asked: a method of the protocol, its parameters, Claude Code's copy of the file. */
interface Asked {
  readonly method: string
  readonly params: unknown
  readonly text?: string | undefined
}

/** `key` of `value` when it is an object: a request's field, read without trusting it. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

/** What the relay asked, read off its request's body. */
const askedOf = (body: unknown): Asked => {
  const method = field(body, "method")
  if (typeof method !== "string") throw new TypeError("a request names its method")
  const text = field(body, "text")
  return {
    method,
    params: field(body, "params"),
    text: typeof text === "string" ? text : undefined,
  }
}

/** Whether the file at `uri` is on disk. */
const onDisk = async (uri: vscode.Uri): Promise<boolean> => {
  try {
    await vscode.workspace.fs.stat(uri)
    return true
  } catch {
    return false
  }
}

/** The document a request is about. */
const uriOf = (params: unknown): vscode.Uri => {
  const uri = field(field(params, "textDocument"), "uri")
  if (typeof uri !== "string") throw new TypeError("the request names no document")
  return vscode.Uri.parse(uri)
}

/** The position a request is at. */
const positionOf = (params: unknown): vscode.Position => {
  const at = field(params, "position")
  const line = field(at, "line")
  const character = field(at, "character")
  if (typeof line !== "number" || typeof character !== "number") {
    throw new TypeError("the request names no position")
  }
  return new vscode.Position(line, character)
}

/**
 * VS Code's copy of the file at `uri`, opened if it was not, once it reads `text` (Claude Code's,
 * which VS Code takes from the file on disk): at once when it does, else as VS Code's change of it
 * (onDidChangeTextDocument: its reload from disk, as its watcher sees Claude Code's write) makes it
 * so, or as it is after CATCH_UP_MS. A copy with unsaved changes is what the servers read, and is
 * answered from as it is.
 */
async function caughtUp(uri: vscode.Uri, text: string | undefined): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(uri)
  const reads = (): boolean => text === undefined || document.isDirty || document.getText() === text
  if (reads()) return document
  const key = document.uri.toString()
  // Listened to in the same turn as the look above: no change can come between the two.
  return new Promise((resolve) => {
    const listening = vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.document.uri.toString() === key && reads()) done()
    })
    const timer = setTimeout(done, CATCH_UP_MS)
    function done(): void {
      clearTimeout(timer)
      listening.dispose()
      resolve(document)
    }
  })
}

/** A socket message's bytes as text: one Buffer, its fragments, or an ArrayBuffer. */
const textOf = (data: RawData): string =>
  (Buffer.isBuffer(data)
    ? data
    : Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.from(data)
  ).toString("utf8")

/** The digest of a file's text, which deletions.ts compares the file on disk by. */
const digestOf = (text: string): string => createHash("sha1").update(text).digest("hex")

/** Whether a value is one of eslint-link's findings. */
const isFinding = (value: unknown): value is FindingLike =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "rule") === "string" &&
  typeof Reflect.get(value, "message") === "string"

/** What is let go of when the extension stops. */
interface Disposable {
  readonly dispose: () => unknown
}

/** The link's WebSocket, at /link, and what to dispose of when the extension stops. */
export interface Link {
  readonly upgrade: Upgrade
  readonly dispose: () => void
}

/** The link, `log` hearing what it could not do. */
export function link(log: vscode.LogOutputChannel, worker: string): Link {
  /** ESLint and Oxlint on the files Claude Code changes, in a worker of the link's (linter.ts). */
  const linter = makeLinter(log, worker)
  /** What the link holds, let go of as the extension stops. */
  const held = MutableRef.make<ReadonlyArray<Disposable>>([])
  /** The TypeScript 7 server's SDK, once it started. */
  const sdk = MutableRef.make<TypeScriptSDK | undefined>(undefined)
  /** The link's API session on that server, once asked for. */
  const session = MutableRef.make<Promise<API<true>> | undefined>(undefined)
  /** The call hierarchy items handed out, by their key. */
  const items = MutableHashMap.empty<string, vscode.CallHierarchyItem>()
  const handedOut = MutableRef.make(0)
  /** The relays' sockets: each asks over its own, and hears every diagnostics change. */
  const sockets = new WebSocketServer({ noServer: true })
  /** Each relay's socket, by the id the link gave it as it connected. */
  const relays = MutableHashMap.empty<string, WebSocket>()
  const connected = MutableRef.make(0)
  /** The deletions held for the files the relays were answered about (deletions.ts). */
  const deletions = makeDeletions(
    {
      exists: async (file) => onDisk(vscode.Uri.file(file)),
      digestOf: async (file) => {
        const decoder = new TextDecoder()
        try {
          const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(file))
          return Option.some(digestOf(decoder.decode(bytes)))
        } catch {
          return Option.none()
        }
      },
    },
    (relay, uris) => {
      const client = Option.getOrUndefined(MutableHashMap.get(relays, relay))
      if (client?.readyState === WebSocket.OPEN)
        client.send(JSON.stringify({ event: "changed", uris }))
    },
  )
  // * What VS Code's watcher sees of the workspace, every file and folder (a folder moved is one
  // * deletion, its files' left out), for the deletions held.
  const watcher = vscode.workspace.createFileSystemWatcher("**/*")
  MutableRef.update(held, (all) => [
    ...all,
    watcher,
    watcher.onDidCreate((uri) => {
      deletions.touched(uri.fsPath, false)
    }),
    watcher.onDidChange((uri) => {
      deletions.touched(uri.fsPath, false)
    }),
    watcher.onDidDelete((uri) => {
      deletions.touched(uri.fsPath, true)
    }),
  ])

  // * A document's diagnostics changed (any extension's, empty ones too: the language client sets
  // * what its server publishes, or pulled for a tab): every relay is told which, as it happens,
  // * and asks again those it has open.
  MutableRef.update(held, (all) => [
    ...all,
    vscode.languages.onDidChangeDiagnostics((event) => {
      const changed = JSON.stringify({
        event: "changed",
        uris: event.uris.map((uri) => uri.toString()),
      })
      sockets.clients.forEach((client) => {
        if (client.readyState === WebSocket.OPEN) client.send(changed)
      })
    }),
  ])

  /**
   * What VS Code holds of the file `params` names, every extension's diagnostics, at once, beside
   * ESLint's findings on `text` (Claude Code's copy): opened in the window, so its servers read it
   * and report; what they report later reaches the relay as a change on its socket.
   */
  const editorDiagnostics = async (params: unknown, text: string | undefined): Promise<unknown> => {
    const document = await vscode.workspace.openTextDocument(uriOf(params))
    const linted = await linter.lint(document.uri.fsPath, text ?? document.getText())
    // VS Code's own ESLint entries (a file in a tab) left out where the worker linted it, so none
    // is reported twice.
    const shown = vscode.languages
      .getDiagnostics(document.uri)
      .filter((found) => linted === undefined || found.source !== "eslint")
    return {
      kind: "full",
      items: [...(linted ?? []).map(lintDiagnostic), ...shown.map(editorDiagnostic)],
    }
  }

  /** The TypeScript 7 extension's API: its server's start heard, a new session each time. */
  const attached = (async (): Promise<boolean> => {
    const typescript = vscode.extensions.getExtension<ExtensionAPI>(TYPESCRIPT_7)
    if (typescript === undefined) {
      log.warn(`${TYPESCRIPT_7} is not installed: the link answers no TypeScript`)
      return false
    }
    const api = await typescript.activate()
    MutableRef.update(held, (all) => [
      ...all,
      api.onLanguageServerInitialized((started) => {
        MutableRef.set(sdk, started)
        MutableRef.set(session, undefined)
      }),
    ])
    return true
  })()

  /** The link's API session on the TypeScript 7 server, opened on first asking. */
  const sessionApi = async (): Promise<API<true>> => {
    await attached
    const existing = MutableRef.get(session)
    if (existing !== undefined) return existing
    const started = MutableRef.get(sdk)
    if (started === undefined) throw new Error("the TypeScript 7 server has not started in VS Code")
    const opening = (async (): Promise<API<true>> =>
      API.fromLSPConnection({ pipe: await started.initializeAPIConnection() }))()
    MutableRef.set(session, opening)
    try {
      return await opening
    } catch (error) {
      MutableRef.set(session, undefined)
      throw error
    }
  }

  /**
   * A TypeScript file's diagnostics: TypeScript 7's (typescript.ts), and ESLint's and Oxlint's on
   * `text` (Claude Code's copy), the worker's. Nothing is opened in the window. The files its
   * imports resolve to are kept for `relay` (deletions.ts).
   */
  const typescriptDiagnostics = async (
    params: unknown,
    text: string | undefined,
    relay: string,
  ): Promise<unknown> => {
    const uri = uriOf(params)
    const decoder = new TextDecoder()
    const copy = text ?? decoder.decode(await vscode.workspace.fs.readFile(uri))
    const [checked, linted] = await Promise.all([
      (async () => diagnosticsOf(await sessionApi(), uri.fsPath, text))(),
      linter.lint(uri.fsPath, copy),
    ])
    const asked = field(field(params, "textDocument"), "uri")
    if (typeof asked === "string") {
      deletions.answered(relay, asked, uri.fsPath, checked.imports, digestOf(copy))
    }
    return { kind: "full", items: [...checked.items, ...(linted ?? []).map(lintDiagnostic)] }
  }

  /** Our rules' errors in the file `params` names, as eslint-link judges it on asking. */
  const rulesOf = async (params: unknown): Promise<unknown> => {
    const uri = field(params, "uri")
    if (typeof uri !== "string") throw new TypeError("the request names no file")
    const found: unknown = await vscode.commands.executeCommand(
      RULES_COMMAND,
      vscode.Uri.parse(uri).fsPath,
    )
    return rulesErrors(Array.isArray(found) ? found.filter(isFinding) : [])
  }

  /** A call hierarchy item handed out under a key of its own. */
  const handOut = (item: vscode.CallHierarchyItem): unknown => {
    const key = String(MutableRef.incrementAndGet(handedOut))
    MutableHashMap.set(items, key, item)
    MutableHashMap.remove(items, String(MutableRef.get(handedOut) - KEPT_ITEMS))
    return callHierarchyItem(item, key)
  }

  /** The item a request about calls hands back, as VS Code gave it. */
  const itemOf = (params: unknown): vscode.CallHierarchyItem => {
    const key = keyOf(field(params, "item"))
    const item =
      key === undefined ? undefined : Option.getOrUndefined(MutableHashMap.get(items, key))
    if (item === undefined)
      throw new Error(
        "the call hierarchy item is not one this window handed out, or no longer kept",
      )
    return item
  }

  /** VS Code's command `name` on the document and position `params` name, its copy caught up first. */
  const at = async <T>(name: string, params: unknown, text: string | undefined): Promise<T> => {
    const document = await caughtUp(uriOf(params), text)
    return vscode.commands.executeCommand<T>(name, document.uri, positionOf(params))
  }

  const answer = async ({ method, params, text }: Asked, relay: string): Promise<unknown> => {
    switch (method) {
      case "link/hello": {
        return {
          folders: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
          typescript: await attached,
        }
      }
      case "link/rules": {
        return rulesOf(params)
      }
      case "textDocument/diagnostic": {
        const uri = uriOf(params)
        // * A file gone from disk that Claude Code still holds open (a relay asks again for every
        // * file it holds as it connects) is answered at once with none, its earlier errors cleared
        // *: before, TypeScript 7 was read every 100 ms for a
        // * project holding it, none ever did, and after 2.5 s the session's opening it was refused
        // * ("no project found for opened file"), the relay pushing nothing on that refusal, so
        // * Claude Code kept the file's errors from before it was deleted.
        if (!(await onDisk(uri))) return { kind: "full", items: [] }
        return TYPESCRIPT_FILES.test(uri.path)
          ? typescriptDiagnostics(params, text, relay)
          : editorDiagnostics(params, text)
      }
      case "textDocument/definition":
      case "textDocument/implementation": {
        const command =
          method === "textDocument/definition"
            ? "vscode.executeDefinitionProvider"
            : "vscode.executeImplementationProvider"
        const found = await at<ReadonlyArray<vscode.Location | vscode.LocationLink> | undefined>(
          command,
          params,
          text,
        )
        return (found ?? []).map(location)
      }
      case "textDocument/references": {
        const found = await at<ReadonlyArray<vscode.Location> | undefined>(
          "vscode.executeReferenceProvider",
          params,
          text,
        )
        return (found ?? []).map(location)
      }
      case "textDocument/hover": {
        const found = await at<ReadonlyArray<vscode.Hover> | undefined>(
          "vscode.executeHoverProvider",
          params,
          text,
        )
        return hover(found ?? [])
      }
      case "textDocument/documentSymbol": {
        const document = await caughtUp(uriOf(params), text)
        const found = await vscode.commands.executeCommand<
          ReadonlyArray<vscode.DocumentSymbol | vscode.SymbolInformation> | undefined
        >("vscode.executeDocumentSymbolProvider", document.uri)
        return documentSymbols(found ?? [])
      }
      case "workspace/symbol": {
        const query = field(params, "query")
        const found = await vscode.commands.executeCommand<
          ReadonlyArray<vscode.SymbolInformation> | undefined
        >("vscode.executeWorkspaceSymbolProvider", typeof query === "string" ? query : "")
        return (found ?? []).map(symbolInformation)
      }
      case "textDocument/prepareCallHierarchy": {
        const found = await at<
          ReadonlyArray<vscode.CallHierarchyItem> | vscode.CallHierarchyItem | undefined
        >("vscode.prepareCallHierarchy", params, text)
        const all = found === undefined ? [] : Array.isArray(found) ? found : [found]
        return all.map(handOut)
      }
      case "callHierarchy/incomingCalls": {
        const found = await vscode.commands.executeCommand<
          ReadonlyArray<vscode.CallHierarchyIncomingCall> | undefined
        >("vscode.provideIncomingCalls", itemOf(params))
        return (found ?? []).map((call) => ({
          from: handOut(call.from),
          fromRanges: call.fromRanges.map(range),
        }))
      }
      case "callHierarchy/outgoingCalls": {
        const found = await vscode.commands.executeCommand<
          ReadonlyArray<vscode.CallHierarchyOutgoingCall> | undefined
        >("vscode.provideOutgoingCalls", itemOf(params))
        return (found ?? []).map((call) => ({
          to: handOut(call.to),
          fromRanges: call.fromRanges.map(range),
        }))
      }
      default: {
        throw new Error(`the link answers no ${method}`)
      }
    }
  }

  /**
   * A relay's request on its socket (`{ id, method, params, text? }`) answered on it, as
   * `{ id, result }`, or `{ id, error }` with what failed; each as it comes, not one at a time.
   */
  const reply = async (client: WebSocket, relay: string, data: string): Promise<void> => {
    const parsed = ((): { readonly body?: unknown; readonly failed?: string } => {
      try {
        return { body: JSON.parse(data) }
      } catch (error) {
        return { failed: `no JSON: ${String(error)}` }
      }
    })()
    const id = field(parsed.body, "id")
    const answered = await (async (): Promise<Readonly<Record<string, unknown>>> => {
      try {
        if (parsed.failed !== undefined) throw new Error(parsed.failed)
        return { id, result: await answer(askedOf(parsed.body), relay) }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn(`/link ${String(field(parsed.body, "method"))}: ${message}`)
        return { id, error: message }
      }
    })()
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(answered))
  }

  return {
    upgrade: (req, socket, head) => {
      sockets.handleUpgrade(req, socket, head, (client) => {
        const relay = String(MutableRef.incrementAndGet(connected))
        MutableHashMap.set(relays, relay, client)
        client.on("message", (data) => {
          void reply(client, relay, textOf(data))
        })
        client.on("close", () => {
          MutableHashMap.remove(relays, relay)
          deletions.forget(relay)
        })
      })
    },
    dispose: () => {
      MutableRef.get(held).forEach((disposable) => {
        disposable.dispose()
      })
      linter.dispose()
      deletions.dispose()
      sockets.clients.forEach((client) => {
        client.terminate()
      })
      sockets.close()
    },
  }
}
