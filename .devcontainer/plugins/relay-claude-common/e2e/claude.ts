// relay-claude-common in Claude Code end to end, with no account. Headless Claude Code, the version
// installed, talks to a stand-in model (standInModel.ts), which plants a type error by one edit of
// a fixture (e2e/fixture, copied into a scratch project outside the repository, as Claude Code
// refuses an automatic edit under .devcontainer/) and records every request Claude Code makes. Two
// sessions:
// - through the relay (relay-claude-typescript, by --plugin-dir): the error (TS2322) must come back, the
//   relay pushing what TypeScript 7 reports and Claude Code handing it to the model as
//   `<new-diagnostics>`, read off the stand-in's requests, which are what a model is given;
// - the control, TypeScript 7 started directly with this plugin's server line, no relay: it must
//   start, and if the error comes back here too the relay is redundant (Claude Code asks for
//   diagnostics itself, or TypeScript 7 sends them on its own) and the check fails saying so.
// Claude Code gathers LSP diagnostics only when its session has the Bash tool (checked in its
// 2.1.332 binary: getLSPDiagnosticAttachments), so the sessions have it though nothing calls it.
// Each runs in an empty configuration (CLAUDE_CONFIG_DIR a scratch folder, user settings alone),
// with a dummy key and none of the caller's Claude credentials or settings.
//
//   node e2e/claude.ts    (pnpm run e2e; CI's agents workflow, after `pnpm install`)
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Predicate } from "effect"
import { DIAGNOSTICS, serve } from "#/e2e/standInModel"

/** The plugin whose TypeScript server runs the relay: relay-claude-typescript, beside this package. */
const PLUGIN = path.join(import.meta.dirname, "../../relay-claude-typescript")
const ROOT = path.join(import.meta.dirname, "../../../..")
const FIXTURE = path.join(import.meta.dirname, "fixture")
/** The planted error: a string where the fixture's type says number, TypeScript's TS2322. */
const FROM = "= 1"
const TO = '= "one"'
const CODE = "[2322]"

/** What a session left: the requests Claude Code made, its debug log, whether the edit landed. */
interface Session {
  readonly name: string
  readonly status: number | null
  readonly requests: ReadonlyArray<string>
  readonly debug: string
  readonly planted: boolean
  readonly work: string
}

/** The value at `keys` in `value`, undefined where one is missing. */
const at = (value: unknown, ...keys: ReadonlyArray<string>): unknown =>
  keys.reduce<unknown>(
    (inside, key) => (Predicate.isObject(inside) ? inside[key] : undefined),
    value,
  )

/** The environment for Claude Code: the caller's, less anything of Claude's or Anthropic's. */
const environment = (config: string, url: string): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith("ANTHROPIC_") && !name.startsWith("CLAUDE") && name !== "CLAUDECODE",
    ),
  ),
  CLAUDE_CONFIG_DIR: config,
  ANTHROPIC_BASE_URL: url,
  ANTHROPIC_API_KEY: "sk-ant-stand-in",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_AUTOUPDATER: "1",
})

/** Runs headless Claude Code in `project` with `plugin`, until it exits. */
const claude = async (
  project: string,
  plugin: string,
  config: string,
  url: string,
  debug: string,
): Promise<number | null> =>
  new Promise((resolve, reject) => {
    const child = spawn(
      "claude",
      [
        "-p",
        "Plant the error.",
        "--plugin-dir",
        plugin,
        "--setting-sources",
        "user",
        "--tools",
        "Read",
        "Edit",
        "Bash",
        "--allowedTools",
        "Read",
        "Edit",
        "--permission-mode",
        "acceptEdits",
        "--max-turns",
        "20",
        "--output-format",
        "json",
        "--no-session-persistence",
        "--debug-file",
        debug,
      ],
      {
        cwd: project,
        env: environment(config, url),
        stdio: ["ignore", "ignore", "inherit"],
        // The script ends in seconds; a session still running after five minutes hangs.
        timeout: 300_000,
      },
    )
    child.once("error", reject)
    child.once("exit", (code) => {
      resolve(code)
    })
  })

/** One session with `plugin` on a fresh copy of the fixture. */
const session = async (name: string, plugin: string): Promise<Session> => {
  const work = fs.mkdtempSync(
    path.join(os.tmpdir(), `relay-claude-common-${name.replaceAll(" ", "-")}-`),
  )
  const project = path.join(work, "project")
  const config = path.join(work, "config")
  fs.cpSync(FIXTURE, project, { recursive: true })
  fs.mkdirSync(path.join(project, "node_modules"))
  fs.mkdirSync(config)
  // The plugin starts `${CLAUDE_PROJECT_DIR}/node_modules/.typescript7/tsc`, the workspace's.
  fs.symlinkSync(
    path.join(ROOT, "node_modules/.typescript7"),
    path.join(project, "node_modules/.typescript7"),
  )
  const file = path.join(project, "count.ts")
  const log = path.join(work, "requests.jsonl")
  const debug = path.join(work, "debug.log")
  const standIn = await serve({ file, from: FROM, to: TO }, log)
  const status = await (async () => {
    try {
      return await claude(project, plugin, config, standIn.url, debug)
    } finally {
      await standIn.close()
    }
  })()
  const read = (from: string): string => (fs.existsSync(from) ? fs.readFileSync(from, "utf8") : "")
  return {
    name,
    status,
    requests: read(log).split("\n").filter(Boolean),
    debug: read(debug),
    planted: read(file).includes(TO),
    work,
  }
}

/** A plugin running this plugin's TypeScript 7 server line without the relay in front of it. */
const directPlugin = (): string => {
  const manifest: unknown = JSON.parse(
    fs.readFileSync(path.join(PLUGIN, ".claude-plugin/plugin.json"), "utf8"),
  )
  const server = at(manifest, "lspServers", "typescript")
  const args = at(server, "args")
  // What follows the relay's entry point, Node's own flags before it (its conditions) and the
  // relay's own --link left out.
  const line = Array.isArray(args) ? args.map(String) : []
  const [executable, ...rest] = line
    .slice(line.findIndex((arg) => arg.endsWith("/relay.mjs")) + 1)
    .filter((arg) => !arg.startsWith("--link="))
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "typescript-7-direct-"))
  fs.mkdirSync(path.join(folder, ".claude-plugin"))
  fs.writeFileSync(
    path.join(folder, ".claude-plugin/plugin.json"),
    JSON.stringify({
      name: "typescript-7-direct",
      version: "0.0.0",
      description: "TypeScript 7 as relay-claude-typescript starts it, with no relay in front",
      lspServers: {
        typescript: {
          ...(Predicate.isObject(server) && server),
          command: executable,
          args: rest,
        },
      },
    }),
  )
  return folder
}

/** The diagnostics block Claude Code handed the model, as the model reads it, if any. */
const handed = (requests: ReadonlyArray<string>): string | undefined => {
  const request = requests.find((line) => line.includes(DIAGNOSTICS))
  if (request === undefined) return undefined
  const start = request.indexOf(DIAGNOSTICS)
  const end = request.indexOf("</new-diagnostics>", start)
  return String(JSON.parse(`"${request.slice(start, end)}"`))
}

/** Why `relayed` fails, or nothing. */
const relayedProblems = (relayed: Session): ReadonlyArray<string> => {
  const block = handed(relayed.requests)
  return [
    ...(relayed.planted ? [] : ["Claude Code did not apply the planted edit"]),
    ...(block === undefined
      ? ["Claude Code handed the model no diagnostics after the edit, through the relay"]
      : []),
    ...(block === undefined || block.includes(CODE)
      ? []
      : [`the diagnostics handed on are not the planted error (${CODE}): ${block}`]),
  ]
}

/** Why `direct` fails, or nothing: it must run, and must not deliver the error without the relay. */
const directProblems = (direct: Session): ReadonlyArray<string> => [
  ...(direct.planted ? [] : ["Claude Code did not apply the planted edit"]),
  ...(direct.debug.includes(
    "[LSP PROTOCOL plugin:typescript-7-direct:typescript] Received response 'initialize",
  )
    ? []
    : ["TypeScript 7 started without the relay did not answer initialize: the control is broken"]),
  ...(handed(direct.requests)?.includes(CODE) === true
    ? [
        "the relay is redundant: Claude Code handed the model TypeScript 7's error without it (it asks for diagnostics itself now, or TypeScript 7 sends them on its own); remove the relay and run TypeScript 7 directly",
      ]
    : []),
]

const report = (run: Session, problems: ReadonlyArray<string>, passed: string): boolean => {
  if (problems.length === 0) {
    console.log(`${run.name}: ${passed}`)
    fs.rmSync(run.work, { recursive: true, force: true })
    return true
  }
  console.error(problems.map((problem) => `${run.name}: ${problem}`).join("\n"))
  console.error(
    `${run.name}: Claude Code exited ${String(run.status)}; its files are in ${run.work}`,
  )
  console.error(
    run.debug
      .split("\n")
      .filter((line) => line.includes("LSP"))
      .slice(-30)
      .join("\n"),
  )
  return false
}

const main = async (): Promise<void> => {
  const relayed = await session("through the relay", PLUGIN)
  const withoutRelay = directPlugin()
  const direct = await session("without the relay", withoutRelay)
  fs.rmSync(withoutRelay, { recursive: true, force: true })
  const relayedPassed = report(
    relayed,
    relayedProblems(relayed),
    `Claude Code handed the model the planted error:\n${handed(relayed.requests) ?? ""}`,
  )
  const directPassed = report(
    direct,
    directProblems(direct),
    "TypeScript 7 ran and Claude Code handed the model nothing: the relay is still needed",
  )
  process.exitCode = relayedPassed && directPassed ? 0 : 1
}

await main()
