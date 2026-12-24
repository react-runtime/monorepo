// The lint config's generic rules on TypeScript 7: a rule set of the host
// (@react-runtime/common-eslint-config/analysis), named `workspace` as the lint config's ESLint
// plugin is, which a package names in its analyze.config.ts as `generic(import.meta.dirname, …)`.
// `no-restricted-paths` (import-x's, ported: restrictedPaths.ts) judges the files the imports
// layer did, by the same zones (zones.ts); `immutable-data` (eslint-plugin-functional's, ported:
// immutableData.ts) the files the typescript layer did, with the same options. The rule set
// imports none of ESLint's plugins, so the editor's host loads it at no cost.
import path from "node:path"
import type { SourceFile } from "@typescript/native/ast"
import { MutableHashMap, Option } from "effect"
import { Minimatch } from "minimatch"
import type { RuleSet } from "#/modules/analysis/index"
import { SOURCES, TYPESCRIPT } from "./files.ts"
import { immutableData, LIBRARY_TYPES, PROCESS_FACILITIES } from "./immutableData.ts"
import { restrictedPaths } from "./restrictedPaths.ts"
import { zonesOf } from "./zones.ts"

export { SOURCES, TYPESCRIPT } from "./files.ts"
export {
  IMMUTABLE_DATA,
  LIBRARY_TYPES,
  PROCESS_FACILITIES,
  type ImmutableDataOptions,
  type TypeSpecifier,
} from "./immutableData.ts"
export { RESTRICTED_PATHS, type RestrictedPathsOptions } from "./restrictedPaths.ts"
export { foldersIn, moduleFolders, zonesOf, type Zone } from "./zones.ts"

/** What the generic rules read of a package, as its eslint.config.ts gives its layers. */
export interface GenericOptions {
  /** An app whose modules are its components: the imports layer's `componentModules`. */
  readonly componentModules?: boolean
  /** The files no-restricted-paths judges: the imports layer's `files`, every source file unset. */
  readonly files?: ReadonlyArray<string>
  /** The files immutable-data judges: the typescript layer's `files`, the TypeScript ones unset. */
  readonly typescriptFiles?: ReadonlyArray<string>
}

/** Whether a file is one of `globs`, from `root`, as ESLint matches a config's `files`. */
const matcher = (root: string, globs: ReadonlyArray<string>): ((fileName: string) => boolean) => {
  const compiled = globs.map((glob) => new Minimatch(glob, { dot: true }))
  return (fileName) => {
    const relative = path.relative(root, fileName).replaceAll(path.sep, "/")
    return compiled.some((glob) => glob.match(relative))
  }
}

/** The lint config's generic rules for the package at `root`. */
export const generic = (root: string, options: GenericOptions = {}): RuleSet => {
  const set: RuleSet = {
    name: "workspace",
    analysis: async (project, { trees }) => {
      const judges = [
        {
          judged: matcher(root, options.files ?? SOURCES),
          judge: restrictedPaths(project, {
            zones: zonesOf(root, options.componentModules ?? false),
            basePath: root,
          }),
        },
        {
          judged: matcher(root, options.typescriptFiles ?? TYPESCRIPT),
          judge: immutableData(project, {
            ignoreAccessorPattern: PROCESS_FACILITIES,
            disableFor: LIBRARY_TYPES,
          }),
        },
      ]
      /** A file's syntax tree: the one the host keeps, else the program's, kept from then on. */
      const sourceOf = async (fileName: string): Promise<SourceFile | undefined> => {
        const held = Option.getOrUndefined(MutableHashMap.get(trees, fileName))
        if (held !== undefined) return held
        const read = await project.program.getSourceFile(fileName)
        if (read !== undefined) MutableHashMap.set(trees, fileName, read)
        return read
      }
      const findingsIn = async (fileName: string) => {
        const file = await sourceOf(fileName)
        if (file === undefined) return []
        const found = await Promise.all(
          judges.map(async ({ judged, judge }) => (judged(fileName) ? judge(file) : [])),
        )
        return found.flat()
      }
      const names = await project.program.getSourceFileNames()
      return {
        findingsIn,
        findings: async (keep) => {
          const found = await Promise.all(names.filter(keep).map(findingsIn))
          return found.flat()
        },
      }
    },
  }
  return Object.freeze(set)
}
