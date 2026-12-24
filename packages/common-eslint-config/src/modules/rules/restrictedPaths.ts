// no-restricted-paths on TypeScript 7: import-x/no-restricted-paths
// (4.18.1) ported, its findings and messages the same: what a file may not import, by zones of
// targets (the importing files) and froms (the imported), each `from` with its exceptions. The
// zones match a file before its imports are read, so a file no zone targets costs nothing; the
// globs are compiled once a judging (import-x made one Minimatch a file and zone); and an import
// is resolved by the program TypeScript 7 already built (import-x ran its own resolver, Node's
// rules over the tsconfig's paths and the package's `imports`), else, for a file TypeScript does
// not resolve (a stylesheet, a picture), as the path it names, when that file is there.
import fs from "node:fs"
import path from "node:path"
import {
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isStringLiteral,
  SyntaxKind,
  type Node,
  type SourceFile,
  type StringLiteral,
} from "@typescript/native/ast"
import type { Project } from "@typescript/native/async"
import { Minimatch } from "minimatch"
import type { RuleFinding } from "#/modules/analysis/index"
import type { Zone } from "./zones.ts"

/** The rule's name in its set. */
export const RESTRICTED_PATHS = "no-restricted-paths"

/** Whether `filepath` is `target` or inside it (import-x's containsPath). */
const containsPath = (filepath: string, target: string): boolean => {
  const relative = path.relative(target, filepath)
  return relative === "" || !relative.startsWith("..")
}

/** A glob, as import-x compiles one: Windows paths taken as they are. */
const glob = (pattern: string): Minimatch => new Minimatch(pattern, { windowsPathsNoEscape: true })

/** Whether `pattern` is a glob (import-x asks is-glob; for a path a zone names, the same answer). */
const isGlob = (pattern: string): boolean => glob(pattern).hasMagic()

/** One `from` of a zone: whether an import is in it, and whether it is one of its exceptions. */
interface Validator {
  readonly restricted: (imported: string) => boolean
  /** Whether its exceptions are valid; reported at every import it restricts when not. */
  readonly validExceptions: boolean
  readonly exception: (imported: string) => boolean
  /** The message an invalid exception is reported with. */
  readonly invalid: string
}

/** The messages import-x reports with. */
const MESSAGES = Object.freeze({
  path: "Restricted path exceptions must be descendants of the configured `from` path for that zone.",
  mixedGlob: "Restricted path `from` must contain either only glob patterns or none",
  glob: "Restricted path exceptions must be glob patterns when `from` contains glob patterns",
})

/** A `from` that is a glob, its exceptions globs too, matched against the imported path. */
const globValidator = (absoluteFrom: string, except: ReadonlyArray<string>): Validator => {
  const from = glob(absoluteFrom)
  const exceptions = except.map(glob)
  return {
    restricted: (imported) => from.match(imported),
    validExceptions: except.every(isGlob),
    exception: (imported) => exceptions.some((one) => one.match(imported)),
    invalid: MESSAGES.glob,
  }
}

/** A `from` that is a path, its exceptions paths inside it. */
const pathValidator = (absoluteFrom: string, except: ReadonlyArray<string>): Validator => {
  const exceptions = except.map((one) => path.resolve(absoluteFrom, one))
  return {
    restricted: (imported) => containsPath(imported, absoluteFrom),
    // import-x asks importType of the exception's path from `from`: "parent" when it leaves it.
    validExceptions: exceptions.every(
      (one) => !/^\.\.(?:[/\\]|$)/u.test(path.relative(absoluteFrom, one)),
    ),
    exception: (imported) => exceptions.some((one) => containsPath(imported, one)),
    invalid: MESSAGES.path,
  }
}

/** A zone, compiled: its targets' test and its froms' validators. */
interface CompiledZone {
  readonly targets: (fileName: string) => boolean
  readonly validators: ReadonlyArray<Validator>
  readonly message: string | undefined
}

/** `zone` compiled against `basePath`, as import-x reads it. */
const compiled = (zone: Zone, basePath: string): CompiledZone => {
  const targets = [zone.target].flat().map((target) => {
    const absolute = path.resolve(basePath, target)
    if (!isGlob(absolute)) return (fileName: string) => containsPath(fileName, absolute)
    const matcher = glob(absolute)
    return (fileName: string) => matcher.match(fileName)
  })
  const froms = [zone.from].flat()
  const globs = froms.map(isGlob)
  const except = zone.except ?? []
  const validators: ReadonlyArray<Validator> =
    globs.some(Boolean) && !globs.every(Boolean)
      ? [
          {
            restricted: () => true,
            validExceptions: false,
            exception: () => false,
            invalid: MESSAGES.mixedGlob,
          },
        ]
      : froms.map((from) =>
          globs.every(Boolean)
            ? globValidator(path.resolve(basePath, from), except)
            : pathValidator(path.resolve(basePath, from), except),
        )
  return {
    targets: (fileName) => targets.some((matches) => matches(fileName)),
    validators,
    message: zone.message,
  }
}

/**
 * The module specifiers import-x's module visitor reads: imports and re-exports, `import()` and
 * `require()` of a string, and `import x = require()`.
 */
const specifiersIn = (node: Node): ReadonlyArray<StringLiteral> => {
  const own = specifierOf(node)
  const below = [...node.childrenIter()].flatMap(specifiersIn)
  return own === undefined ? below : [own, ...below]
}

/** The specifier `node` imports by, if it is one of the module visitor's. */
const specifierOf = (node: Node): StringLiteral | undefined => {
  if (isImportDeclaration(node) || isExportDeclaration(node))
    return node.moduleSpecifier !== undefined && isStringLiteral(node.moduleSpecifier)
      ? node.moduleSpecifier
      : undefined
  if (isImportEqualsDeclaration(node))
    return isExternalModuleReference(node.moduleReference) &&
      isStringLiteral(node.moduleReference.expression)
      ? node.moduleReference.expression
      : undefined
  if (!isCallExpression(node)) return undefined
  const [first] = node.arguments
  if (first === undefined || !isStringLiteral(first)) return undefined
  if (node.expression.kind === SyntaxKind.ImportKeyword) return first
  return isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments.length === 1
    ? first
    : undefined
}

/** What the rule reads: the zones and the folder they are written from. */
export interface RestrictedPathsOptions {
  readonly zones: ReadonlyArray<Zone>
  readonly basePath: string
}

/** The rule's judge of a project: a file's findings. */
export const restrictedPaths = (
  project: Project,
  { zones, basePath }: RestrictedPathsOptions,
): ((file: SourceFile) => Promise<ReadonlyArray<RuleFinding>>) => {
  const all = zones.map((zone) => compiled(zone, basePath))
  /** Where `specifier` leads: TypeScript's resolution, else the file it names when it is there. */
  const resolved = async (
    file: SourceFile,
    specifier: StringLiteral,
  ): Promise<string | undefined> => {
    const module = await project.program.getResolvedModuleFromModuleSpecifier(
      specifier,
      file.fileName,
    )
    if (module !== undefined) return module.resolvedFileName
    if (!specifier.text.startsWith(".")) return undefined
    const named = path.resolve(path.dirname(file.fileName), specifier.text)
    return fs.existsSync(named) && fs.statSync(named).isFile() ? named : undefined
  }
  return async (file) => {
    const targeting = all.filter((zone) => zone.targets(file.fileName))
    if (targeting.length === 0) return []
    const specifiers = specifiersIn(file)
    const paths = await Promise.all(specifiers.map(async (one) => resolved(file, one)))
    return specifiers.flatMap((specifier, index) => {
      const imported = paths[index]
      if (imported === undefined) return []
      const at = {
        rule: RESTRICTED_PATHS,
        fileName: file.fileName,
        start: file.getLineAndCharacterOfPosition(specifier.getStart(file)),
        end: file.getLineAndCharacterOfPosition(specifier.end),
      }
      return targeting.flatMap((zone) => {
        const restricting = zone.validators.filter((one) => one.restricted(imported))
        return [
          ...restricting
            .filter((one) => !one.validExceptions)
            .map((one) => ({ ...at, message: one.invalid })),
          ...restricting
            .filter((one) => one.validExceptions && !one.exception(imported))
            .map(() => ({
              ...at,
              message: `Unexpected path "${specifier.text}" imported in restricted zone.${zone.message === undefined ? "" : ` ${zone.message}`}`,
            })),
        ]
      })
    })
  }
}
