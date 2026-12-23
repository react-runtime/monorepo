// The atoms of a program on TypeScript 7: the eslint module's atoms.ts asked through TypeScript 7's
// API, the same reading (see it for what it reads and why): an atom read followed to the atom's
// definition across files, the atoms a definition reads, an atom a factory makes its caller's, a
// runtime's constructors read off their interface (RUNTIMES), and the service and module a file is
// in. Each answer is kept for the snapshot, and what a definition's reads ask is asked together.
import {
  isArrowFunction,
  isAsExpression,
  isBlock,
  isCallExpression,
  isExpression,
  isFunctionDeclaration,
  isFunctionExpression,
  isIdentifier,
  isNonNullExpression,
  isParameterDeclaration,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isReturnStatement,
  isSatisfiesExpression,
  isShorthandPropertyAssignment,
  isSpreadElement,
  isVariableDeclaration,
  isYieldExpression,
  SyntaxKind,
  type ArrowFunction,
  type CallExpression,
  type Expression,
  type FunctionDeclaration,
  type FunctionExpression,
  type Node,
  type SourceFile,
  type VariableDeclaration,
} from "@typescript/native/ast"
import { SymbolFlags, type Symbol as TsSymbol } from "@typescript/native/async"
import { MutableHashMap } from "effect"
import { below, lazy, memo, nodeKey, same, type DrawnTree } from "./tree.ts"

/** The getter unless named: effect-atom's `get`. */
export const GETTERS: ReadonlyArray<string> = Object.freeze(["get"])

/** The hooks unless named: effect-atom's reading ones (useAtomSet only writes). */
export const HOOKS: ReadonlyArray<string> = Object.freeze([
  "useAtomValue",
  "useAtom",
  "useAtomSuspense",
])

/** The root services' files unless named: domain state. */
export const SINGLETONS: ReadonlyArray<string> = Object.freeze(["src/services/**"])

/** A getter's reading methods (its `set`, `setSelf`, `refresh` and `mount` read nothing). */
const READING_METHODS = new Set(["once", "result", "some", "stream"])

/** A test's file: what it reads it checks, depending on nothing. */
export const TEST_FILE = /(?:\.(?:spec|test)\.[cm]?[jt]sx?|\/(?:test|tests)\/[^/]+)$/u

/** The folder a module keeps its services in. */
export const SERVICES_FOLDER = "services"

/** The folder a module keeps its own components in: part of its module. */
const COMPONENTS_FOLDER = "components"

/** Calls of the Atom module that make an atom, by name: Effect's constructors and combinators. */
const ATOM_CALL =
  /^Atom\.(?:batch|debounce|family|fn|fnSync|keepAlive|kvs|make|map|mapResult|pull|readable|searchParam|subscribable|subscriptionRef|withReactivity|writable)$/u

/**
 * The interfaces whose every method makes an atom: ServiceRuntime and effect-atom's AtomRuntime.
 */
const RUNTIMES: ReadonlySet<string> = new Set(["ServiceRuntime", "AtomRuntime"])

/** A declaration file's path. */
const DECLARATION_FILE = /\.d\.[cm]?ts$/u

/**
 * A function a factory is: a function declaration, or a variable's arrow or function expression.
 */
export type Factory = ArrowFunction | FunctionDeclaration | FunctionExpression

/**
 * An atom's definition: the node that is it (the expression its reads are in, or for a factory's
 * atom the call making it, each call an atom of its own), its name, and its file.
 */
export interface Definition {
  readonly node: Node
  readonly name: string
  readonly file: string
  /** A factory's atom: the function called, and the atom it returns, where its reads are. */
  readonly made?: { readonly fn: Factory; readonly body: Node }
}

/** A path with forward slashes. */
export const slashed = (file: string): string => file.replaceAll("\\", "/")

/** A glob's alternatives, its first brace (`{ts,tsx}`, unnested) expanded, then the rest. */
const expanded = (glob: string): ReadonlyArray<string> => {
  const found = /\{(?<choices>[^{}]*)\}/u.exec(glob)
  if (found === null) return [glob]
  const before = glob.slice(0, found.index)
  const after = glob.slice(found.index + found[0].length)
  return (found.groups?.choices ?? "")
    .split(",")
    .flatMap((choice) => expanded(`${before}${choice}${after}`))
}

/** One glob, braces expanded, as a regular expression's source. */
const globSource = (glob: string): string =>
  `^${glob
    .split(/(?<token>\*\*\/?|\*|\?)/u)
    .map((part) => {
      if (part === "**/") return "(?:.*/)?"
      if (part === "**") return ".*"
      if (part === "*") return "[^/]*"
      if (part === "?") return "[^/]"
      return part.replaceAll(/[$()+.[\\\]^{|}]/gu, String.raw`\$&`)
    })
    .join("")}$`

/** A glob as a regular expression over a path with forward slashes: `**`, `*`, `?` and braces. */
export const globPattern = (glob: string): RegExp =>
  new RegExp(expanded(glob).map(globSource).join("|"), "u")

/**
 * An expression without what changes nothing it names: parentheses, type assertions, `!` and a
 * `yield*`.
 */
const bare = (expression: Expression): Expression => {
  if (
    isParenthesizedExpression(expression) ||
    isAsExpression(expression) ||
    isSatisfiesExpression(expression) ||
    isNonNullExpression(expression)
  )
    return bare(expression.expression)
  return isYieldExpression(expression) &&
    expression.asteriskToken !== undefined &&
    expression.expression !== undefined
    ? bare(expression.expression)
    : expression
}

/** The expression a function returns, a concise body's or its first return statement's. */
const returnedBy = (fn: Factory): Expression | undefined => {
  if (isArrowFunction(fn) && !isBlock(fn.body)) return fn.body
  const { body } = fn
  return body !== undefined && isBlock(body)
    ? body.statements.find(isReturnStatement)?.expression
    : undefined
}

/** Whether a function returns a call, read by syntax: what a factory must. */
const returnsCall = (fn: Factory): boolean => {
  const returned = returnedBy(fn)
  return returned !== undefined && isCallExpression(bare(returned))
}

/** Whether a call's callee reads an atom: a getter, or one of its reading methods. */
export const isGetterRead = (callee: Expression, getters: ReadonlySet<string>): boolean =>
  (isIdentifier(callee) && getters.has(callee.text)) ||
  (isPropertyAccessExpression(callee) &&
    isIdentifier(callee.expression) &&
    getters.has(callee.expression.text) &&
    READING_METHODS.has(callee.name.text))

/** An atom as a message names it: its file's name and its own, less the Atom suffix. */
export const labelOf = (definition: Definition): string => {
  const file = slashed(definition.file)
  const base = file
    .slice(file.lastIndexOf("/") + 1)
    .replace(/\.[cm]?[jt]sx?$/u, "")
    .replace(/\.service$/u, "Service")
  return `${base}.${definition.name.replace(/Atom$/u, "")}`
}

/**
 * A file's module: the folder holding it, or the one holding the services or components folder it
 * is in.
 */
export const moduleOf = (file: string): string => {
  const parts = slashed(file).split("/").slice(0, -1)
  const inside = Math.max(parts.lastIndexOf(SERVICES_FOLDER), parts.lastIndexOf(COMPONENTS_FOLDER))
  return (inside === -1 ? parts : parts.slice(0, inside)).join("/")
}

/**
 * A file's service: the root service's folder inside a services folder, a module's `services/`
 * folder; in no services folder, its module.
 */
export const serviceOf = (file: string): string => {
  const parts = slashed(file).split("/").slice(0, -1)
  const services = parts.lastIndexOf(SERVICES_FOLDER)
  if (services === -1) return moduleOf(file)
  return parts.slice(0, services + (services + 1 < parts.length ? 2 : 1)).join("/")
}

/** The atoms of a program: the eslint module's Analysis, asked of TypeScript 7. */
export interface Atoms {
  readonly definitionOf: (expression: Node) => Promise<Definition | undefined>
  readonly readsOf: (definition: Definition) => Promise<ReadonlyArray<Definition>>
  readonly factoryOf: (call: CallExpression) => Promise<Factory | undefined>
  /** The atom-making call an expression is, an Atom constructor's or a runtime's (RUNTIMES). */
  readonly atomCallOf: (expression: Expression | undefined) => Promise<CallExpression | undefined>
  /** The atom a constructor's call is made over, its first argument, when made elsewhere. */
  readonly decoratedBy: (call: CallExpression) => Promise<Expression | undefined>
  /** Every node of a file, walked once a snapshot (the tree's). */
  readonly nodesIn: (file: SourceFile) => ReadonlyArray<Node>
}

/** The atoms of `tree`'s program, with `getters` the names reads go through. */
export const atomsOf = (tree: DrawnTree, getters: ReadonlySet<string>): Atoms => {
  const { checker, symbolOf, nodeOf } = tree

  /**
   * The declarations of `symbol` that can define an atom or a factory's parameter: none in a
   * declaration file, which has no initializer and no body, so those are left unfetched
   * (effect's Effect.d.ts among them, otherwise fetched 18 times for atom-service-depth on a large
   * app).
   */
  const sourceDeclarationsOf = async (
    symbol: TsSymbol | undefined,
  ): Promise<ReadonlyArray<Node>> => {
    const handles = (symbol?.declarations ?? []).filter(
      (handle) => !DECLARATION_FILE.test(handle.path),
    )
    const resolved = await Promise.all(handles.map(nodeOf))
    return resolved.filter((node) => node !== undefined)
  }

  const constructing = MutableHashMap.empty<string, Promise<boolean>>()
  /**
   * Whether a call makes an atom: an Atom constructor's, by name, or a method a runtime's
   * interface declares (RUNTIMES), read off the method's declaration.
   */
  const constructs = async (call: CallExpression): Promise<boolean> =>
    memo(constructing, nodeKey(call), async () => {
      if (ATOM_CALL.test(call.expression.getText().replaceAll(/\s+/gu, ""))) return true
      if (!isPropertyAccessExpression(call.expression)) return false
      const symbol = await symbolOf(call.expression.name)
      return symbol !== undefined && runtimeMember(symbol)
    })

  const runtimeMembers = MutableHashMap.empty<string, Promise<boolean>>()
  /** A member as declared: its first declaration's place, else its own id. */
  const memberKey = (symbol: TsSymbol): string => {
    const [declared] = symbol.declarations
    return declared === undefined
      ? String(symbol.id)
      : `${declared.sourceFileId}:${String(declared.index)}`
  }
  /**
   * Whether `symbol` is a method a runtime's interface declares, asked once a symbol: only an
   * interface's member (a method or property signature) can be one, read off its declarations'
   * kinds without asking; then its owner, an interface of RUNTIMES (its symbol's flags: what the
   * ESLint rule read off the member's declaration's parent), so no declaration is fetched
   * (otherwise, on a large app, 4,765 calls asked their owner each, 6.8 s finding the reads).
   */
  const runtimeMember = async (symbol: TsSymbol): Promise<boolean> =>
    // Once a declared member: each instantiation of a generic one is a symbol of its own (1,066
    // owners asked for a large app by symbol).
    memo(runtimeMembers, memberKey(symbol), async () => {
      const members = symbol.declarations.some(
        (handle) =>
          handle.kind === SyntaxKind.MethodSignature ||
          handle.kind === SyntaxKind.PropertySignature,
      )
      if (!members) return false
      const owner = await symbol.getParent()
      return (
        owner !== undefined &&
        RUNTIMES.has(owner.name) &&
        (owner.flags & SymbolFlags.Interface) !== 0
      )
    })

  /**
   * The atom-making call an expression is, through `.pipe(...)`, type assertions and a `yield*`.
   */
  const atomCallOf = async (
    expression: Expression | undefined,
  ): Promise<CallExpression | undefined> => {
    if (expression === undefined) return undefined
    const inner = bare(expression)
    if (!isCallExpression(inner)) return undefined
    if (await constructs(inner)) return inner
    return isPropertyAccessExpression(inner.expression) && inner.expression.name.text === "pipe"
      ? atomCallOf(inner.expression.expression)
      : undefined
  }

  /** The function a call calls, when it returns an atom it makes: a factory. */
  const factoryOf = async (call: CallExpression): Promise<Factory | undefined> => {
    const callee = isPropertyAccessExpression(call.expression)
      ? call.expression.name
      : call.expression
    // A name no factory can be called by is not asked about (asking every call's callee made 1,072
    // of a large app's 1,563 requests for atom-service-depth).
    if (isIdentifier(callee) && !factoryNames().has(callee.text)) return undefined
    const symbol = await symbolOf(callee)
    return symbol === undefined ? undefined : factoryNamed(symbol)
  }

  /**
   * The names a factory may be called by: every function in the program's files returning a call
   * (an atom constructor's, `.pipe(...)`'s, or any other: what a factory returns, read by syntax
   * alone), by its name or what imports rename it to (the tree's namesFor).
   */
  const factoryNames = lazy((): ReadonlySet<string> => {
    const named = tree.files.flatMap((file) =>
      tree.nodesIn(file).flatMap((node): ReadonlyArray<string> => {
        if (isFunctionDeclaration(node))
          return node.name !== undefined && returnsCall(node) ? [node.name.text] : []
        if (!isVariableDeclaration(node) || !isIdentifier(node.name)) return []
        const { initializer } = node
        return initializer !== undefined &&
          (isArrowFunction(initializer) || isFunctionExpression(initializer)) &&
          returnsCall(initializer)
          ? [node.name.text]
          : []
      }),
    )
    return tree.namesFor(new Set(named))
  })

  const factories = MutableHashMap.empty<number, Promise<Factory | undefined>>()
  /** The factory `symbol` names, if it names one, asked once a symbol. */
  const factoryNamed = async (symbol: TsSymbol): Promise<Factory | undefined> =>
    memo(factories, symbol.id, async () => {
      // Only a variable or a function declared outside a declaration file can be one (no body, no
      // initializer otherwise): the others are left unfetched.
      const [handle] = symbol.declarations
      if (
        handle === undefined ||
        (handle.kind !== SyntaxKind.VariableDeclaration &&
          handle.kind !== SyntaxKind.FunctionDeclaration) ||
        DECLARATION_FILE.test(handle.path)
      )
        return
      const declaration = await nodeOf(handle)
      const initializer =
        declaration !== undefined && isVariableDeclaration(declaration)
          ? declaration.initializer
          : undefined
      const fn =
        initializer !== undefined &&
        (isArrowFunction(initializer) || isFunctionExpression(initializer))
          ? initializer
          : declaration !== undefined && isFunctionDeclaration(declaration)
            ? declaration
            : undefined
      return fn === undefined || (await atomCallOf(returnedBy(fn))) === undefined ? undefined : fn
    })

  /** A variable's definition: the atom it is made as, or the atom a factory it calls returns. */
  const variableDefinition = async (
    declaration: VariableDeclaration,
    depth: number,
  ): Promise<Definition | undefined> => {
    const name = declaration.name.getText()
    const file = declaration.getSourceFile().fileName
    const { initializer } = declaration
    const call = await atomCallOf(initializer)
    if (call !== undefined) return { node: call, name, file }
    if (initializer === undefined) return undefined
    // Through a `yield*` too: a factory answering an Effect of what its runtime makes.
    const value = bare(initializer)
    if (isIdentifier(value) || isPropertyAccessExpression(value)) return follow(value, depth + 1)
    if (!isCallExpression(value)) return undefined
    // A factory: the atom the function it calls returns, its caller's, reading what the call hands
    // it.
    const fn = await factoryOf(value)
    const returned = fn === undefined ? undefined : await atomCallOf(returnedBy(fn))
    return fn === undefined || returned === undefined
      ? undefined
      : { node: value, name, file, made: { fn, body: returned } }
  }

  /** The first of `declarations` defining an atom, in order. */
  const firstDefinition = async (
    declarations: ReadonlyArray<Node>,
    depth: number,
  ): Promise<Definition | undefined> => {
    const [declaration, ...rest] = declarations
    if (declaration === undefined) return undefined
    const found = await definitionAt(declaration, depth)
    return found ?? firstDefinition(rest, depth)
  }

  const shorthandValues = MutableHashMap.empty<string, Promise<TsSymbol | undefined>>()
  /** The definition a declaration of a followed name gives. */
  const definitionAt = async (
    declaration: Node,
    depth: number,
  ): Promise<Definition | undefined> => {
    if (isVariableDeclaration(declaration)) return variableDefinition(declaration, depth)
    if (isPropertyAssignment(declaration)) return follow(declaration.initializer, depth + 1)
    if (!isShorthandPropertyAssignment(declaration)) return undefined
    // Asked once a property, not again for every read through the same `{ items }` (405 for a
    // large app).
    const valueSymbol = await memo(shorthandValues, nodeKey(declaration), async () =>
      checker.getShorthandAssignmentValueSymbol(declaration),
    )
    const values = await sourceDeclarationsOf(valueSymbol)
    const value = values.find(isVariableDeclaration)
    return value === undefined ? undefined : variableDefinition(value, depth)
  }

  /** The definition an expression's atom comes from, if the program shows it. */
  const follow = async (expression: Node, depth = 0): Promise<Definition | undefined> => {
    if (depth > 8) return undefined
    // An atom made right here, a property of a service's returned object: its own definition.
    const inline = isExpression(expression) ? await atomCallOf(expression) : undefined
    if (inline !== undefined) {
      const { parent } = expression
      const name = isPropertyAssignment(parent) ? parent.name.getText() : "atom"
      return { node: inline, name, file: expression.getSourceFile().fileName }
    }
    if (isExpression(expression) && !same(bare(expression), expression))
      return follow(bare(expression), depth + 1)
    // A family called with its key: the family's definition.
    if (isCallExpression(expression)) return follow(expression.expression, depth + 1)
    const target = isPropertyAccessExpression(expression) ? expression.name : expression
    return firstDefinition(await sourceDeclarationsOf(await symbolOf(target)), depth)
  }

  const definitions = MutableHashMap.empty<string, Promise<Definition | undefined>>()
  const definitionOf = async (expression: Node): Promise<Definition | undefined> =>
    memo(definitions, nodeKey(expression), async () => follow(expression))

  const readsAt = MutableHashMap.empty<string, Promise<ReadonlyArray<Definition>>>()
  /**
   * The atoms a definition reads: its getters' reads, and a combinator's atom. An atom made in a
   * factory's call is the factory's atom's own: its reads are the factory's atom's.
   */
  const readsOf = async (definition: Definition): Promise<ReadonlyArray<Definition>> =>
    memo(readsAt, nodeKey(definition.node), async () => {
      const { made, node } = definition
      const handed = made !== undefined && isCallExpression(node) ? node.arguments : []
      /** A factory's parameter as the call making the atom hands it (a family's, called inside). */
      const bound = async (expression: Expression): Promise<Definition | undefined> => {
        if (made === undefined || !isCallExpression(node)) return undefined
        if (isCallExpression(expression)) return bound(expression.expression)
        if (!isIdentifier(expression)) return undefined
        const declarations = await sourceDeclarationsOf(await symbolOf(expression))
        const parameter = declarations.find(isParameterDeclaration)
        const index =
          parameter === undefined ? -1 : made.fn.parameters.findIndex((one) => same(one, parameter))
        const argument = index === -1 ? undefined : node.arguments[index]
        return argument === undefined || (await atomCallOf(argument)) !== undefined
          ? undefined
          : definitionOf(argument)
      }
      /** The read a call below the definition makes, if any. */
      const readBy = async (call: CallExpression): Promise<Definition | undefined> => {
        const [first] = call.arguments
        if (first === undefined) return undefined
        // A getter's read, or the atom a constructor is made over: one made right there is this
        // definition's own, its reads found below.
        const reads =
          isGetterRead(call.expression, getters) ||
          ((await constructs(call)) && (await atomCallOf(first)) === undefined)
        return reads ? ((await definitionOf(first)) ?? bound(first)) : undefined
      }
      /** The reads of the calls below `root`, in the order met. */
      const readsBelow = async (root: Node): Promise<ReadonlyArray<Definition>> => {
        const found = await Promise.all(
          below(root, root.getSourceFile()).filter(isCallExpression).map(readBy),
        )
        return found.filter(
          (read): read is Definition => read !== undefined && !same(read.node, node),
        )
      }
      const atomsHanded = await Promise.all(
        handed.map(async (argument) =>
          (await atomCallOf(argument)) === undefined ? [] : readsBelow(argument),
        ),
      )
      const all = [...(await readsBelow(made?.body ?? node)), ...atomsHanded.flat()]
      return all.filter(
        (read, index) => all.findIndex((other) => same(other.node, read.node)) === index,
      )
    })

  const decoratedBy = async (call: CallExpression): Promise<Expression | undefined> => {
    const [first] = call.arguments
    return first !== undefined &&
      (await constructs(call)) &&
      (await atomCallOf(first)) === undefined &&
      (await definitionOf(first)) !== undefined
      ? first
      : undefined
  }

  return { definitionOf, readsOf, factoryOf, atomCallOf, decoratedBy, nodesIn: tree.nodesIn }
}

/**
 * The arguments through which a call reads atoms: each atom handed to an atom utility (a factory)
 * but one made right there (the factory's atom's own); else a getter's or a hook's first, or the
 * atom a constructor is made over (a decorator's), read by the atom it makes.
 */
export const readArguments = async (
  atoms: Atoms,
  call: CallExpression,
  {
    getters,
    hooks,
  }: { readonly getters: ReadonlySet<string>; readonly hooks: ReadonlySet<string> },
): Promise<ReadonlyArray<Expression>> => {
  if ((await atoms.factoryOf(call)) !== undefined) {
    const handed = await Promise.all(
      call.arguments.map(
        async (argument) =>
          !isSpreadElement(argument) && (await atoms.atomCallOf(argument)) === undefined,
      ),
    )
    return call.arguments.filter((_, index) => handed[index] === true)
  }
  const [argument] = call.arguments
  if (argument === undefined || isSpreadElement(argument)) return []
  const reads =
    isGetterRead(call.expression, getters) ||
    (isIdentifier(call.expression) && hooks.has(call.expression.text)) ||
    (await atoms.decoratedBy(call)) !== undefined
  return reads ? [argument] : []
}
