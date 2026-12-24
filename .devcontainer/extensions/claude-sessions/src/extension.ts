import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import * as vscode from "vscode"
import { ToolError, serve, type Tool } from "common-mcp"

import {
  creditRisk,
  lastReply,
  named,
  parsed,
  pasted,
  projectFolder,
  registered,
  validName,
  type Registered,
} from "./delegate.ts"
import { parseClaimed, terminalName, type Session } from "./sessions.ts"

// The script that keeps the list of sessions left open (its SessionStart and SessionEnd
// hooks) and claims them, where the dev container's image keeps it.
const SCRIPT = "/opt/devcontainer/bin/claude-sessions.sh"

function scriptPath(): string | undefined {
  return fs.existsSync(SCRIPT) ? SCRIPT : undefined
}

/** Runs the script with `args` and answers its output; fails with its error output. */
async function run(script: string, args: ReadonlyArray<string>): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("bash", [script, ...args], { timeout: 30_000 }, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || error.message))
      else resolve(stdout)
    })
  })
}

/**
 * Claims the sessions left open that no other claim holds, those of `ids` alone when it names
 * some, and opens a terminal per session running claude --resume itself, so the terminal closes
 * when that claude exits. Its folder is the one the session ran in, while it exists. Answers the
 * sessions resumed.
 */
async function resumeSessions(
  script: string,
  log: vscode.LogOutputChannel,
  ids: ReadonlyArray<string> = [],
): Promise<Array<Session>> {
  const sessions = parseClaimed(await run(script, ["claim", ...ids]))
  const terminals = sessions.map((session) => {
    const cwd = session.cwd !== "" && fs.existsSync(session.cwd) ? session.cwd : undefined
    log.info(`resuming ${session.session} (${session.title}) in ${cwd ?? "the workspace folder"}`)
    return vscode.window.createTerminal({
      name: terminalName(session),
      ...(cwd !== undefined && { cwd }),
      shellPath: "claude",
      shellArgs: ["--resume", session.session],
    })
  })
  terminals[0]?.show(true)
  return sessions
}

/** Claude: Resume Sessions Left Open. */
async function resume(log: vscode.LogOutputChannel): Promise<void> {
  const script = scriptPath()
  if (script === undefined) {
    void vscode.window.showErrorMessage(`No ${SCRIPT} in this workspace.`)
    return
  }
  try {
    const sessions = await resumeSessions(script, log)
    if (sessions.length === 0) {
      void vscode.window.showInformationMessage("No Claude sessions were left open.")
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log.error(message)
    void vscode.window.showErrorMessage(`Claude sessions: ${message}`)
  }
}

// ------------------------------------------------------------------ MCP tools The sessions as
// tools for Claude Code: an MCP server on 127.0.0.1:8892, .mcp.json's claude-sessions, over the
// script's `list` and the command's resumeSessions.
const PORT = 8892

function needScript(): string {
  const script = scriptPath()
  if (script === undefined) throw new ToolError(`No ${SCRIPT} in this workspace.`)
  return script
}

async function resumeTool(
  log: vscode.LogOutputChannel,
  args: Readonly<Record<string, unknown>>,
): Promise<string> {
  const asked: unknown = args.sessions
  const ids = Array.isArray(asked)
    ? asked.filter((id): id is string => typeof id === "string" && id !== "")
    : []
  const sessions = await resumeSessions(needScript(), log, ids)
  const resumed = sessions.map(
    (session) => `  ${session.session}  ${session.title}, in terminal "${terminalName(session)}"`,
  )
  const missed = ids.filter((id) => sessions.every((session) => session.session !== id))
  return [
    sessions.length > 0
      ? `Resumed ${sessions.length} session(s), a terminal each:`
      : "No session was resumed.",
    ...resumed,
    ...(missed.length > 0 ? [`Not left open, or being resumed already: ${missed.join(", ")}`] : []),
    ...(ids.length === 0 && sessions.length === 0 ? ["None was left open."] : []),
  ].join("\n")
}

// ------------------------------------------------------------- delegated sessions
// An interactive Claude Code session another window's Claude opens here, writes to and reads,
// in a terminal of this window the user watches and answers (delegate.ts).

/** Where Claude Code registers its running sessions, and keeps their transcripts. */
const SESSIONS = path.join(os.homedir(), ".claude", "sessions")
const PROJECTS = path.join(os.homedir(), ".claude", "projects")

/** How long open_session waits for its session to register: Claude starting takes a few seconds. */
const REGISTER_MS = 20_000
/** The pause between a pasted message and the Enter that sends it. */
const SEND_MS = 150

const wait = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms)
  })

/** A file's text, undefined where it cannot be read. */
const readText = (file: string): string | undefined => {
  try {
    return fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

/** Every session Claude Code has registered in this container. */
const registrations = (): Array<Registered> =>
  (fs.existsSync(SESSIONS) ? fs.readdirSync(SESSIONS) : [])
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => registered(readText(path.join(SESSIONS, file)) ?? "") ?? [])

/** Whether process `pid` runs here: one this user may not signal runs too. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

/** The running session named `name` (started at `since` or later), the newest. */
const runningNamed = (name: string, since = 0): Registered | undefined =>
  named(
    registrations().filter((session) => alive(session.pid)),
    name,
    since,
  )

/** The session named `name`, waited for until it registers or `until` (a time) passes. */
const registeredBy = async (
  name: string,
  since: number,
  until: number,
): Promise<Registered | undefined> => {
  const found = runningNamed(name, since)
  if (found !== undefined || Date.now() >= until) return found
  await wait(500)
  return registeredBy(name, since, until)
}

/** The settings a session started here reads: the user's, and the folder's own. */
const settingsFor = (cwd: string): Array<unknown> =>
  [
    path.join(os.homedir(), ".claude", "settings.json"),
    path.join(cwd, ".claude", "settings.json"),
    path.join(cwd, ".claude", "settings.local.json"),
  ].map((file) => parsed(readText(file) ?? ""))

/** A string argument of a tool call; a ToolError where it is missing or empty. */
const stringArg = (args: Readonly<Record<string, unknown>>, key: string): string => {
  const value = args[key]
  if (typeof value !== "string" || value === "") throw new ToolError(`\`${key}\` is required.`)
  return value
}

/** The terminal of this window named `name`, the newest. */
const terminalNamed = (name: string): vscode.Terminal | undefined =>
  vscode.window.terminals.findLast((terminal) => terminal.name === name)

/** A session's transcript, "" while it has none. */
const transcriptOf = async (session: Registered): Promise<string> => {
  try {
    return await fs.promises.readFile(
      path.join(PROJECTS, projectFolder(session.cwd), `${session.sessionId}.jsonl`),
      "utf8",
    )
  } catch {
    return ""
  }
}

/** How a session is doing, as session_status and open_session say it. */
const statusText = async (name: string, session: Registered | undefined): Promise<string> => {
  const terminal = terminalNamed(name) === undefined ? "closed" : "open"
  if (session === undefined)
    return `${name}: no running session of that name (its terminal is ${terminal}).`
  const reply = lastReply(await transcriptOf(session))
  return [
    `${name}: ${session.status}, session ${session.sessionId}, in ${session.cwd}; its terminal is ${terminal}.`,
    `Last reply: ${reply ?? "(none yet)"}`,
  ].join("\n")
}

/**
 * open_session: an interactive Claude in a new terminal of this window, named `name`, started on
 * `prompt` in `cwd` (the workspace folder unset), as `claude -n <name> <prompt>` (no shell
 * between, so the prompt may hold anything). Refused where it would spend API credits.
 */
async function openSession(
  log: vscode.LogOutputChannel,
  args: Readonly<Record<string, unknown>>,
): Promise<string> {
  const name = stringArg(args, "name")
  if (!validName(name))
    throw new ToolError(`\`name\` takes letters, digits, ".", "_" and "-" alone, 1 to 64: ${name}`)
  const prompt = stringArg(args, "prompt")
  const asked = typeof args.cwd === "string" && args.cwd !== "" ? args.cwd : undefined
  const cwd = asked ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
  if (cwd === undefined || !fs.existsSync(cwd))
    throw new ToolError(`No folder to start in: ${cwd ?? "this window has no workspace folder"}.`)
  if (terminalNamed(name) !== undefined || runningNamed(name) !== undefined)
    throw new ToolError(`A session or terminal named ${name} is open already: pick another name.`)
  const risk = creditRisk(process.env, settingsFor(cwd))
  if (risk !== undefined) throw new ToolError(risk)
  const since = Date.now()
  log.info(`opening session ${name} in ${cwd}`)
  const terminal = vscode.window.createTerminal({
    name,
    cwd,
    shellPath: "claude",
    shellArgs: ["-n", name, prompt],
  })
  terminal.show(true)
  const session = await registeredBy(name, since, since + REGISTER_MS)
  return session === undefined
    ? `Opened terminal ${name} running claude in ${cwd}; its session has not registered yet (session_status says once it has).`
    : `Opened terminal ${name}.\n${await statusText(name, session)}`
}

/** session_status: how the session named `name` is doing. */
async function sessionStatus(args: Readonly<Record<string, unknown>>): Promise<string> {
  const name = stringArg(args, "name")
  return statusText(name, runningNamed(name))
}

/** send_to_session: `text` typed into the session's terminal as a paste, then sent. */
async function sendToSession(args: Readonly<Record<string, unknown>>): Promise<string> {
  const name = stringArg(args, "name"),
    text = stringArg(args, "text")
  const terminal = terminalNamed(name)
  if (terminal === undefined)
    throw new ToolError(`No terminal named ${name} in this window (open_session opens one).`)
  terminal.sendText(pasted(text), false)
  await wait(SEND_MS)
  terminal.sendText("\r", false)
  return `Sent to ${name}.`
}

function tools(log: vscode.LogOutputChannel): Array<Tool> {
  return [
    {
      name: "list_sessions",
      description:
        "List this project's Claude Code sessions: those a container stop left open (resumable, oldest first), then those open now, each with its id and its name or generated title.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { title: "List sessions", readOnlyHint: true, openWorldHint: false },
      run: async () => {
        const listed = await run(needScript(), ["list"])
        return listed.trimEnd()
      },
    },
    {
      name: "resume_sessions",
      description:
        "Reopen Claude Code sessions a container stop left open, each in a VS Code terminal of its own running `claude --resume`, in the folder it ran in, as Claude: Resume Sessions Left Open does. Name them by id (list_sessions), or leave `sessions` out to resume every one left open.",
      inputSchema: {
        type: "object",
        properties: {
          sessions: {
            type: "array",
            items: { type: "string" },
            description: "Session ids to resume; all left open when left out.",
          },
        },
        additionalProperties: false,
      },
      annotations: {
        title: "Resume sessions",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      run: async (args) => resumeTool(log, args),
    },
    {
      name: "open_session",
      description:
        "Open an interactive Claude Code session in a new terminal of this VS Code window, named `name`, started on `prompt`, in `cwd` (the workspace folder when left out). The user sees it and answers its permission prompts there; it edits in place, as any session in a terminal does. Refused where it would spend API credits (an API key or token, or an apiKeyHelper). Answers its status once it has registered.",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "The session's and its terminal's name: letters, digits, ., _ and -.",
          },
          prompt: {
            type: "string",
            description: "Its first message: a brief that stands on its own.",
          },
          cwd: {
            type: "string",
            description: "The folder it starts in; the workspace folder when left out.",
          },
        },
        required: ["name", "prompt"],
        additionalProperties: false,
      },
      annotations: {
        title: "Open a session",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      run: async (args) => openSession(log, args),
    },
    {
      name: "send_to_session",
      description:
        "Send a message to a session open_session opened: `text` is pasted into its terminal's prompt and sent, as the user typing it would (queued while it works).",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The session's name, as open_session took it." },
          text: { type: "string", description: "The message." },
        },
        required: ["name", "text"],
        additionalProperties: false,
      },
      annotations: {
        title: "Send to a session",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      run: sendToSession,
    },
    {
      name: "session_status",
      description:
        "How a session named `name` is doing: busy, idle or waiting (on a prompt the user answers), its id and folder, whether its terminal is open, and the last thing it said, from Claude Code's registry of running sessions and the session's transcript.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "The session's name." },
        },
        required: ["name"],
        additionalProperties: false,
      },
      annotations: { title: "Session status", readOnlyHint: true, openWorldHint: false },
      run: sessionStatus,
    },
  ]
}

const INSTRUCTIONS =
  "This project's Claude Code sessions: list them, reopen the ones a container stop left open, each in a VS Code terminal, and open one to delegate work to (open_session), write to it (send_to_session) and read how it is doing (session_status), in a terminal the user watches. Needs the VS Code window connected."

/** The extension's version, as the package.json VS Code loaded it from names it. */
function versionOf(context: vscode.ExtensionContext): string {
  const manifest: unknown = context.extension.packageJSON
  return typeof manifest === "object" && manifest !== null && "version" in manifest
    ? String(manifest.version)
    : ""
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Claude Sessions", { log: true })
  context.subscriptions.push(
    log,
    vscode.commands.registerCommand("claudeSessions.resume", async () => resume(log)),
    serve({
      name: "claude-sessions",
      version: versionOf(context),
      instructions: INSTRUCTIONS,
      tools: tools(log),
      port: PORT,
      log,
    }),
  )
}
