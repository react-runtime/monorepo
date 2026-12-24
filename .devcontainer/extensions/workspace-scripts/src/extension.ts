import fs from "node:fs"
import path from "node:path"
import * as vscode from "vscode"

import { commandLine, configuredScripts, readProjects, scriptKey, type Project } from "./scripts.ts"

/** What the extension logs to: its Output channel. */
type Log = vscode.LogOutputChannel

/**
 * Tasks of this type run a project's script with pnpm.
 */
const TYPE = "pnpm"

/** `key` of `value` when it is an object: a JSON answer's field, read without trusting it. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

/** An error's message, or the error itself as text when it has none. */
function messageOf(error: unknown): string {
  const message = field(error, "message")
  return typeof message === "string" ? message : String(error)
}

/** The workspace folder holding pnpm-workspace.yaml. */
function rootFolder(): vscode.WorkspaceFolder | undefined {
  const folders = vscode.workspace.workspaceFolders ?? []
  return folders.find((folder) =>
    fs.existsSync(path.join(folder.uri.fsPath, "pnpm-workspace.yaml")),
  )
}

function read(folder: vscode.WorkspaceFolder, log: Log): Array<Project> {
  const { projects, warnings } = readProjects(folder.uri.fsPath)
  warnings.forEach((warning) => {
    log.warn(warning)
  })
  return projects
}

/** What a pnpm task runs: a project's script, and the arguments it is run with. */
interface Script {
  readonly path: string
  readonly script: string
  readonly args?: string | undefined
}

/** A task's name: what it runs, and its arguments if any. */
const taskName = (name: string, args: string | undefined): string =>
  args === undefined || args === "" ? name : `${name} ${args}`

/** A task's definition's field, read as a string when it is one. */
function text(definition: vscode.TaskDefinition, key: string): string | undefined {
  const value: unknown = field(definition, key)
  return typeof value === "string" ? value : undefined
}

/**
 * A project's script as a task, labelled "<project>: <script>" (and its arguments, if any),
 * with its command line as the detail. No problem matcher: tasks.json's own npm tasks carry
 * those where a script's output has one. `definition` is the task's own (a task resolved keeps
 * the very definition VS Code handed over), `script` what it says.
 */
function makeTask(
  folder: vscode.WorkspaceFolder,
  definition: vscode.TaskDefinition,
  script: Script,
  project: Project,
  command: string,
): vscode.Task {
  const execution = new vscode.ShellExecution(commandLine(script.script, script.args), {
    cwd: path.join(folder.uri.fsPath, script.path),
  })
  const name = taskName(script.script, script.args)
  const task = new vscode.Task(definition, folder, name, project.label, execution, [])
  task.detail = command
  return task
}

/** A pnpm task's definition and what it runs. */
function scriptTask(
  folder: vscode.WorkspaceFolder,
  script: Script,
  project: Project,
  command: string,
): vscode.Task {
  return makeTask(folder, { type: TYPE, ...script }, script, project, command)
}

/**
 * Every script, read afresh each time VS Code asks (each Run Task), less those tasks.json
 * declares itself, so none is listed twice.
 */
function provideTasks(log: Log): Array<vscode.Task> {
  const folder = rootFolder()
  if (folder === undefined) return []
  const configured = declaredScripts(folder, log)
  const tasks = read(folder, log).flatMap((project) =>
    project.scripts
      .filter(([script]) => !configured.has(scriptKey(project.dir, script)))
      .map(([script, command]) =>
        scriptTask(folder, { path: project.dir, script }, project, command),
      ),
  )
  log.info(`${tasks.length} scripts listed (${configured.size} declared in tasks.json)`)
  return tasks
}

/** The scripts tasks.json declares itself; none when it cannot be read, which is logged. */
function declaredScripts(folder: vscode.WorkspaceFolder, log: Log): ReadonlySet<string> {
  const tasksFile = path.join(folder.uri.fsPath, ".vscode", "tasks.json")
  try {
    return fs.existsSync(tasksFile)
      ? configuredScripts(fs.readFileSync(tasksFile, "utf8"))
      : new Set<string>()
  } catch (error) {
    log.warn(`.vscode/tasks.json: ${messageOf(error)}; listing every script`)
    return new Set<string>()
  }
}

/** A pnpm task written in tasks.json, given its execution. */
function resolveTask(task: vscode.Task, log: Log): vscode.Task | undefined {
  const folder = rootFolder()
  const dir = text(task.definition, "path")
  const script = text(task.definition, "script")
  if (folder === undefined || script === undefined) return undefined
  const project = read(folder, log).find((candidate) => candidate.dir === (dir ?? ""))
  const found = project?.scripts.find(([name]) => name === script)
  if (project === undefined || found === undefined) {
    log.warn(
      `tasks.json names ${dir === undefined || dir === "" ? "the root" : dir}'s script ${script}, which its package.json lacks`,
    )
    return undefined
  }
  const run = { path: dir ?? "", script, args: text(task.definition, "args") }
  return makeTask(folder, task.definition, run, project, found[1])
}

const LAST_ARGS = "workspaceScripts.lastArgs"

/** A script in the pick list, with what it takes to run it. */
interface Runnable extends vscode.QuickPickItem {
  readonly key: string
  readonly task: (args: string) => vscode.Task
  readonly prompt: string
}

/**
 * Pick a script, type its arguments (the last ones typed for it come back), and run it as a task.
 */
async function runWithArguments(context: vscode.ExtensionContext, log: Log): Promise<void> {
  const folder = rootFolder()
  if (folder === undefined) {
    void vscode.window.showErrorMessage("No pnpm-workspace.yaml in this workspace.")
    return
  }
  const scripts = read(folder, log).flatMap((project) =>
    project.scripts.map(([script, command]): Runnable => ({
      label: `${project.label}: ${script}`,
      description: command,
      key: scriptKey(project.dir, script),
      task: (args) =>
        scriptTask(
          folder,
          { path: project.dir, script, ...(args !== "" && { args }) },
          project,
          command,
        ),
      prompt: `Arguments, as typed after \`pnpm run ${script}\` in a terminal (runs ${command})`,
    })),
  )
  const picked = await vscode.window.showQuickPick(scripts, {
    title: "Run Script with Arguments",
    placeHolder: "The script to run",
    matchOnDescription: true,
  })
  if (picked === undefined) return
  const last = context.workspaceState.get<Readonly<Record<string, string>>>(LAST_ARGS, {})
  const args = await vscode.window.showInputBox({
    title: picked.label,
    prompt: picked.prompt,
    value: last[picked.key] ?? "",
    placeHolder: "--flag value ...",
  })
  if (args === undefined) return
  await context.workspaceState.update(LAST_ARGS, { ...last, [picked.key]: args })
  const typed = args.trim()
  log.info(`running ${picked.label}${typed === "" ? "" : ` ${typed}`}`)
  await vscode.tasks.executeTask(picked.task(typed))
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Workspace Scripts", { log: true })
  context.subscriptions.push(
    log,
    vscode.tasks.registerTaskProvider(TYPE, {
      provideTasks: () => provideTasks(log),
      resolveTask: (task) => resolveTask(task, log),
    }),
    vscode.commands.registerCommand("workspaceScripts.runWithArguments", async () =>
      runWithArguments(context, log),
    ),
  )
}
