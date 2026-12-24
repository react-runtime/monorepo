import { MagicString } from "magic-string"
import { serviceKey, serviceName } from "./key.ts"

// The keys of a module's service classes written in (serviceKeys()): every class extending
// `Service<X>()(name, ...)`, the factory imported from
// @react-runtime/core, its name literal (`"module/Class"`, key.ts' serviceName) replaced by the
// key of where it is defined (serviceKey). A name that is not its place's, or none, is refused, as
// @react-runtime/core's service-name lint rule refuses and fixes it in the editor.

/** A language the parser reads, by the file's extension. */
export type Lang = "js" | "jsx" | "ts" | "tsx"

/** What writeKeys needs of the bundler, as a Vite or Rolldown plugin's context gives it. */
export interface KeysContext {
  /** The module's syntax tree (ESTree, offsets as `start` and `end`). */
  readonly parse: (code: string, lang: Lang) => unknown
  /** Where an import of `source` from `importer` leads, a file's path, or none. */
  readonly resolve: (
    source: string,
    importer: string,
  ) => Promise<string | undefined> | string | undefined
  /** A file's text; it fails when there is none. */
  readonly readFile: (path: string) => Promise<string> | string
  /** Leading folders of a file's path in its package left out of a key. */
  readonly skipLeadingPath: ReadonlyArray<string>
  /** The folders a service's module is named after (key.ts' MODULE_FOLDERS unset). */
  readonly moduleFolders?: ReadonlyArray<string> | undefined
}

/** A package: its name and folder. */
export interface PackageInfo {
  readonly name: string
  readonly folder: string
}

/** A module with its keys written in, and the source map of the change. */
export interface Written {
  readonly code: string
  readonly map: ReturnType<MagicString["generateMap"]>
}

/** A definition refused, and where in the module. */
export interface Refused {
  readonly refused: string
  readonly position: number
}

/** A name literal and the key written in its place. */
interface Edit {
  readonly start: number
  readonly end: number
  readonly key: string
}

/** The package these factories come from. */
const PACKAGE = "@react-runtime/core"

/**
 * A file of this package, its sources or its build: installed (`@react-runtime/core/`) or in its
 * own repo (`packages/react-runtime-core/`).
 */
const OF_THIS_PACKAGE =
  /[/\\](?:@react-runtime[/\\]core|packages[/\\]react-runtime-core)[/\\](?:dist|src)[/\\]/u

/** The factories whose classes have keys. */
const FACTORIES: ReadonlySet<string> = new Set(["Service"])

/** A syntax tree's node: its type and offsets, and its fields. */
interface AstNode {
  readonly type: string
  readonly start: number
  readonly end: number
  readonly [field: string]: unknown
}

/** Whether `value` is a node. */
const isNode = (value: unknown): value is AstNode =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { readonly type?: unknown }).type === "string" &&
  typeof (value as { readonly start?: unknown }).start === "number"

/** `node`'s field `name` when it is a node, else none. */
const child = (node: AstNode, name: string): AstNode | undefined => {
  const value = node[name]
  return isNode(value) ? value : undefined
}

/** `node`'s field `name` when it is a list of nodes, else none. */
const children = (node: AstNode, name: string): ReadonlyArray<AstNode> => {
  const value = node[name]
  return Array.isArray(value) ? value.filter(isNode) : []
}

/** An identifier's name, or a string literal's value (an import's name may be either). */
const nameOf = (node: AstNode | undefined): string | undefined => {
  if (node === undefined) return undefined
  if (node.type === "Identifier" && typeof node.name === "string") return node.name
  return node.type === "Literal" && typeof node.value === "string" ? node.value : undefined
}

/** Every node of a tree, depth first. */
const nodesOf = (root: AstNode): ReadonlyArray<AstNode> =>
  Object.values(root).flatMap((value): ReadonlyArray<AstNode> => {
    if (isNode(value)) return [value, ...nodesOf(value)]
    if (Array.isArray(value))
      return value.filter(isNode).flatMap((item) => [item, ...nodesOf(item)])
    return []
  })

/** The local names the factories are imported under, and the names of namespaces holding them. */
interface FactoryNames {
  readonly direct: ReadonlySet<string>
  readonly namespaces: ReadonlySet<string>
}

/** Whether an import of `source` from `importer` is of this package. */
const fromThisPackage = async (
  source: string,
  importer: string,
  context: KeysContext,
): Promise<boolean> => {
  if (source === PACKAGE || source.startsWith(`${PACKAGE}/`)) return true
  const resolved = await context.resolve(source, importer)
  return resolved !== undefined && OF_THIS_PACKAGE.test(resolved)
}

/** The names a module imports the factories under. */
const factoryNames = async (
  program: AstNode,
  importer: string,
  context: KeysContext,
): Promise<FactoryNames> => {
  const imports = children(program, "body").filter(
    (statement) => statement.type === "ImportDeclaration" && statement.importKind !== "type",
  )
  const found = await Promise.all(
    imports.map(async (statement) => {
      const source = nameOf(child(statement, "source"))
      if (source === undefined) return []
      const specifiers = children(statement, "specifiers").filter(
        (specifier) =>
          specifier.type === "ImportNamespaceSpecifier" ||
          (specifier.type === "ImportSpecifier" &&
            specifier.importKind !== "type" &&
            FACTORIES.has(nameOf(child(specifier, "imported")) ?? "")),
      )
      if (specifiers.length === 0 || !(await fromThisPackage(source, importer, context))) return []
      return specifiers.map((specifier) => ({
        namespace: specifier.type === "ImportNamespaceSpecifier",
        local: nameOf(child(specifier, "local")) ?? "",
      }))
    }),
  )
  const all = found.flat()
  return {
    direct: new Set(all.filter((one) => !one.namespace).map((one) => one.local)),
    namespaces: new Set(all.filter((one) => one.namespace).map((one) => one.local)),
  }
}

/** Whether `callee` names a factory: an imported one, or one of an imported namespace. */
const isFactory = (callee: AstNode | undefined, names: FactoryNames): boolean => {
  if (callee === undefined) return false
  if (callee.type === "Identifier") return names.direct.has(nameOf(callee) ?? "")
  if (callee.type !== "MemberExpression" || callee.computed === true) return false
  return (
    names.namespaces.has(nameOf(child(callee, "object")) ?? "") &&
    FACTORIES.has(nameOf(child(callee, "property")) ?? "")
  )
}

/** A class made by a factory: its name, and the call its name literal is the first argument of. */
interface Definition {
  readonly classNode: AstNode
  readonly name: string | undefined
  readonly call: AstNode
}

/** The classes of a module extending a factory's call: `class X extends Service<X>()(...)`. */
const definitionsOf = (program: AstNode, names: FactoryNames): ReadonlyArray<Definition> =>
  nodesOf(program).flatMap((node): ReadonlyArray<Definition> => {
    if (node.type !== "ClassDeclaration" && node.type !== "ClassExpression") return []
    const call = child(node, "superClass")
    if (call?.type !== "CallExpression") return []
    const inner = child(call, "callee")
    return inner?.type === "CallExpression" && isFactory(child(inner, "callee"), names)
      ? [{ classNode: node, name: nameOf(child(node, "id")), call }]
      : []
  })

/** The package holding `file`: the nearest package.json above it that names one. */
const packageOf = async (file: string, context: KeysContext): Promise<PackageInfo | undefined> => {
  const slash = file.lastIndexOf("/")
  return slash <= 0 ? undefined : packageIn(file.slice(0, slash), context)
}

/** The text of `folder`'s package.json, or none. */
const manifestIn = async (folder: string, context: KeysContext): Promise<string | undefined> => {
  try {
    return await context.readFile(`${folder}/package.json`)
  } catch {
    return undefined
  }
}

/** The package of `folder`: its package.json's, when it names one, else its parent folder's. */
const packageIn = async (
  folder: string,
  context: KeysContext,
): Promise<PackageInfo | undefined> => {
  const text = await manifestIn(folder, context)
  const manifest: unknown = text === undefined ? undefined : JSON.parse(text)
  const name =
    typeof manifest === "object" && manifest !== null
      ? (manifest as { readonly name?: unknown }).name
      : undefined
  return typeof name === "string" ? { name, folder } : packageOf(folder, context)
}

/** The language of `file`, by its extension. */
export const langOf = (file: string): Lang => {
  if (/\.[cm]?tsx$/u.test(file)) return "tsx"
  if (/\.[cm]?ts$/u.test(file)) return "ts"
  return file.endsWith(".jsx") ? "jsx" : "js"
}

/** Where `definition`'s name literal is and the key it becomes, or why it is refused. */
const editOf = (
  definition: Definition,
  owner: PackageInfo,
  file: string,
  context: KeysContext,
): Edit | Refused => {
  if (definition.name === undefined)
    return {
      refused: "A service's class needs a name: its key is made from it.",
      position: definition.classNode.start,
    }
  const [literal] = children(definition.call, "arguments")
  const value = literal?.type === "Literal" ? literal.value : undefined
  const name = serviceName({
    packageName: owner.name,
    packageFolder: owner.folder,
    file,
    className: definition.name,
    moduleFolders: context.moduleFolders,
  })
  if (typeof value !== "string" || literal === undefined)
    return {
      refused: `${definition.name} is defined without its name: write "${name}" (its module and class) as the factory's first argument, which serviceKeys() turns into its key.`,
      position: definition.call.start,
    }
  if (value !== name)
    return {
      refused: `${definition.name} is defined with the name "${value}": write "${name}" (its module and class), which serviceKeys() turns into its key.`,
      position: literal.start,
    }
  return {
    start: literal.start,
    end: literal.end,
    key: serviceKey({
      packageName: owner.name,
      packageFolder: owner.folder,
      file,
      className: definition.name,
      skipLeadingPath: context.skipLeadingPath,
      moduleFolders: context.moduleFolders,
    }),
  }
}

/**
 * The module `code` of `file` with each service class's name literal replaced by its key, none
 * when it defines no service, or why a definition is refused: its first argument not its module
 * and class.
 */
export const writeKeys = async (
  code: string,
  file: string,
  context: KeysContext,
): Promise<Written | Refused | undefined> => {
  const program = context.parse(code, langOf(file))
  if (!isNode(program)) return undefined
  const names = await factoryNames(program, file, context)
  if (names.direct.size === 0 && names.namespaces.size === 0) return undefined
  const definitions = definitionsOf(program, names)
  if (definitions.length === 0) return undefined
  const owner = await packageOf(file, context)
  if (owner === undefined)
    return {
      refused: `No package.json names the package of ${file}: a key begins with it.`,
      position: 0,
    }
  const edits = definitions.map((definition) => editOf(definition, owner, file, context))
  const refused = edits.find((edit): edit is Refused => "refused" in edit)
  if (refused !== undefined) return refused
  const written = edits
    .filter((edit): edit is Edit => "key" in edit)
    .reduce(
      (text, edit) => text.overwrite(edit.start, edit.end, JSON.stringify(edit.key)),
      new MagicString(code),
    )
  return {
    code: written.toString(),
    map: written.generateMap({ source: file, includeContent: true, hires: "boundary" }),
  }
}
