// The analysis's options a package gives: its package.json's `react-runtime-lint` field, which
// every host finds from the folder messages are written from (the command line's, the editor
// session's). What the atom rules took in ESLint from `composition({ atoms, singletons })`:
//
//   "react-runtime-lint": { "atoms": { "maxServices": 5, "maxDepth": 5 } }
//
// No field, or none of a name: its default (maxServices 1, atom-chain-depth off, getters `get`,
// effect-atom's reading hooks, singletons `src/services/**`). The field's `off`, rules off for some
// files, is read here too and applied by the host (src/host/off.ts):
//
//   "react-runtime-lint": { "off": [{ "files": ["src/**/*.test.tsx"], "rules": ["react-runtime/unique-service-names"] }] }
import fs from "node:fs"
import path from "node:path"

/** The atom rules' limits and the names atoms are read through. */
export interface AtomOptions {
  /** How many services the chain behind an atom read from another component's service may reach. */
  readonly maxServices?: number
  /** How many atoms a chain inside one service may hold: atom-chain-depth on only when given. */
  readonly maxDepth?: number
  /** The names an atom's definition reads other atoms through. */
  readonly getters?: ReadonlyArray<string>
  /** The hooks a view reads atoms through. */
  readonly hooks?: ReadonlyArray<string>
}

/** Rules off for some files: globs from the package's folder, and the rules by their full names. */
export interface OffOptions {
  readonly files: ReadonlyArray<string>
  readonly rules: ReadonlyArray<string>
}

/** What a package's `react-runtime-lint` field gives. */
export interface PackageOptions {
  readonly atoms?: AtomOptions
  /** Globs (from the package's folder) of the root services' files, domain state. */
  readonly singletons?: ReadonlyArray<string>
  /** Rules off for some of the package's files; none unset. */
  readonly off?: ReadonlyArray<OffOptions>
}

/** The field's name. */
export const FIELD = "react-runtime-lint"

/** `value`'s fields, none when it is no object. */
const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {}

/** A positive whole number, else none. */
const countOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined

/** A list of names, else none. */
const namesOf = (value: unknown): ReadonlyArray<string> | undefined =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : undefined

/** The options the package at `folder` gives; none where its package.json has no field. */
export const packageOptions = (folder: string): PackageOptions => {
  const read = ((): unknown => {
    try {
      return JSON.parse(fs.readFileSync(path.join(folder, "package.json"), "utf8"))
    } catch {
      return undefined
    }
  })()
  const own = fieldsOf(fieldsOf(read)[FIELD])
  const atoms = fieldsOf(own.atoms)
  const maxServices = countOf(atoms.maxServices)
  const maxDepth = countOf(atoms.maxDepth)
  const getters = namesOf(atoms.getters)
  const hooks = namesOf(atoms.hooks)
  const singletons = namesOf(own.singletons)
  const off = (Array.isArray(own.off) ? own.off : []).map(fieldsOf).flatMap((one) => {
    const files = namesOf(one.files)
    const rules = namesOf(one.rules)
    return files === undefined || rules === undefined ? [] : [{ files, rules }]
  })
  return {
    atoms: {
      ...(maxServices !== undefined && { maxServices }),
      ...(maxDepth !== undefined && { maxDepth }),
      ...(getters !== undefined && { getters }),
      ...(hooks !== undefined && { hooks }),
    },
    ...(singletons !== undefined && { singletons }),
    ...(off.length > 0 && { off }),
  }
}
