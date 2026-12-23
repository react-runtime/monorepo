// unique-service-names on TypeScript 7: the eslint module's uniqueServiceNames.ts over the
// program's files as TypeScript 7's API holds them, the same judgement and message. See it for what
// it judges and why: a service class whose written name another service class of the same package
// has is refused, naming where the other is. It asks TypeScript nothing: the program's files alone,
// each read once a snapshot.
import fs from "node:fs"
import {
  isCallExpression,
  isClassDeclaration,
  isExpressionWithTypeArguments,
  isIdentifier,
  isImportDeclaration,
  isNamespaceImport,
  isNoSubstitutionTemplateLiteral,
  isPropertyAccessExpression,
  isStringLiteral,
  SyntaxKind,
  type CallExpression,
  type ClassDeclaration,
  type Identifier,
  type SourceFile,
} from "@typescript/native/ast"
import { MutableHashMap } from "effect"
import { slashed } from "./atoms.ts"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import { memo, type DrawnTree } from "./tree.ts"

/** The package a namespace of the factories is imported from. */
const PACKAGE = "@react-runtime/core"

/** A service class at a file's top: its name, the identifier naming it, and the file. */
interface Defined {
  readonly name: string
  readonly identifier: Identifier
  readonly file: SourceFile
}

/** The local names `file` imports the package's namespace under. */
const namespacesOf = (file: SourceFile): ReadonlySet<string> =>
  new Set(
    file.statements.flatMap((statement) => {
      if (!isImportDeclaration(statement) || !isStringLiteral(statement.moduleSpecifier)) return []
      const bindings = statement.importClause?.namedBindings
      return bindings !== undefined &&
        statement.moduleSpecifier.text === PACKAGE &&
        isNamespaceImport(bindings)
        ? [bindings.name.text]
        : []
    }),
  )

/**
 * The factory's call `node` extends: `F<X>()(...)`, or `M.F<X>()(...)` of the package's namespace.
 */
const factoryCall = (
  node: ClassDeclaration,
  factories: ReadonlySet<string>,
  namespaces: ReadonlySet<string>,
): CallExpression | undefined => {
  const clause = node.heritageClauses?.find(
    (heritage) => heritage.token === SyntaxKind.ExtendsKeyword,
  )
  const [element] = clause?.types ?? []
  const outer =
    element !== undefined && isExpressionWithTypeArguments(element) ? element.expression : undefined
  if (outer === undefined || !isCallExpression(outer) || !isCallExpression(outer.expression))
    return undefined
  const callee = outer.expression.expression
  const isFactory = isIdentifier(callee)
    ? factories.has(callee.text)
    : isPropertyAccessExpression(callee) &&
      isIdentifier(callee.expression) &&
      namespaces.has(callee.expression.text) &&
      factories.has(callee.name.text)
  return isFactory ? outer : undefined
}

/** The service classes at `file`'s top. */
const definedIn = (file: SourceFile, factories: ReadonlySet<string>): ReadonlyArray<Defined> => {
  if (!file.text.includes("Service")) return []
  const namespaces = namespacesOf(file)
  return file.statements.flatMap((statement): ReadonlyArray<Defined> => {
    if (!isClassDeclaration(statement) || statement.name === undefined) return []
    const identifier = statement.name
    const call = factoryCall(statement, factories, namespaces)
    if (call === undefined) return []
    // Its written name (`"module/Class"`), which the types compare; its class's when none is
    // written.
    const [first] = call.arguments
    const name =
      first !== undefined && (isStringLiteral(first) || isNoSubstitutionTemplateLiteral(first))
        ? first.text
        : identifier.text
    return [{ name, identifier, file }]
  })
}

/** unique-service-names' judge: the findings of the service classes a file defines. */
export const uniqueServiceNames = (
  tree: DrawnTree,
  factories: ReadonlySet<string>,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const folders = MutableHashMap.empty<string, string | undefined>()
  /** The folder of the package holding `file`: the nearest folder above it with a package.json. */
  const packageFolderOf = (file: string): string | undefined => {
    const parts = slashed(file).split("/").slice(0, -1)
    return memo(folders, parts.join("/"), () =>
      parts
        .map((_, index) => parts.slice(0, parts.length - index).join("/"))
        .find((folder) => folder !== "" && fs.existsSync(`${folder}/package.json`)),
    )
  }
  const definitions = MutableHashMap.empty<string, ReadonlyArray<Defined>>()
  /** A file's service classes, read once a snapshot. */
  const defined = (file: SourceFile): ReadonlyArray<Defined> =>
    memo(definitions, file.fileName, () => definedIn(file, factories))

  /** Where a definition is, as a message names it: its file from `cwd`, and its line. */
  const placeOf = (one: Defined): string =>
    `${relativeTo(cwd, one.file.fileName)}:${String(
      one.file.getLineAndCharacterOfPosition(one.identifier.getStart(one.file)).line + 1,
    )}`

  // eslint-disable-next-line @typescript-eslint/require-await -- every judge answers a promise
  return async (file) => {
    const own = defined(file)
    const folder = own.length === 0 ? undefined : packageFolderOf(file.fileName)
    if (folder === undefined) return []
    const names = new Set(own.map((one) => one.name))
    const elsewhere = tree.files
      .filter((other) => {
        const name = slashed(other.fileName)
        return (
          other.fileName !== file.fileName &&
          name.startsWith(`${folder}/`) &&
          !name.includes("/node_modules/")
        )
      })
      .flatMap(defined)
      .filter((one) => names.has(one.name) && packageFolderOf(one.file.fileName) === folder)
    return own.flatMap((one) => {
      const others = [
        ...own.filter((other) => other !== one && other.name === one.name),
        ...elsewhere.filter((other) => other.name === one.name),
      ]
      return others.length === 0
        ? []
        : [
            findingAt(
              "unique-service-names",
              file,
              one.identifier,
              `${one.name} is also the name of a service at ${others.map(placeOf).join(", ")}: the types tell services apart by their names (Effect's, and the composition's checks), so within a package each needs its own.`,
            ),
          ]
    })
  }
}
