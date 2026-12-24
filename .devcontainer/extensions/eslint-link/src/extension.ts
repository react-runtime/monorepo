// ESLint Link: the editor's host for rules on TypeScript 7, the rule sets each package's
// analyze.config.ts names (react-runtime's framework rules, the lint config's generic ones),
// reported through the TypeScript 7 language server the editor already runs, Effect's build.
//
// It gets the TypeScript 7 extension's API (its activation answers it) and, each time the server
// starts, an API session on it (custom/initializeAPISession, TypeScript 7.1's API over the pipe it
// answers). Each diagnostic report the server answers for a TypeScript file has the file judged by
// the host in @react-runtime/common-eslint-config/analysis over the server's current snapshot (its session,
// shared with relay-claude-common for Claude Code: one analysis per snapshot and project, the
// file's own compositions judged lazily), its findings set in a diagnostic collection of their own
// beside TypeScript's: the server's report passes on as it came, never held up for them (it was, 28
// to 30 s after a reload, while the first analysis had its types checked), and an "unchanged"
// report needs nothing made of it. The files shown are judged as the server starts. The files'
// syntax trees are kept per project across snapshots, dropped as a document changes in the editor
// or a file on disk, so an edit costs the edited file's (0.2 s in a project of 681
// files, against 1.1 to 1.4 s asking for all of them again). The log, the Effect
// Rules output channel, has each judging's findings and time.
import * as vscode from "vscode"
import type { ExtensionAPI, TypeScriptSDK } from "@typescript/native/vscode"
import { MutableHashMap, MutableRef, Option } from "effect"
import {
  connect,
  ruleParts,
  type Finding,
  type Session,
} from "@react-runtime/common-eslint-config/analysis"
import { serveSessions } from "./sessions.ts"

/** The TypeScript 7 extension, whose activation answers its API. */
const TYPESCRIPT_7 = "typescriptteam.native-preview"

/** The files the rules judge. */
const TYPESCRIPT = /\.(?:cts|mts|ts|tsx)$/u

/** A finding as VS Code's diagnostic: an error, as the ESLint rule reported it, or information. */
const diagnostic = (finding: Finding): vscode.Diagnostic => {
  const range = new vscode.Range(
    finding.start.line,
    finding.start.character,
    finding.end.line,
    finding.end.character,
  )
  const made = new vscode.Diagnostic(
    range,
    finding.message,
    finding.severity === "information"
      ? vscode.DiagnosticSeverity.Information
      : vscode.DiagnosticSeverity.Error,
  )
  // Its rule set's name and the rule's own, as the rules were shown when they were the framework's alone.
  const { source, code } = ruleParts(finding.rule)
  made.source = source
  made.code = code
  return made
}

/** What runs once the TypeScript extension is there: the session, the findings and the server. */
async function start(
  context: vscode.ExtensionContext,
  log: vscode.LogOutputChannel,
  typescript: vscode.Extension<ExtensionAPI>,
): Promise<void> {
  const api = await typescript.activate()
  const session = MutableRef.make<Promise<Session> | undefined>(undefined)
  // The findings, in a collection of their own beside TypeScript's: the server's report is never
  // held up for them (it was, 28 to 30 s after a reload, while the first analysis had its types
  // checked), and they show as soon as they are judged.
  const collection = vscode.languages.createDiagnosticCollection("workspace-analyze")
  // The latest judging asked for each document: an older one finishing later is dropped.
  const latest = MutableHashMap.empty<string, number>()
  const asked = MutableRef.make(0)
  /** The TypeScript 7 server's SDK, once it started: the sessions ESLint is handed are on it. */
  const server = MutableRef.make<TypeScriptSDK | undefined>(undefined)

  /** The file a document or a file on disk is, its kept trees dropped. */
  const forget = async (uri: vscode.Uri): Promise<void> => {
    const opened = MutableRef.get(session)
    if (opened === undefined) return
    try {
      const judging = await opened
      judging.forget(uri.fsPath)
    } catch {
      // A session that failed to open keeps no trees; its failure was logged as it was asked.
    }
  }
  /** Forgets `uri`, its failure the forgetting's own. */
  const forgotten = (uri: vscode.Uri): void => {
    void forget(uri)
  }
  const watcher = vscode.workspace.createFileSystemWatcher("**/*.{ts,tsx,mts,cts}")
  context.subscriptions.push(
    watcher,
    watcher.onDidChange(forgotten),
    watcher.onDidCreate(forgotten),
    watcher.onDidDelete(forgotten),
    vscode.workspace.onDidChangeTextDocument((event) => {
      forgotten(event.document.uri)
    }),
  )

  /** The findings of the document at `uri`, as diagnostics. */
  const findingsFor = async (uri: string): Promise<ReadonlyArray<vscode.Diagnostic>> => {
    const opened = MutableRef.get(session)
    if (opened === undefined) return []
    const judging = await opened
    const findings = await judging.findingsIn(vscode.Uri.parse(uri).fsPath)
    return findings.map(diagnostic)
  }

  /** The document at `uri` judged, its findings set in the collection unless a newer judging was asked for. */
  const judge = async (uri: string): Promise<void> => {
    const turnOf = MutableRef.incrementAndGet(asked)
    MutableHashMap.set(latest, uri, turnOf)
    const started = performance.now()
    try {
      const found = await findingsFor(uri)
      if (Option.getOrUndefined(MutableHashMap.get(latest, uri)) !== turnOf) return
      collection.set(vscode.Uri.parse(uri), [...found])
      log.info(
        `${vscode.Uri.parse(uri).fsPath}: ${String(found.length)} findings, ${(performance.now() - started).toFixed(0)} ms`,
      )
    } catch (error) {
      log.error(`${uri}: ${String(error)}`)
    }
  }

  context.subscriptions.push(
    api.onLanguageServerInitialized((sdk) => {
      log.info(`TypeScript ${sdk.version} server initialized: opening an API session`)
      MutableRef.set(server, sdk)
      MutableRef.set(
        session,
        (async (): Promise<Session> => {
          const pipe = await sdk.initializeAPIConnection()
          log.info(`API session on ${pipe}`)
          // The information rules too (atom-service-chain-info): the editor is where they show.
          return connect(pipe, { info: true })
        })(),
      )
      // The files shown judged at once, so their findings wait for no report.
      vscode.window.visibleTextEditors
        .map((editor) => editor.document.uri.toString())
        .filter((uri) => TYPESCRIPT.test(uri))
        .forEach((uri) => {
          void judge(uri)
        })
    }),
    // Each report the server answers for a TypeScript file has the file judged again, the report
    // itself passed on as it came.
    api.registerLspMiddleware("textDocument/diagnostic", (result, { params }) => {
      const { uri } = params.textDocument
      if (TYPESCRIPT.test(uri)) void judge(uri)
      return result
    }),
    collection,
    // A file judged on asking, for another extension (claude-link, for Claude Code's relay): the
    // same analysis as the editor's, of any file the server holds, a tab showing it or not.
    vscode.commands.registerCommand("eslint-link.findings", async (fileName: unknown) => {
      const opened = MutableRef.get(session)
      if (opened === undefined || typeof fileName !== "string") return []
      const judging = await opened
      return judging.findingsIn(fileName)
    }),
    // A session on the same server for VS Code's ESLint server, each time it asks (sessions.ts).
    serveSessions(() => {
      const sdk = MutableRef.get(server)
      return {
        open: sdk === undefined ? undefined : async () => sdk.initializeAPIConnection(),
        roots: (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath),
      }
    }, log),
    vscode.workspace.onDidCloseTextDocument((document) => {
      collection.delete(document.uri)
    }),
  )
}

/**
 * Starts once the TypeScript extension is there. In a new container it may be installed after the
 * window has started: this extension comes from the image, that one from the marketplace. So it is
 * waited for, and no `extensionDependencies`, for which VS Code would leave this one off until a
 * reload.
 */
export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel("ESLint Link", { log: true })
  context.subscriptions.push(log)
  const installed = vscode.extensions.getExtension<ExtensionAPI>(TYPESCRIPT_7)
  if (installed !== undefined) {
    await start(context, log, installed)
    return
  }
  log.info(`${TYPESCRIPT_7} is not installed yet: waiting for it`)
  const startLate = async (added: vscode.Extension<ExtensionAPI>): Promise<void> => {
    try {
      await start(context, log, added)
    } catch (error) {
      log.error(`could not start: ${String(error)}`)
    }
  }
  const waiting = vscode.extensions.onDidChange(() => {
    const added = vscode.extensions.getExtension<ExtensionAPI>(TYPESCRIPT_7)
    if (added === undefined) return
    waiting.dispose()
    void startLate(added)
  })
  context.subscriptions.push(waiting)
}
