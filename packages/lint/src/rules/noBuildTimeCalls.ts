// no-build-time-calls on TypeScript 7: the eslint module's noBuildTimeCalls.ts asked of TypeScript
// 7, the same judgement and message. See it for what it judges and why: a function of an abstract
// service's instance called while its reader is built is reported. ESLint followed a callee to the
// variable it is rooted in through its scopes; here a variable is the identifier's own symbol (an
// import's alias not followed, as a scope sees an import as a binding of its own), its first
// declaration its definition (a destructured name's the declaration or parameter holding it) when
// that is in the file judged: ESLint's scopes are a file's, a global (document, Math) or another
// file's variable none of them defines (following those fetched lib.dom.d.ts and lib.es5.d.ts
// whole, 66 times on a large app). A method's, an accessor's and a constructor's body count as a
// function, as ESLint's tree has them, and parentheses, which it has none of, are looked through.
// What an expression names is asked once (its type's symbol, once a type), and a declaration is
// fetched only when its handle is a class's, the one kind an abstract service is (a large app's
// 1,510 questions of types' symbols and 8.6 s otherwise, nearly every one a repeat or a declaration
// in Effect's own files).
import { MutableHashMap } from "effect"
import {
  findAncestor,
  isArrayBindingPattern,
  isArrowFunction,
  isBindingElement,
  isCallExpression,
  isClassDeclaration,
  isClassExpression,
  isConstructorDeclaration,
  isElementAccessExpression,
  isExpressionWithTypeArguments,
  isFunctionDeclaration,
  isFunctionExpression,
  isGetAccessorDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isNonNullExpression,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isParameterDeclaration,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSetAccessorDeclaration,
  isSpreadElement,
  isVariableDeclaration,
  isYieldExpression,
  SyntaxKind,
  type BindingName,
  type CallExpression,
  type Expression,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import type { Symbol as TsSymbol, Type } from "@typescript/native/async"
import { findingAt, type Finding } from "./finding.ts"
import { calleeName, memo, nodeKey, same, type DrawnTree } from "./tree.ts"

/** Effect's and Option's modules: what their combinators hand a callback runs as the make does. */
const RUNS_WITH_THE_MAKE = /[/\\]effect[/\\](?:dist|src)[/\\](?:Effect|Option)\.(?:d\.)?ts$/u

/** Effect's own package: its `Context.Service` tags are no abstract services of ours. */
const EFFECT_PACKAGE = /[/\\]node_modules[/\\]effect[/\\]/u

/** Effect's reactivity Atom module: a call answering one of its atoms answers a forwarding atom. */
const ATOM_MODULE =
  /[/\\]effect[/\\](?:dist|src)[/\\](?:unstable[/\\])?reactivity[/\\]Atom\.(?:d\.)?ts$/u

/** Effect's combinators running their callback later, not as the make is built. */
const LATER: ReadonlySet<string> = new Set(["addFinalizer", "acquireRelease", "onExit", "ensuring"])

/** Whether a node is a function, as ESLint's tree has one (a method's body among them). */
const isFunction = (node: Node): boolean =>
  isArrowFunction(node) ||
  isFunctionExpression(node) ||
  isFunctionDeclaration(node) ||
  isMethodDeclaration(node) ||
  isConstructorDeclaration(node) ||
  isGetAccessorDeclaration(node) ||
  isSetAccessorDeclaration(node)

/** `node` without the parentheses around it. */
const unwrapped = (node: Node): Node =>
  isParenthesizedExpression(node) ? unwrapped(node.expression) : node

/** Whether a binding binds `name`, at any depth of its destructuring. */
const binds = (pattern: BindingName, name: string): boolean => {
  if (isIdentifier(pattern)) return pattern.text === name
  if (isObjectBindingPattern(pattern))
    return pattern.elements.some(
      (element) => element.name !== undefined && binds(element.name, name),
    )
  return (
    isArrayBindingPattern(pattern) &&
    pattern.elements.some(
      (element) =>
        isBindingElement(element) && element.name !== undefined && binds(element.name, name),
    )
  )
}

/** A function's call it is handed to: the call, directly or as an object literal's property. */
const handedTo = (fn: Node): CallExpression | undefined => {
  const { parent } = fn
  if (isCallExpression(parent) && parent.arguments.some((argument) => same(argument, fn)))
    return parent
  // A property's value (`{ f: () => ... }`) or a method of the object (`{ f() {} }`).
  const object =
    isPropertyAssignment(parent) && same(parent.initializer, fn)
      ? parent.parent
      : isMethodDeclaration(fn)
        ? parent
        : undefined
  return object !== undefined &&
    isObjectLiteralExpression(object) &&
    isCallExpression(object.parent)
    ? object.parent
    : undefined
}

/** no-build-time-calls' judge: the findings of the calls a file makes. */
export const noBuildTimeCalls = (
  tree: DrawnTree,
  factories: ReadonlySet<string>,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { fileNameOf, symbolOf, localSymbolOf, nodeOf, typeAt } = tree
  const typeSymbols = MutableHashMap.empty<number, Promise<TsSymbol | undefined>>()
  const services = MutableHashMap.empty<number, Promise<boolean>>()
  const namedServices = MutableHashMap.empty<string, Promise<string | undefined>>()

  /** The file a symbol's declaration is in, read off its handle. */
  const fileOf = (symbol: TsSymbol | undefined): string | undefined => {
    const handle = symbol?.valueDeclaration ?? symbol?.declarations[0]
    return handle === undefined ? undefined : fileNameOf(handle.path)
  }

  /** The name a factory's call calls, unless it is Effect's own (`Context.Service`). */
  const factoryName = async (expression: Expression): Promise<string | undefined> => {
    const named = isPropertyAccessExpression(expression) ? expression.name : expression
    if (!isIdentifier(named)) return undefined
    const file = fileOf(await symbolOf(named))
    return file !== undefined && EFFECT_PACKAGE.test(file) ? undefined : named.text
  }

  /** Whether a class declaration extends a factory's abstract form, `Service<X, Shape>()(key)`. */
  const isAbstractService = async (declaration: Node | undefined): Promise<boolean> => {
    if (
      declaration === undefined ||
      !(isClassDeclaration(declaration) || isClassExpression(declaration))
    )
      return false
    const [element] =
      declaration.heritageClauses?.find((clause) => clause.token === SyntaxKind.ExtendsKeyword)
        ?.types ?? []
    const extended =
      element !== undefined && isExpressionWithTypeArguments(element)
        ? element.expression
        : undefined
    if (extended === undefined || !isCallExpression(extended)) return false
    const made = extended.expression
    return (
      extended.arguments.length === 1 &&
      isCallExpression(made) &&
      made.arguments.length === 0 &&
      factories.has((await factoryName(made.expression)) ?? "")
    )
  }

  /** A type's symbol, asked once a type. */
  const symbolOfType = async (type: Type): Promise<TsSymbol | undefined> =>
    memo(typeSymbols, type.id, async () => type.getSymbol())

  /** Whether a symbol is an abstract service's class: its declaration a class's, extending one. */
  const isAbstractClass = async (symbol: TsSymbol): Promise<boolean> =>
    memo(services, symbol.id, async () => {
      const handle = symbol.valueDeclaration ?? symbol.declarations[0]
      return handle === undefined ||
        (handle.kind !== SyntaxKind.ClassDeclaration && handle.kind !== SyntaxKind.ClassExpression)
        ? false
        : isAbstractService(await nodeOf(handle))
    })

  /** The abstract service an expression names (its class, by its type's symbol), else none. */
  const abstractNamed = async (node: Node): Promise<string | undefined> => {
    const bare = unwrapped(node)
    if (
      !isIdentifier(bare) &&
      !isPropertyAccessExpression(bare) &&
      !isElementAccessExpression(bare)
    )
      return undefined
    return memo(namedServices, nodeKey(bare), async () => {
      const symbol = await symbolOfType(await typeAt(bare))
      return symbol !== undefined && (await isAbstractClass(symbol)) ? symbol.name : undefined
    })
  }

  /** A variable's first declaration, when it is in `file`: as a scope of the file defines it. */
  const declaredIn = async (variable: TsSymbol, file: SourceFile): Promise<Node | undefined> => {
    const [handle] = variable.declarations
    return handle?.path === file.path ? nodeOf(handle) : undefined
  }

  /**
   * The declaration a variable is defined by in `file`: its first, a destructured name's holder.
   */
  const definitionOf = async (variable: TsSymbol, file: SourceFile): Promise<Node | undefined> => {
    const declaration = await declaredIn(variable, file)
    return declaration === undefined || !isBindingElement(declaration)
      ? declaration
      : findAncestor(
          declaration,
          (above) => isVariableDeclaration(above) || isParameterDeclaration(above),
        )
  }

  /** What a variable holds of an abstract service, by its definition, else none. */
  const holds = async (
    variable: TsSymbol,
    file: SourceFile,
    seen: ReadonlySet<number>,
  ): Promise<string | undefined> => {
    if (seen.has(variable.id)) return undefined
    const definition = await definitionOf(variable, file)
    if (definition === undefined) return undefined
    const further = new Set([...seen, variable.id])
    if (isVariableDeclaration(definition))
      return definition.initializer === undefined
        ? undefined
        : of(definition.initializer, file, further)
    // A parameter's definition is its function's, as ESLint's scope has it.
    const fn = isParameterDeclaration(definition) ? definition.parent : definition
    return isFunction(fn) ? handed(fn, variable.name, file, further) : undefined
  }

  /** What a callback's first parameter, binding `name`, holds of an abstract service. */
  const handed = async (
    fn: Node,
    name: string,
    file: SourceFile,
    seen: ReadonlySet<number>,
  ): Promise<string | undefined> => {
    const parameters =
      isArrowFunction(fn) ||
      isFunctionExpression(fn) ||
      isFunctionDeclaration(fn) ||
      isMethodDeclaration(fn) ||
      isConstructorDeclaration(fn) ||
      isGetAccessorDeclaration(fn) ||
      isSetAccessorDeclaration(fn)
        ? fn.parameters
        : []
    const [first] = parameters
    const [source] = handedTo(fn)?.arguments ?? []
    return source === undefined ||
      first === undefined ||
      isSpreadElement(source) ||
      !binds(first.name, name)
      ? undefined
      : ((await abstractNamed(source)) ?? of(source, file, seen))
  }

  /** The abstract service a value read is (or holds, or is a member of), else none. */
  const of = async (
    node: Node,
    file: SourceFile,
    seen: ReadonlySet<number> = new Set(),
  ): Promise<string | undefined> => {
    if (isIdentifier(node)) {
      const variable = await localSymbolOf(node)
      return variable === undefined ? undefined : holds(variable, file, seen)
    }
    if (
      isPropertyAccessExpression(node) ||
      isElementAccessExpression(node) ||
      isNonNullExpression(node) ||
      isParenthesizedExpression(node)
    )
      return of(node.expression, file, seen)
    return isYieldExpression(node) &&
      node.asteriskToken !== undefined &&
      node.expression !== undefined
      ? abstractNamed(node.expression)
      : undefined
  }

  /** The function a variable is bound in: a parameter's, or the one its declaration is in. */
  const boundIn = async (variable: TsSymbol, file: SourceFile): Promise<Node | undefined> => {
    const declaration = await declaredIn(variable, file)
    if (declaration === undefined) return undefined
    return isFunction(declaration) ? declaration : findAncestor(declaration.parent, isFunction)
  }

  /** The variable at the root of a callee: `x` of `x.a.b`. */
  const rootOf = async (node: Node): Promise<TsSymbol | undefined> => {
    if (isIdentifier(node)) return localSymbolOf(node)
    return isPropertyAccessExpression(node) ||
      isElementAccessExpression(node) ||
      isParenthesizedExpression(node)
      ? rootOf(node.expression)
      : undefined
  }

  /** Whether a function runs as the make does: handed to Effect's or Option's combinators. */
  const runsWithTheMake = async (fn: Node): Promise<boolean> => {
    const call = handedTo(fn)
    if (call === undefined) return false
    const called = calleeName(call)
    if (called === undefined || LATER.has(called)) return false
    const callee = call.expression
    const named = isPropertyAccessExpression(callee)
      ? callee.name
      : isElementAccessExpression(callee)
        ? callee.argumentExpression
        : callee
    const file = fileOf(await symbolOf(named))
    return file !== undefined && RUNS_WITH_THE_MAKE.test(file)
  }

  /**
   * Whether a call answers an atom (its type declared in Effect's Atom module, a union's every
   * member).
   */
  const answersAtom = async (call: CallExpression): Promise<boolean> => {
    const type = await typeAt(call)
    const members = type.isUnionType() ? await type.getTypes() : [type]
    const files = await Promise.all(
      members.map(async (member) =>
        fileOf((await member.getAliasSymbol()) ?? (await member.getSymbol())),
      ),
    )
    return files.every((file) => file !== undefined && ATOM_MODULE.test(file))
  }

  /** Whether nothing but what runs with the make lies between `node` and `until`. */
  const asBuilt = async (node: Node, until: Node): Promise<boolean> => {
    const up = async (at: Node | undefined): Promise<boolean> => {
      if (at === undefined) return false
      if (same(at, until)) return true
      if (isFunction(at) && !(await runsWithTheMake(at))) return false
      return at.kind !== SyntaxKind.SourceFile && up(at.parent)
    }
    return up(node.parent)
  }

  /** The finding of one call, if it calls an abstract service's function as its reader is built. */
  const judgeCall = async (
    file: SourceFile,
    call: CallExpression,
  ): Promise<ReadonlyArray<Finding>> => {
    const callee = unwrapped(call.expression)
    if (
      !isPropertyAccessExpression(callee) &&
      !isElementAccessExpression(callee) &&
      !isIdentifier(callee)
    )
      return []
    const service = await of(callee, file)
    if (service === undefined || (await answersAtom(call))) return []
    const root = await rootOf(callee)
    const bound = root === undefined ? undefined : await boundIn(root, file)
    if (bound === undefined || !(await asBuilt(call, bound))) return []
    return [
      findingAt(
        "no-build-time-calls",
        file,
        call,
        `${callee.getText(file)} calls a function of ${service}, an abstract service, as its reader is built: a class swapped in behind ${service} later is not seen by what this call made. Call it inside an atom (runtime.make, runtime.atom) or runtime.fn/fnSync, or hand the function on.`,
      ),
    ]
  }

  return async (file) => {
    const found = await Promise.all(
      tree
        .nodesIn(file)
        .filter(isCallExpression)
        .map(async (call) => judgeCall(file, call)),
    )
    return found.flat()
  }
}
