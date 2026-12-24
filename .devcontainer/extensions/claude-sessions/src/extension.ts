import { execFile } from "node:child_process"
import fs from "node:fs"
import * as vscode from "vscode"
import { ToolError, serve, type Tool } from "common-mcp"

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
  ]
}

const INSTRUCTIONS =
  "This project's Claude Code sessions: list them, and reopen the ones a container stop left open, each in a VS Code terminal. Needs the VS Code window connected."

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
