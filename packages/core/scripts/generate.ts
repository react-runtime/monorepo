// `npm run generate`: the package's generated files, into its untracked .generated/:
// .generated/serviceRuntime.d.ts, the type of the atoms runtime a service's make is handed
// (src/modules/compose/runtime.ts), written from effect-atom's own AtomRuntime as the installed
// effect declares it, so the package is not coupled to a hand-written copy of that type and ships
// with the generated one. A mapped type cannot derive it (an overloaded generic method maps to its
// last overload, its type parameters erased), so it is written from the declaration itself, by
// TypeScript's own parser and printer. AtomRuntime is found as a user of effect finds it,
// `Atom.AtomRuntime` of `effect/reactivity`, by a program over one file importing effect's public
// entries, whose checker follows it to wherever it is declared (resolved through the export path,
// not Atom.d.ts by its path in effect's dist/), and every name the type written imports is held to
// what those entries export. Each method of AtomRuntime<R, ER> (but `factory` and `layer`, which
// are no methods):
//
// - a signature whose parameters read R takes R as a type parameter of its own (before the first
//   one with a default), its result an Effect of what it made, requiring R less what effect-atom
//   gives every atom itself (Scope, AtomRegistry, Reactivity): `yield*` in make, what the atom
//   reads joins make's requirements;
// - a signature taking no argument that answers call signatures (the curried `fn<Arg>()`) answers
//   them rewritten the same way;
// - ER, the runtime's own error, is never (a service's runtime builds nothing that fails);
// - a name of effect's modules is imported from `effect`, of effect-atom's from
//   `effect/reactivity`, and one AtomRuntime's own file declares is `Atom.X`; a module neither
//   entry exports stops it, naming it.
//
// Beside them, the Atom module's own constructors, generated from Atom's types so they never
// diverge (and atoms can be used synchronously): every function the Atom module exports that makes
// an atom (a signature answering an atom, or a function answering one: its data-last and curried
// forms), found by TypeScript's checker, none listed by hand, but `runtime` and `context`, which
// make atoms runtimes (a service's runtime is the one its make reads, ScopedRuntime; one made a
// component instance would stay behind in the registry), and `keepAlive` and `setIdleTTL`, which
// keep an atom past its last reader and so past its instance (OUTLIVING). Each signature answers an
// Effect of what it makes, requiring nothing (they read no service), so every atom of a component's
// service is made through its runtime (no-plain-atoms) and keeps its own type: `make` of a value or
// a function of get a plain atom, `writable`, `fnSync`, `debounce` and the decorators as Atom has
// them. A name AtomRuntime has too (subscriptionRef, fn, pull) takes Atom's signatures after its
// own: a SubscriptionRef given directly makes a plain Writable, as Atom.subscriptionRef does. An
// Atom constructor running an Effect or a Stream that requires only what effect-atom gives an atom
// (AtomRegistry) runs it over make's services (an async result when needed, a sync result when
// possible): its requirements widen to a type parameter of its own, which the result carries, so
// `runtime.make` is synchronous when handed a value or a function of get answering one, and an
// AsyncResult when handed an Effect or a Stream (or a function answering one) that may read
// services. A factory of what its argument makes (`family`: its one parameter a function answering
// T, its result a function answering T) takes that function answering an Effect of T, under
// requirements its result carries, as its members are made through the runtime; the runtime unwraps
// family's alone, and another such factory stops the generator, naming it.
//
// A declaration file, types alone: the package's build (rootDir src) emits none of it, and the
// published package carries it as written (package.json's `files`, its `#generated/*` import).
// An AtomRuntime of another shape (a member neither a method nor `factory`/`layer`) stops it,
// naming the member.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import ts from "typescript"

const resolved = createRequire(import.meta.url)

/** The installed effect: its folder and version. */
const EFFECT = path.dirname(resolved.resolve("effect/package.json"))
const manifest: unknown = JSON.parse(readFileSync(path.join(EFFECT, "package.json"), "utf8"))
const version =
  typeof manifest === "object" &&
  manifest !== null &&
  "version" in manifest &&
  typeof manifest.version === "string"
    ? manifest.version
    : "unknown"

/** Where the type is written. */
const TARGET = new URL("../.generated/serviceRuntime.d.ts", import.meta.url)

/** The members of AtomRuntime that are no methods of it. */
const NOT_METHODS = new Set(["factory", "layer"])

/** The Atom module's functions making atoms runtimes, which no service's runtime hands on. */
const RUNTIMES = new Set(["runtime", "context"])

/**
 * The Atom module's functions keeping an atom past its last reader, which no service's runtime
 * hands on either: a service's atoms live as long as its instance (src/modules/compose/kept.ts;
 * releaseWhenUnread lets one go sooner), and effect-atom never lets go of an atom made keepAlive
 * (setIdleTTL's until its time runs out), nor of what it reads, so one would outlive the instance.
 * src/modules/compose/runtime.ts leaves out the same names (OUTLIVING).
 */
const OUTLIVING = new Set(["keepAlive", "setIdleTTL"])

/** The factories of what their argument makes whose members the runtime makes from Effects. */
const FACTORIES = new Set(["family"])

/**
 * The Atom constructors the runtime runs over make's services under a name AtomRuntime has not:
 * `make`, whose Effects and Streams src/modules/compose/runtime.ts hands to the runtime's `atom`.
 * One AtomRuntime has (fn, pull, subscriptionRef) is the runtime's own already.
 */
const RUN_BY_RUNTIME = new Set(["make"])

/** How a signature is written: an AtomRuntime method's, or an Atom constructor's. */
type Mode = "runtime" | "atom"

/** The program's one file, in the package's folder, so `effect` resolves as the package's own. */
const ROOT = path.join(import.meta.dirname, "..", "service-runtime.ts")

/**
 * It reads effect's public entries alone: what AtomRuntime is found through, and their exports;
 * effect/persistence for the KeyValueStore an Atom constructor (kvs) reads.
 */
const ROOT_TEXT = [
  'import type * as Core from "effect"',
  'import type * as Persistence from "effect/persistence"',
  'import type * as Reactive from "effect/reactivity"',
  "export type Runtime = Reactive.Atom.AtomRuntime<never>",
  "export type AnyAtom = Reactive.Atom.Atom<any>",
].join("\n")

/** How a bundler or TypeScript in a user's project resolves `effect`. */
const OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.Preserve,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ES2022,
  noEmit: true,
  types: [],
}

const host = ts.createCompilerHost(OPTIONS)
const program = ts.createProgram({
  rootNames: [ROOT],
  options: OPTIONS,
  host: {
    ...host,
    fileExists: (name) => name === ROOT || host.fileExists(name),
    readFile: (name) => (name === ROOT ? ROOT_TEXT : host.readFile(name)),
    getSourceFile: (name, language, onError, create) =>
      name === ROOT
        ? ts.createSourceFile(ROOT, ROOT_TEXT, language)
        : host.getSourceFile(name, language, onError, create),
  },
})
const checker = program.getTypeChecker()
const root = program.getSourceFile(ROOT)
if (root === undefined) throw new Error("The program read no file of its own.")

/** A symbol, through an import's or export's alias. */
const followed = (symbol: ts.Symbol | undefined): ts.Symbol | undefined =>
  symbol === undefined || (symbol.flags & ts.SymbolFlags.Alias) === 0
    ? symbol
    : checker.getAliasedSymbol(symbol)

/** The names each public entry exports (`effect`, `effect/reactivity`), by the entry. */
const ENTRIES: ReadonlyMap<string, ReadonlySet<string>> = new Map(
  root.statements.filter(ts.isImportDeclaration).flatMap((declaration) => {
    const module = checker.getSymbolAtLocation(declaration.moduleSpecifier)
    return module !== undefined && ts.isStringLiteral(declaration.moduleSpecifier)
      ? [
          [
            declaration.moduleSpecifier.text,
            new Set(checker.getExportsOfModule(module).map((one) => one.name)),
          ] as const,
        ]
      : []
  }),
)

/**
 * AtomRuntime as `effect/reactivity` exports it (`Atom.AtomRuntime`), wherever it is declared:
 * every declaration of it, as an interface may be declared again and merged (the first one's type
 * parameters and file read for all).
 */
const RUNTIME_DECLARATIONS = (() => {
  const alias = root.statements.find(ts.isTypeAliasDeclaration)
  const name =
    alias !== undefined &&
    ts.isTypeReferenceNode(alias.type) &&
    ts.isQualifiedName(alias.type.typeName)
      ? alias.type.typeName.right
      : undefined
  return (
    followed(
      name === undefined ? undefined : checker.getSymbolAtLocation(name),
    )?.declarations?.filter(ts.isInterfaceDeclaration) ?? []
  )
})()
const [runtime] = RUNTIME_DECLARATIONS
if (runtime === undefined)
  throw new Error("effect/reactivity exports no Atom.AtomRuntime interface.")

/** The file declaring it, whose own imports its names are read through. */
const file = runtime.getSourceFile()
if (RUNTIME_DECLARATIONS.some((declaration) => declaration.getSourceFile() !== file))
  throw new Error(
    "Atom.AtomRuntime is declared in more than one file, which the generator reads one of.",
  )
const SOURCE_FOLDER = path.dirname(file.fileName)
const printer = ts.createPrinter({ removeComments: true })

/** A node as TypeScript prints it. */
const printed = (node: ts.Node): string => printer.printNode(ts.EmitHint.Unspecified, node, file)

/** The package a module of effect's dist/ is imported from: `effect`, or `effect/<folder>`. */
const packageOf = (specifier: string): { readonly from: string; readonly module: string } => {
  const relative = path.relative(path.join(EFFECT, "dist"), path.resolve(SOURCE_FOLDER, specifier))
  const folder = path.dirname(relative)
  return {
    from: folder === "." ? "effect" : `effect/${folder.replaceAll(path.sep, "/")}`,
    module: path.basename(relative).replace(/\.ts$/u, ""),
  }
}

/** A name AtomRuntime's file imports: a module's namespace under an alias, or a module's name. */
interface Imported {
  readonly from: string
  readonly module: string
  /** The name imported, none for a module's namespace. */
  readonly name?: string
}

/** Every name AtomRuntime's file imports, by the name it has there. */
const IMPORTED: ReadonlyMap<string, Imported> = new Map(
  file.statements.filter(ts.isImportDeclaration).flatMap((declaration) => {
    const bindings = declaration.importClause?.namedBindings
    if (bindings === undefined || !ts.isStringLiteral(declaration.moduleSpecifier)) return []
    const { from, module } = packageOf(declaration.moduleSpecifier.text)
    if (ts.isNamespaceImport(bindings)) return [[bindings.name.text, { from, module }] as const]
    return bindings.elements.map(
      (element) =>
        [
          element.name.text,
          { from, module, name: (element.propertyName ?? element.name).text },
        ] as const,
    )
  }),
)

/** The names AtomRuntime's file declares itself: `Atom.X` in the type written. */
const LOCAL: ReadonlySet<string> = new Set(
  file.statements.flatMap((statement) =>
    (ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isFunctionDeclaration(statement)) &&
    statement.name !== undefined
      ? [statement.name.text]
      : ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.flatMap((one) =>
            ts.isIdentifier(one.name) ? [one.name.text] : [],
          )
        : [],
  ),
)

const [services, error] = runtime.typeParameters ?? []
if (services === undefined || error === undefined)
  throw new Error("AtomRuntime takes no services and error type parameters.")
/** AtomRuntime's own type parameters: its services' (R) and its error's (ER). */
const R = services.name.text
const ER = error.name.text

/**
 * What effect-atom gives every atom's Effect or Stream itself: none of a service's requirements.
 */
const OWN = "Scope.Scope | AtomRegistry.AtomRegistry | Reactivity.Reactivity"

/** The imports the type needs, by the name each has in it: those the rewrites below reach. */
const NEEDED: ReadonlyMap<string, Imported> = new Map([
  ["Effect", { from: "effect", module: "Effect" }],
  ["Scope", { from: "effect", module: "Scope" }],
  ["AtomRegistry", { from: "effect/reactivity", module: "AtomRegistry" }],
  ["Reactivity", { from: "effect/reactivity", module: "Reactivity" }],
])

/** Effect's Effect module, which every rewritten result is written in. */
const EFFECT_MODULE: Imported = { from: "effect", module: "Effect" }

/**
 * The module a name of the written type is read from, by its first name, and whether it is Atom's.
 */
const sourceOf = (name: string): Imported | undefined => {
  const imported = IMPORTED.get(name)
  if (imported !== undefined) return imported
  return LOCAL.has(name) ? { from: "effect/reactivity", module: "Atom", name } : undefined
}

/**
 * A type node with its names as the written type has them: ER never, a name its file imports by
 * its module (`Module.Name`) or under its alias, one it declares `Atom.X`; `scoped` the type
 * parameters in scope, left as they are.
 */
const rewritten = (node: ts.Node, scoped: ReadonlySet<string>, widen?: string): ts.Node => {
  const visit = (current: ts.Node): ts.Node => {
    if (widen !== undefined && atomsOwn(current) && ts.isTypeReferenceNode(current)) {
      const [made, failure, needs] = (current.typeArguments ?? []).map((argument) => {
        const visited = visit(argument)
        return ts.isTypeNode(visited) ? visited : argument
      })
      if (made !== undefined && failure !== undefined && needs !== undefined)
        return ts.factory.createTypeReferenceNode(current.typeName, [
          made,
          failure,
          ts.factory.createUnionTypeNode([needs, ts.factory.createTypeReferenceNode(widen)]),
        ])
    }
    if (!ts.isTypeReferenceNode(current) || !ts.isIdentifier(current.typeName))
      return ts.visitEachChild(current, visit, undefined)
    const name = current.typeName.text
    const args = current.typeArguments?.map((argument) => {
      const visited = visit(argument)
      return ts.isTypeNode(visited) ? visited : argument
    })
    if (name === ER && !scoped.has(name))
      return ts.factory.createKeywordTypeNode(ts.SyntaxKind.NeverKeyword)
    const source = scoped.has(name) ? undefined : sourceOf(name)
    return ts.factory.createTypeReferenceNode(
      source?.name === undefined
        ? current.typeName
        : ts.factory.createQualifiedName(ts.factory.createIdentifier(source.module), source.name),
      args,
    )
  }
  return visit(node)
}

/**
 * Whether a node is an Effect or a Stream an Atom constructor runs requiring only what effect-atom
 * gives an atom (its third type argument reading AtomRegistry): `Effect.Effect<A, E, Scope.Scope |
 * AtomRegistry>`, which the runtime runs over the services its make sees, so its requirements widen
 * to them.
 */
const atomsOwn = (node: ts.Node): boolean => {
  if (!ts.isTypeReferenceNode(node) || !ts.isQualifiedName(node.typeName)) return false
  const { left, right } = node.typeName
  const module = ts.isIdentifier(left) ? IMPORTED.get(left.text) : undefined
  const needs = node.typeArguments?.[2]
  return (
    needs !== undefined &&
    module?.name === undefined &&
    ((module?.module === "Effect" && right.text === "Effect") ||
      (module?.module === "Stream" && right.text === "Stream")) &&
    reads(needs, "AtomRegistry")
  )
}

/** Whether a node holds such an Effect or Stream anywhere in it. */
const runsEffects = (node: ts.Node): boolean =>
  atomsOwn(node) || node.getChildren(file).some(runsEffects)

/**
 * The modules the written type of a node reads, by the name each has in it: a qualified name's
 * namespace (`Effect.Effect`), and the module of a name it qualifies (`Atom.X`, `Module.Name`);
 * `scoped` the type parameters in scope.
 */
const reachedBy = (
  node: ts.Node,
  scoped: ReadonlySet<string>,
): ReadonlyArray<readonly [string, Imported]> => {
  const here =
    ts.isTypeReferenceNode(node) &&
    ts.isIdentifier(node.typeName) &&
    !scoped.has(node.typeName.text)
      ? sourceOf(node.typeName.text)
      : ts.isQualifiedName(node) && ts.isIdentifier(node.left)
        ? IMPORTED.get(node.left.text)
        : undefined
  const named = (() => {
    if (here === undefined) return []
    if (here.name !== undefined)
      return [[here.module, { from: here.from, module: here.module }] as const]
    return ts.isQualifiedName(node) && ts.isIdentifier(node.left)
      ? [[node.left.text, here] as const]
      : []
  })()
  return [...named, ...node.getChildren(file).flatMap((child) => reachedBy(child, scoped))]
}

/** A node rewritten, and the modules it reads. */
const writing = (node: ts.Node, scoped: ReadonlySet<string>, widen?: string) => ({
  node: rewritten(node, scoped, widen),
  reached: new Map(reachedBy(node, scoped)),
})

/** Whether a node reads a name. */
const reads = (node: ts.Node, name: string): boolean =>
  (ts.isIdentifier(node) && node.text === name) ||
  node.getChildren(file).some((child) => reads(child, name))

/** A call signature or function type rewritten, as text, and the names it reached. */
interface Written {
  readonly text: string
  readonly reached: ReadonlyMap<string, Imported>
}

/** Every name several writings reached. */
const together = (written: ReadonlyArray<{ readonly reached: ReadonlyMap<string, Imported> }>) =>
  new Map(written.flatMap(({ reached }) => [...reached]))

/** Call signatures written as a type literal's members. */
const literalOf = (
  signatures: ReadonlyArray<ts.SignatureDeclarationBase>,
  scoped: ReadonlySet<string>,
  mode: Mode,
): Written => {
  const written = signatures.map((signature) => signatureOf(signature, scoped, mode))
  return {
    text: `{\n${written.map(({ text }) => `  ${text}`).join("\n")}\n}`,
    reached: together(written),
  }
}

/**
 * A signature rewritten, as a call signature. One taking nothing and answering call signatures
 * answers them rewritten. Of an AtomRuntime method, one reading R takes R as its own type parameter
 * and answers an Effect of what it made, requiring R; any other as it is. Of an Atom constructor,
 * every one answers an Effect of what it made, requiring nothing (its own type parameters keep
 * their names, R among them).
 */
const signatureOf = (
  signature: ts.SignatureDeclarationBase,
  scoped: ReadonlySet<string>,
  mode: Mode,
): Written => {
  const factory = mode === "atom" ? factoryOf(signature) : undefined
  if (factory !== undefined) return factoryWritten(signature, factory, scoped)
  const own = (signature.typeParameters ?? []).map((parameter) => parameter.name.text)
  // An Atom constructor running an Effect or a Stream (Atom.make's, fn's, pull's,
  // subscriptionRef's) runs it over make's services in the runtime: its requirements widen to a
  // type parameter of its own, which the result carries, as AtomRuntime's methods' do.
  const widens = mode === "atom" && signature.parameters.some(runsEffects)
  const needs = widens
    ? (["R", "R_", "R__"].find((name) => !own.includes(name) && !scoped.has(name)) ?? "R")
    : R
  const inScope = new Set([...scoped, ...own, ...(mode === "runtime" || widens ? [needs] : [])])
  const readsR =
    widens || (mode === "runtime" && signature.parameters.some((parameter) => reads(parameter, R)))
  const wraps = mode === "atom" || readsR
  const parameters = signature.parameters.map((parameter) =>
    writing(parameter, inScope, widens ? needs : undefined),
  )
  const typeParameters = (signature.typeParameters ?? []).map((parameter) =>
    writing(parameter, inScope),
  )
  // R before the first type parameter with a default: none without one may follow it.
  const firstDefault = (signature.typeParameters ?? []).findIndex(
    (parameter) => parameter.default !== undefined,
  )
  const named = typeParameters.map(({ node }) => printed(node))
  const at = firstDefault === -1 ? named.length : firstDefault
  const typeList = readsR ? [...named.slice(0, at), needs, ...named.slice(at)] : named
  const head = `${typeList.length === 0 ? "" : `<${typeList.join(", ")}>`}(${parameters
    .map(({ node }) => printed(node))
    .join(", ")})`
  const result = signature.type
  if (result === undefined) throw new Error("A signature of AtomRuntime has no result type.")
  const literal =
    signature.parameters.length === 0 &&
    ts.isTypeLiteralNode(result) &&
    result.members.every(ts.isCallSignatureDeclaration)
      ? literalOf(result.members.filter(ts.isCallSignatureDeclaration), inScope, mode)
      : undefined
  const answered =
    literal ??
    (() => {
      const made = writing(result, inScope)
      if (!wraps) return { text: printed(made.node), reached: made.reached }
      return readsR
        ? {
            text: `Effect.Effect<${printed(made.node)}, never, Exclude<${needs}, ${OWN}>>`,
            reached: new Map([...made.reached, ...NEEDED]),
          }
        : {
            text: `Effect.Effect<${printed(made.node)}>`,
            reached: new Map([...made.reached, ["Effect", EFFECT_MODULE] as const]),
          }
    })()
  return {
    text: `${head}: ${answered.text};`,
    reached: together([...parameters, ...typeParameters, answered]),
  }
}

/** A method's or constructor's type, as its call signatures; none for any other type. */
const signaturesOf = (
  type: ts.TypeNode | undefined,
): ReadonlyArray<ts.SignatureDeclarationBase> | undefined => {
  if (type !== undefined && ts.isFunctionTypeNode(type)) return [type]
  return type !== undefined &&
    ts.isTypeLiteralNode(type) &&
    type.members.every(ts.isCallSignatureDeclaration)
    ? type.members.filter(ts.isCallSignatureDeclaration)
    : undefined
}

/**
 * A factory of what its argument makes (`family`): its one parameter a function answering a type
 * parameter T, its result a function answering T. The parameter's function type and T's name.
 */
const factoryOf = (
  signature: ts.SignatureDeclarationBase,
): { readonly made: string; readonly argument: ts.FunctionTypeNode } | undefined => {
  const [parameter, ...rest] = signature.parameters
  const own = new Set((signature.typeParameters ?? []).map((one) => one.name.text))
  const named = (node: ts.TypeNode | undefined): string | undefined =>
    node !== undefined &&
    ts.isTypeReferenceNode(node) &&
    ts.isIdentifier(node.typeName) &&
    own.has(node.typeName.text)
      ? node.typeName.text
      : undefined
  const argument = parameter?.type
  const result = signature.type
  if (
    argument === undefined ||
    result === undefined ||
    rest.length > 0 ||
    !ts.isFunctionTypeNode(argument) ||
    !ts.isFunctionTypeNode(result)
  )
    return undefined
  const made = named(argument.type)
  return made !== undefined && made === named(result.type) ? { made, argument } : undefined
}

/**
 * A factory written for the runtime: its argument a function answering an Effect of what it makes,
 * requiring what its result carries (a type parameter of its own, never unless inferred).
 */
const factoryWritten = (
  signature: ts.SignatureDeclarationBase,
  { made, argument }: { readonly made: string; readonly argument: ts.FunctionTypeNode },
  scoped: ReadonlySet<string>,
): Written => {
  const own = (signature.typeParameters ?? []).map((parameter) => parameter.name.text)
  const needs = ["R", "R_", "R__"].find((name) => !own.includes(name) && !scoped.has(name)) ?? "R"
  const inScope = new Set([...scoped, ...own, needs])
  const typeParameters = (signature.typeParameters ?? []).map((parameter) =>
    writing(parameter, inScope),
  )
  const inner = argument.parameters.map((parameter) => writing(parameter, inScope))
  const [parameter] = signature.parameters
  const name = parameter === undefined ? "f" : parameter.name.getText(file)
  const answering = `(${inner.map(({ node }) => printed(node)).join(", ")}) => ${made}`
  const head = `<${[...typeParameters.map(({ node }) => printed(node)), `${needs} = never`].join(
    ", ",
  )}>(${name}: (${inner.map(({ node }) => printed(node)).join(", ")}) => Effect.Effect<${made}, never, ${needs}>)`
  return {
    text: `${head}: Effect.Effect<${answering}, never, ${needs}>;`,
    reached: new Map([
      ...together([...typeParameters, ...inner]),
      ["Effect", EFFECT_MODULE] as const,
    ]),
  }
}

/** Each method of AtomRuntime, as its call signatures. */
const RUNTIME_METHODS: ReadonlyMap<string, ReadonlyArray<ts.SignatureDeclarationBase>> = new Map(
  RUNTIME_DECLARATIONS.flatMap((declaration) => [...declaration.members]).flatMap((member) => {
    const name = member.name?.getText(file)
    if (name === undefined || NOT_METHODS.has(name)) return []
    const signatures = signaturesOf(ts.isPropertySignature(member) ? member.type : undefined)
    if (signatures === undefined)
      throw new Error(
        `AtomRuntime's ${name} is neither a method nor one of ${[...NOT_METHODS].join(", ")}.`,
      )
    return [[name, signatures] as const]
  }),
)

/** Any atom (`Atom.Atom<any>`), what a constructor's result is held to. */
const ANY_ATOM = (() => {
  const alias = root.statements
    .filter(ts.isTypeAliasDeclaration)
    .find((one) => one.name.text === "AnyAtom")
  return alias === undefined ? undefined : checker.getTypeAtLocation(alias.name)
})()
if (ANY_ATOM === undefined) throw new Error("The program declares no AnyAtom.")

/** Whether a type is an atom's (a type parameter by its constraint). */
const isAtom = (type: ts.Type): boolean => checker.isTypeAssignableTo(type, ANY_ATOM)

/** Whether a signature makes an atom: its result one, or a function answering one. */
const makesAtom = (signature: ts.Signature): boolean => {
  const result = signature.getReturnType()
  return isAtom(result) || result.getCallSignatures().some((one) => isAtom(one.getReturnType()))
}

/** The Atom module, as `effect/reactivity` exports it (`Atom`). */
const ATOM_MODULE = (() => {
  const reactive = root.statements
    .filter(ts.isImportDeclaration)
    .find(
      (one) =>
        ts.isStringLiteral(one.moduleSpecifier) && one.moduleSpecifier.text === "effect/reactivity",
    )
  const entry =
    reactive === undefined ? undefined : checker.getSymbolAtLocation(reactive.moduleSpecifier)
  return followed(
    entry === undefined
      ? undefined
      : checker.getExportsOfModule(entry).find((one) => one.name === "Atom"),
  )
})()
if (ATOM_MODULE === undefined) throw new Error("effect/reactivity exports no Atom module.")

/**
 * A function's declarations, as their call signatures: a const's type, or a function's overloads.
 */
const declaredSignatures = (symbol: ts.Symbol): ReadonlyArray<ts.SignatureDeclarationBase> =>
  (symbol.declarations ?? []).flatMap((declaration) => {
    if (declaration.getSourceFile() !== file)
      throw new Error(`Atom's ${symbol.name} is declared outside the file AtomRuntime is.`)
    if (ts.isFunctionDeclaration(declaration)) return [declaration]
    return ts.isVariableDeclaration(declaration) ? (signaturesOf(declaration.type) ?? []) : []
  })

/**
 * Each of the Atom module's constructors (above), as its call signatures: every function it exports
 * a signature of which makes an atom, or is a factory of what its argument makes (family), but the
 * runtimes' makers.
 */
const ATOM_CONSTRUCTORS: ReadonlyMap<string, ReadonlyArray<ts.SignatureDeclarationBase>> = new Map(
  checker.getExportsOfModule(ATOM_MODULE).flatMap((exported) => {
    const symbol = followed(exported)
    if (
      symbol === undefined ||
      (symbol.flags & ts.SymbolFlags.Value) === 0 ||
      RUNTIMES.has(exported.name) ||
      OUTLIVING.has(exported.name)
    )
      return []
    const declared = declaredSignatures(symbol)
    const makes =
      checker.getTypeOfSymbol(symbol).getCallSignatures().some(makesAtom) ||
      declared.some((signature) => factoryOf(signature) !== undefined)
    if (!makes) return []
    if (declared.length === 0)
      throw new Error(`Atom's ${exported.name} makes an atom but declares no signature.`)
    return [[exported.name, declared] as const]
  }),
)

// The factories the generator writes are the ones the runtime unwraps (FACTORIES): another stops
// it, as the runtime would hand its members on unmade.
;[...ATOM_CONSTRUCTORS].forEach(([name, signatures]) => {
  if (!FACTORIES.has(name) && signatures.some((signature) => factoryOf(signature) !== undefined))
    throw new Error(
      `Atom's ${name} is a factory of what its argument makes, which the runtime does not unwrap (src/modules/compose/runtime.ts unwraps ${[...FACTORIES].join(", ")}).`,
    )
})

// An Atom constructor whose Effects or Streams the type widens to make's services is one the
// runtime runs over them: AtomRuntime's own, or one runtime.ts routes (RUN_BY_RUNTIME); another
// stops it, as its Effects would find none of the services its type allows.
;[...ATOM_CONSTRUCTORS].forEach(([name, signatures]) => {
  if (
    !RUN_BY_RUNTIME.has(name) &&
    !RUNTIME_METHODS.has(name) &&
    signatures.some((signature) => signature.parameters.some(runsEffects))
  )
    throw new Error(
      `Atom's ${name} runs an Effect or a Stream, which the runtime does not run over make's services (src/modules/compose/runtime.ts routes ${[...RUN_BY_RUNTIME].join(", ")}).`,
    )
})

/**
 * Each member of the runtime, written: AtomRuntime's methods (their signatures, then Atom's of the
 * same name), and Atom's other constructors.
 */
const methods = [...new Set([...RUNTIME_METHODS.keys(), ...ATOM_CONSTRUCTORS.keys()])]
  .toSorted((one, other) => one.localeCompare(other))
  .map((name): readonly [string, Written] => {
    const written = [
      ...(RUNTIME_METHODS.get(name) ?? []).map((signature) =>
        signatureOf(signature, new Set(), "runtime"),
      ),
      ...(ATOM_CONSTRUCTORS.get(name) ?? []).map((signature) =>
        signatureOf(signature, new Set(), "atom"),
      ),
    ]
    return [
      name,
      {
        text: `{\n${written.map(({ text }) => `  ${text}`).join("\n")}\n}`,
        reached: together(written),
      },
    ]
  })

const reached = together(methods.map(([, written]) => written))
// Every module the type imports is one its entry exports, as a user of effect imports it.
;[...reached.values()].forEach(({ from, module }) => {
  if (ENTRIES.get(from)?.has(module) !== true)
    throw new Error(`The type written imports ${module} from ${from}, which does not export it.`)
})
/** The imports, a statement a package, its names sorted. */
const imports = [...new Set([...reached.values()].map(({ from }) => from))]
  .toSorted((one, other) => one.localeCompare(other))
  .map((from) => {
    const names = [...reached]
      .filter(([, imported]) => imported.from === from)
      .map(([alias, { module }]) => (alias === module ? module : `${module} as ${alias}`))
      .toSorted((one, other) => one.localeCompare(other))
    return `import type { ${names.join(", ")} } from "${from}"`
  })

const text = `// Generated by scripts/generate.ts from effect@${version}'s Atom.AtomRuntime and Atom's constructors (effect/reactivity):
// do not edit; \`npm run generate\` writes it again.
${imports.join("\n")}

/**
 * The atoms runtime a service's make reads (\`yield* ScopedRuntime\`): effect-atom's AtomRuntime
 * API and the Atom module's constructors, each answering an Effect of what it makes, its
 * requirements the atom's, to \`yield*\` in make.
 */
export interface ServiceRuntime {
${methods.map(([name, { text: written }]) => `  readonly ${name}: ${written.replaceAll("\n", "\n  ")}`).join("\n")}
}
`

mkdirSync(new URL(".", TARGET), { recursive: true })
writeFileSync(TARGET, text)
console.log(`generate: .generated/serviceRuntime.d.ts from effect@${version}'s AtomRuntime`)
