// The light half of Oxlint's configs, so that the editor's Oxc server does not load the whole
// ESLint layer stack on every load of a package's oxlint.config.ts: a package's converted config
// kept in its node_modules/.cache/oxlint.json and read back while what it was converted from is unchanged,
// a run's options, and the repository's root config. Nothing here imports ESLint, its plugins or
// @oxlint/migrate: the conversion (oxlint.ts) and the package's layers are imported only when the
// kept config is missing or stale, `@react-runtime/common-eslint-config/oxlint-run`, this file alone.
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { OxlintConfig } from "oxlint"

/**
 * A run's options: type-aware, answering to `oxlint-disable…` comments alone, an unused one and a
 * warning failing the run, as ESLint's `--max-warnings 0` does. Oxlint takes each from the run's
 * root config alone and refuses a nested config holding one (Oxlint 1.99).
 */
export const RUN_OPTIONS = Object.freeze({
  typeAware: true,
  reportUnusedDisableDirectives: "error",
  respectEslintDisableDirectives: false,
  denyWarnings: true,
} satisfies OxlintConfig["options"])

/**
 * A package's config `config`, with the run's options when it is the run's root, Oxlint run from
 * `folder`, the package's own (its lint script's runs), and none when it is nested, Oxlint run
 * from the repository's root, whose oxlint.config.mts holds them (oxlintRoot): VS Code's Oxc
 * extension's (a nested config holding them is refused).
 */
export const withRunOptions = (config: OxlintConfig, folder: string): OxlintConfig => ({
  ...config,
  // Where Oxlint runs says which config is its root.
  options: path.resolve(folder) === process.cwd() ? { ...config.options, ...RUN_OPTIONS } : {},
})

/**
 * The repository's root Oxlint config, for runs from the root (VS Code's Oxc extension lints the
 * whole workspace from it): the run's options (RUN_OPTIONS), and no rule, each category off, so a
 * file in no package is linted by none, as ESLint lints none; each package's config, nested,
 * lints its own files.
 */
export const oxlintRoot = (): OxlintConfig => ({
  categories: {
    correctness: "off",
    suspicious: "off",
    pedantic: "off",
    perf: "off",
    style: "off",
    restriction: "off",
    nursery: "off",
  },
  options: RUN_OPTIONS,
})

/** This package's folder, whose sources and package.json each conversion reads. */
const SHARED = path.resolve(import.meta.dirname, "..")

/** The workspace's lockfile, the nearest above `folder`: the plugins' versions. */
const lockfileOf = (folder: string): string | undefined => {
  const here = path.join(folder, "pnpm-lock.yaml")
  if (fs.existsSync(here)) return here
  const parent = path.dirname(folder)
  return parent === folder ? undefined : lockfileOf(parent)
}

/**
 * What a package's converted config is made of: its layers (eslint.config.ts) and package.json,
 * this package's sources and package.json, and the lockfile, the plugins' versions.
 */
const inputsOf = (folder: string): ReadonlyArray<string> => [
  path.join(folder, "eslint.config.ts"),
  path.join(folder, "package.json"),
  ...fs
    .readdirSync(path.join(SHARED, "src"))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .toSorted((a, b) => a.localeCompare(b, "en"))
    .map((name) => path.join(SHARED, "src", name)),
  path.join(SHARED, "package.json"),
  ...[lockfileOf(SHARED)].filter((file) => file !== undefined),
]

/** The key a kept config is read back by: each input's path and the time it last changed. */
const keyOf = (folder: string): string =>
  createHash("sha256")
    .update(
      JSON.stringify(
        inputsOf(folder).map((file) => [file, fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0]),
      ),
    )
    .digest("hex")

/** A kept config, as node_modules/.cache/oxlint.json holds it. */
interface Kept {
  readonly key: string
  readonly config: OxlintConfig
}

/** The config kept in `file`, if it reads as one. */
const keptIn = (file: string): Kept | undefined => {
  try {
    const kept: unknown = JSON.parse(fs.readFileSync(file, "utf8"))
    if (typeof kept !== "object" || kept === null) return undefined
    const key: unknown = Reflect.get(kept, "key")
    const config: unknown = Reflect.get(kept, "config")
    return typeof key === "string" && typeof config === "object" && config !== null
      ? { key, config }
      : undefined
  } catch {
    return undefined
  }
}

/** The package at `folder`'s layers converted anew (oxlint.ts, ESLint's layers loaded for it). */
const convertedFor = async (folder: string): Promise<OxlintConfig> => {
  const [{ converted }, config] = await Promise.all([
    import("./oxlint.ts"),
    import(pathToFileURL(path.join(folder, "eslint.config.ts")).href) as Promise<unknown>,
  ])
  const layers: unknown =
    typeof config === "object" && config !== null ? Reflect.get(config, "layers") : undefined
  if (!Array.isArray(layers)) throw new TypeError(`${folder}/eslint.config.ts exports no layers`)
  // A package's eslint.config.ts exports its layers, an array of ESLint configs.
  return converted(layers as Parameters<typeof converted>[0])
}

/**
 * The package at `folder`'s Oxlint config: its ESLint layers converted (oxlint.ts), kept in its
 * node_modules/.cache/oxlint.json and read back while none of what it was converted from changed
 * (inputsOf), converted anew and kept again once one did; with the run's options as the run's
 * root (withRunOptions). Kept by writing a file of its own and moving it into place, as the
 * editor and a lint run may convert at once.
 */
export const cachedOxlint = async (folder: string): Promise<OxlintConfig> => {
  const file = path.join(folder, "node_modules", ".cache", "oxlint.json")
  const key = keyOf(folder)
  const kept = keptIn(file)
  if (kept?.key === key) return withRunOptions(kept.config, folder)
  const config = await convertedFor(folder)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const own = `${file}.${String(process.pid)}`
  fs.writeFileSync(own, `${JSON.stringify({ key, config } satisfies Kept, undefined, 2)}\n`)
  fs.renameSync(own, file)
  return withRunOptions(config, folder)
}
