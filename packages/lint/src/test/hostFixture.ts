// The host's fixture: a typed project needing no node_modules, in which unique-service-names
// finds a service name written twice, so the host's own parts (the backends, the directives, the
// rules turned off for some files, the bulk suppressions, the command line) have findings to work
// on. Each `Panel` class below is one finding, at its line.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/** The rule the fixture's findings are of, in full. */
export const RULE = "react-runtime/unique-service-names"

/** A file of services named `board/Panel`, one per line of `lines` (a class, or other text). */
export const servicesFile = (lines: ReadonlyArray<string>): string =>
  ['import { Service } from "../../factories"', ...lines].join("\n")

/** A service class named `board/Panel`. */
export const PANEL = 'export class Panel extends Service<Panel>()("board/Panel", 0) {}'

/** The fixture's files: `board/Panel` written in a.ts and b.ts, under `options`' package field. */
export const hostFiles = (
  field: Readonly<Record<string, unknown>> = {},
): Readonly<Record<string, string>> => ({
  "package.json": JSON.stringify({ name: "fixture", type: "module", "react-runtime-lint": field }),
  "tsconfig.json": JSON.stringify({
    compilerOptions: { strict: true, noEmit: true, target: "ES2023", module: "ESNext" },
    include: ["src/**/*.ts"],
  }),
  "src/factories.ts":
    "export declare const Service: <A>() => (name: string, make: unknown) => new () => A\n",
  "src/modules/board/a.ts": servicesFile([PANEL]),
  "src/modules/board/b.ts": servicesFile([PANEL]),
})

/** `files` written to a new folder of its own: the folder. */
export const written = (prefix: string, files: Readonly<Record<string, string>>): string => {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  Object.entries(files).forEach(([file, text]) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
    fs.writeFileSync(path.join(folder, file), text)
  })
  return folder
}
