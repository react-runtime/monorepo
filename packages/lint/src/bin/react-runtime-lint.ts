#!/usr/bin/env node
// react-runtime-lint: the rules on TypeScript 7 over the given packages or files (analyze(), the
// package holding the current folder unset), printed as ESLint's stylish output, the exit code 1 on
// a finding. Each package's bulk suppressions (react-runtime-lint-suppressions.json, ESLint's
// format and rules: suppressions.ts) are applied, written and pruned with ESLint's flags; an entry
// nothing uses fails the run (exit code 2), as ESLint's does, unless
// --pass-on-unpruned-suppressions. The backend is a fresh TypeScript 7 server unless --server (or
// REACT_RUNTIME_LINT_SERVER) names a running one; one that cannot be reached falls back to a fresh
// one with a warning, or fails the run with --server-required.
import path from "node:path"
import { parseArgs } from "node:util"
import { analyze } from "../host/analyze.ts"
import { SERVER_VARIABLE } from "../host/backend.ts"
import {
  applied,
  pruned,
  suppressing,
  suppressionsOf,
  SUPPRESSIONS_FILE,
  written,
} from "../host/suppressions.ts"
import type { Finding } from "../rules/finding.ts"

/** What --help prints. */
const USAGE = `Usage: react-runtime-lint [options] [file|folder ...]

Lints the given files and folders (the package holding the current folder unset) with the rules of
@react-runtime/lint on TypeScript 7.

Options:
  --server <address>                 A running TypeScript 7 server's socket or named pipe
                                     (${SERVER_VARIABLE} unset); a fresh server unset
  --server-required                  Fail when the server cannot be reached, rather than using a
                                     fresh one
  --suppress-all                     Suppress every finding (${SUPPRESSIONS_FILE})
  --suppress-rule <rule>             Suppress a rule's findings; repeatable
  --prune-suppressions               Remove the suppressions that are not used any more
  --pass-on-unpruned-suppressions    Ignore unused suppressions
  -h, --help                         Show this help
`

/** The command's flags and its files. */
const parse = () =>
  parseArgs({
    allowPositionals: true,
    options: {
      server: { type: "string" },
      "server-required": { type: "boolean", default: false },
      "suppress-all": { type: "boolean", default: false },
      "suppress-rule": { type: "string", multiple: true, default: [] },
      "prune-suppressions": { type: "boolean", default: false },
      "pass-on-unpruned-suppressions": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  })

/** The flags and files given, or why they cannot be read. */
const parsed = (): ReturnType<typeof parse> | string => {
  try {
    return parse()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** Flags that cannot go together, as ESLint refuses them: the message, or none. */
const clash = (values: ReturnType<typeof parse>["values"]): string | undefined => {
  const rules = values["suppress-rule"].length > 0
  if (rules && values["suppress-all"])
    return "The --suppress-all option and the --suppress-rule option cannot be used together."
  if (values["suppress-all"] && values["prune-suppressions"])
    return "The --suppress-all option and the --prune-suppressions option cannot be used together."
  if (rules && values["prune-suppressions"])
    return "The --suppress-rule option and the --prune-suppressions option cannot be used together."
  return undefined
}

/** `count` of `noun`, its plural past one. */
const counted = (count: number, noun: string): string =>
  `${String(count)} ${noun}${count === 1 ? "" : "s"}`

/** The findings as ESLint's stylish formatter prints them, by file, from the current folder. */
const stylish = (findings: ReadonlyArray<Finding>): string => {
  if (findings.length === 0) return ""
  const byFile = Map.groupBy(findings, (finding) => finding.fileName)
  const blocks = [...byFile].map(([fileName, found]) => {
    const places = found.map(
      (one) => `${String(one.start.line + 1)}:${String(one.start.character + 1)}`,
    )
    const width = Math.max(...places.map((place) => place.length))
    const lines = found.map(
      (one, index) =>
        `  ${(places[index] ?? "").padEnd(width)}  error  ${one.message.replaceAll("\n", "\n    ")}  ${one.rule}`,
    )
    return [path.relative(process.cwd(), fileName), ...lines].join("\n")
  })
  const problems = counted(findings.length, "problem")
  return `\n${blocks.join("\n\n")}\n\n✖ ${problems} (${counted(findings.length, "error")}, 0 warnings)\n\n`
}

/** The findings printed: 1 on any, 2 on a suppression nothing uses or a failed run, else 0. */
const main = async (): Promise<number> => {
  const read = parsed()
  if (typeof read === "string") {
    process.stderr.write(`${read}\n\n${USAGE}`)
    return 2
  }
  const { values, positionals } = read
  if (values.help) {
    process.stdout.write(USAGE)
    return 0
  }
  const refused = clash(values)
  if (refused !== undefined) {
    process.stderr.write(`${refused}\n`)
    return 2
  }
  const { findings, packages } = await analyze({
    files: positionals,
    server: values.server ?? process.env[SERVER_VARIABLE],
    serverRequired: values["server-required"],
  })
  const rules = new Set(values["suppress-rule"])
  const reported: Array<Finding> = []
  const unusedIn: Array<string> = []
  for (const { folder, files } of packages) {
    const own = new Set(files)
    const found = findings.filter((finding) => own.has(finding.fileName))
    // The suppressions as the flags leave them, written when a flag changed them.
    const before = suppressionsOf(folder)
    const after =
      values["suppress-all"] || rules.size > 0
        ? suppressing(before, folder, found, rules.size > 0 ? rules : undefined)
        : values["prune-suppressions"]
          ? pruned(before, applied(before, folder, files, found).unused, folder)
          : before
    if (after !== before) written(folder, after)
    const { reported: left, unused } = applied(after, folder, files, found)
    reported.push(...left)
    if (Object.keys(unused).length > 0) unusedIn.push(path.join(folder, SUPPRESSIONS_FILE))
  }
  process.stdout.write(stylish(reported))
  if (unusedIn.length > 0 && !values["pass-on-unpruned-suppressions"]) {
    process.stderr.write(
      `There are suppressions left that do not occur anymore (${unusedIn.map((file) => path.relative(process.cwd(), file)).join(", ")}). To resolve this, re-run the command with \`--prune-suppressions\` to remove unused suppressions. To ignore unused suppressions, use \`--pass-on-unpruned-suppressions\`.\n`,
    )
    return 2
  }
  return reported.length > 0 ? 1 : 0
}

try {
  process.exitCode = await main()
} catch (error) {
  process.stderr.write(
    `react-runtime-lint: ${error instanceof Error ? error.message : String(error)}\n`,
  )
  process.exitCode = 2
}
