// The ESLint bridge: the rules on TypeScript 7 as ESLint rules of the same names
// (`react-runtime/provided-above` and the rest), each a view of one judging of a file. The first of
// them to look at a file hands it to a worker thread (worker.ts), which runs the whole rule set on
// it over TypeScript 7's async API, and waits for it once (Atomics.wait on a shared flag); every
// rule then reports its own findings through ESLint's context, so ESLint's disable comments,
// severities, bulk suppressions and output apply as to any rule. They need no type information
// from ESLint's parser: a parser without `project` or `projectService` serves.
//
// The settings, `settings["react-runtime"]`:
// - `server`: a running TypeScript 7 server's address (REACT_RUNTIME_LINT_SERVER unset); a fresh
//   server of the worker's own unset;
// - `serverRequired`: fail each file when that server cannot be reached, rather than using a
//   fresh one;
// - `connect`: a module (a path from ESLint's working folder, or a URL) whose default export
//   answers an API connected to a server of the caller's. A module rather than a function: the
//   rules run in ESLint's thread and TypeScript 7 in the worker's, and a function cannot cross;
// - `info`: whether atom-service-chain-info reports (an editor's).
// The rules take no options: they read the package's, its package.json's `react-runtime-lint`.
//
// ESLint's cache (`--cache`) keeps a file's results while its text and the config stay the same,
// but these rules' findings depend on other files (a provider removed from a parent's file); see
// `fingerprint` below.
import crypto from "node:crypto"
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads"
import type { Rule, SourceCode } from "eslint"
import { SERVER_VARIABLE } from "../host/backend.ts"
import { RULE_SET } from "../host/judging.ts"
import {
  answerOf,
  connectURL,
  settingsOf,
  type Answer,
  type Asked,
  type Backend,
} from "./protocol.ts"
import { listing, stampOf } from "./stamps.ts"

/** The rules on TypeScript 7 the bridge answers, atom-service-chain-info (information) among them. */
export const BRIDGED_RULES: ReadonlyArray<string> = Object.freeze([
  "provided-above",
  "no-upstream-bound-services",
  "no-upstream-optional-services",
  "atom-service-depth",
  "atom-chain-depth",
  "atom-service-chain-info",
  "standalone-covers-descendants",
  "no-root-services-in-pipes",
  "unique-service-names",
  "view-reads-own-services",
  "no-unread-declarations",
  "reads-in-requirements",
  "no-build-time-calls",
])

/** How long one file may take, the first one's server start and programs among it. */
const REQUEST_MS = 180_000

/** The worker, started on the first file. */
interface Worked {
  readonly ask: (asked: Asked) => Answer
}

let worked: Worked | undefined

const start = (): Worked => {
  const shared = new SharedArrayBuffer(4)
  const flag = new Int32Array(shared)
  const channel = new MessageChannel()
  const worker = new Worker(
    new URL(import.meta.url.endsWith(".ts") ? "worker.ts" : "worker.js", import.meta.url),
    {
      workerData: {
        shared,
        port: channel.port2,
        // ESLint's command line (bin/eslint.js) lints a package at once (worker.ts' prefetch).
        batch: /[/\\]eslint(?:\.js)?$/u.test(process.argv[1] ?? ""),
      },
      transferList: [channel.port2],
    },
  )
  worker.unref()
  return {
    ask: (asked) => {
      Atomics.store(flag, 0, 0)
      channel.port1.postMessage(asked)
      if (Atomics.wait(flag, 0, 0, REQUEST_MS) === "timed-out")
        return {
          error: `TypeScript 7 did not judge ${asked.fileName} within ${String(REQUEST_MS / 1000)} s`,
        }
      const received = receiveMessageOnPort(channel.port1)
      return received === undefined
        ? { error: "the worker answered nothing" }
        : answerOf(received.message)
    },
  }
}

/** A file's judging, and whether its failure has been reported (once a file, by the first rule). */
interface Judged {
  readonly answer: Answer
  told: boolean
}

/** Each linted file's judging, by its source: every rule of one lint reads the one judging. */
const judgedBy = new WeakMap<SourceCode, Judged>()

/** The backend `context`'s settings name, REACT_RUNTIME_LINT_SERVER for a server unset. */
const backendOf = (
  settings: ReturnType<typeof settingsOf>,
): { readonly backend: Backend } | { readonly error: string } => {
  if (settings.invalid !== undefined) return { error: settings.invalid }
  const server = settings.server ?? process.env[SERVER_VARIABLE]
  return {
    backend: {
      server: server === "" ? undefined : server,
      serverRequired: settings.serverRequired,
      connect: settings.connect === undefined ? undefined : connectURL(settings.connect),
    },
  }
}

/** The judging of `context`'s file, asked of the worker once a lint of it. */
const judged = (context: Rule.RuleContext): Judged => {
  const found = judgedBy.get(context.sourceCode)
  if (found !== undefined) return found
  const settings = settingsOf(context.settings)
  const chosen = backendOf(settings)
  let answer: Answer
  if ("error" in chosen) answer = chosen
  else {
    worked ??= start()
    answer = worked.ask({
      fileName: context.physicalFilename,
      text: context.sourceCode.text,
      info: settings.info,
      backend: chosen.backend,
    })
  }
  const made: Judged = { answer, told: false }
  judgedBy.set(context.sourceCode, made)
  return made
}

/** The ESLint rule standing for the rule set's `name`. */
const ruleFor = (name: string): Rule.RuleModule => ({
  meta: {
    type: name === "atom-service-chain-info" ? "suggestion" : "problem",
    docs: {
      description: `${RULE_SET}/${name}, judged on TypeScript 7`,
      url: `https://github.com/react-runtime/react-runtime/blob/master/packages/core/README.md#${name}`,
    },
    schema: [],
    messages: {
      finding: "{{message}}",
      failed: "TypeScript 7 could not judge this file: {{error}}",
    },
  },
  create: (context) => ({
    Program: (node) => {
      const found = judged(context)
      const { answer } = found
      if ("error" in answer) {
        if (!found.told) {
          found.told = true
          context.report({ node, messageId: "failed", data: { error: answer.error } })
        }
        return
      }
      answer.findings
        .filter((finding) => finding.rule === `${RULE_SET}/${name}`)
        .forEach((finding) => {
          context.report({
            loc: {
              start: { line: finding.line, column: finding.column },
              end: { line: finding.endLine, column: finding.endColumn },
            },
            messageId: "finding",
            data: { message: finding.message },
          })
        })
    },
  }),
})

/** The bridge's rules, by their names. */
export const bridgedRules: Readonly<Record<string, Rule.RuleModule>> = Object.freeze(
  Object.fromEntries(BRIDGED_RULES.map((name) => [name, ruleFor(name)])),
)

/**
 * A fingerprint of the files under `roots` (their paths, mtimes and sizes), for an ESLint config's
 * `settings`, so `eslint --cache` sees a change to another file. ESLint's cache keys a file's
 * results by its text and the config, so a config carrying this is a new config whenever any of
 * those files changed, and no cached result of a file outlives a change to another. The price:
 * any change re-lints every file.
 */
export const fingerprint = (roots: ReadonlyArray<string>): string => {
  const hash = crypto.createHash("sha256")
  for (const file of roots.flatMap(listing).toSorted())
    hash.update(`${file}\0${stampOf(file) ?? ""}\n`)
  return hash.digest("hex").slice(0, 16)
}
