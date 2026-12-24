// reads-in-requirements on TypeScript 7: the eslint module's readsInRequirements.ts asked of
// TypeScript 7, the same judgement and messages. See it for what it judges and why: inside a
// service's make, a read that leaves a service out of the make's requirements is refused
// (Effect.serviceOption, Effect.context() naming none, Effect.contextWith, a Context `get*` of a
// service the context's type does not name). Which module a called function is declared in is read
// off its declaration's handle, no file fetched.
import {
  isCallExpression,
  isClassDeclaration,
  isClassExpression,
  isElementAccessExpression,
  isExpressionWithTypeArguments,
  isHeritageClause,
  isIdentifier,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isSpreadElement,
  type CallExpression,
  type Expression,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { TypeFlags, type Symbol as TsSymbol, type Type } from "@typescript/native/async"
import { findingAt, type Finding } from "./finding.ts"
import { below, calleeName, same, type DrawnTree } from "./tree.ts"

/** Effect's Effect module, where serviceOption and context are declared. */
const EFFECT_MODULE = /[/\\]effect[/\\](?:dist|src)[/\\]Effect\.(?:d\.)?ts$/u

/** Effect's Context module, whose `get*` functions read a service off a context. */
const CONTEXT_MODULE = /[/\\]effect[/\\](?:dist|src)[/\\]Context\.(?:d\.)?ts$/u

/** Effect's own package: its references (Scope, Layer.CurrentMemoMap) are no app's services. */
const EFFECT_PACKAGE = /[/\\]node_modules[/\\]effect[/\\]/u

/** The node naming what a call calls: an identifier, or a property access's name. */
const calleeNode = (call: CallExpression): Node | undefined => {
  if (isIdentifier(call.expression)) return call.expression
  return isPropertyAccessExpression(call.expression) ? call.expression.name : undefined
}

/** `node`, or the parentheses around it, outermost (ESLint's tree has none). */
const outermost = (node: Node): Node =>
  isParenthesizedExpression(node.parent) ? outermost(node.parent) : node

/** reads-in-requirements' judge: the findings of the makes a file's services have. */
export const readsInRequirements = (
  tree: DrawnTree,
  factories: ReadonlySet<string>,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { checker, fileNameOf, symbolOf, typeAt, typeOfSymbol } = tree

  /** The file a node's declaration is in, read off its handle, through an import's alias. */
  const declaredIn = async (node: Node): Promise<string | undefined> => {
    const symbol: TsSymbol | undefined = await symbolOf(node)
    const handle = symbol?.valueDeclaration ?? symbol?.declarations[0]
    return handle === undefined ? undefined : fileNameOf(handle.path)
  }

  /** Whether a key is Effect's own reference (Scope, Layer.CurrentMemoMap): no app's service. */
  const effectsOwn = async (key: Expression): Promise<boolean> => {
    const named = isPropertyAccessExpression(key)
      ? key.name
      : isElementAccessExpression(key)
        ? key.argumentExpression
        : key
    const file = await declaredIn(named)
    return file !== undefined && EFFECT_PACKAGE.test(file)
  }

  /** Whether a call calls a function of an Effect module (`module`) named as `name` says. */
  const callsIn = async (
    call: CallExpression,
    module: RegExp,
    name: (called: string) => boolean,
  ): Promise<boolean> => {
    const called = calleeName(call)
    if (called === undefined || !name(called)) return false
    const named = calleeNode(call)
    const file = named === undefined ? undefined : await declaredIn(named)
    return file !== undefined && module.test(file)
  }

  /**
   * The services a context's type names, each its identifier's type; undefined when it tells none.
   */
  const servicesOf = async (type: Type | undefined): Promise<ReadonlyArray<Type> | undefined> => {
    const [named] = type?.isTypeReference() === true ? await checker.getTypeArguments(type) : []
    if (named === undefined || (named.flags & (TypeFlags.Any | TypeFlags.Unknown)) !== 0)
      return undefined
    if ((named.flags & TypeFlags.Never) !== 0) return []
    return named.isUnionType() ? named.getTypes() : [named]
  }

  /** The service a key reads (its `Identifier`, a Context.Key's), as a type. */
  const identifierOf = async (key: Expression): Promise<Type | undefined> => {
    const property = await checker.getPropertyOfType(await typeAt(key), "Identifier")
    return property === undefined ? undefined : typeOfSymbol(property)
  }

  /** The context a read off one reads, and the key it reads by. */
  const readOff = async (
    call: CallExpression,
  ): Promise<{ readonly context: Type | undefined; readonly key: Expression } | undefined> => {
    const [first, second] = call.arguments
    if (first === undefined || isSpreadElement(first)) return undefined
    const signature = await checker.getResolvedSignature(call)
    const [self] = await signature.getParameters()
    if (self?.name === "self")
      return second === undefined || isSpreadElement(second)
        ? undefined
        : { context: await typeAt(first), key: second }
    const around = outermost(call)
    const { parent } = around
    if (isCallExpression(parent) && same(parent.expression, around)) {
      const [applied] = parent.arguments
      return { context: applied === undefined ? undefined : await typeAt(applied), key: first }
    }
    const step = await checker.getContextualType(call)
    const [stepSignature] = step === undefined ? [] : await step.getCallSignatures()
    const [handed] = stepSignature === undefined ? [] : await stepSignature.getParameters()
    return { context: handed === undefined ? undefined : await typeOfSymbol(handed), key: first }
  }

  /** A read off a context of a service its type does not name: its key, else none. */
  const unnamedRead = async (call: CallExpression): Promise<Expression | undefined> => {
    const read = await readOff(call)
    if (read === undefined || (await effectsOwn(read.key))) return undefined
    const [named, identifier] = await Promise.all([
      servicesOf(read.context),
      identifierOf(read.key),
    ])
    return named === undefined ||
      identifier === undefined ||
      named.some((one) => one.id === identifier.id)
      ? undefined
      : read.key
  }

  /** The class a factory's call makes, by name, and its make (its last argument). */
  const madeBy = (
    call: CallExpression,
  ): { readonly name: string; readonly make: Node } | undefined => {
    const { expression } = call
    if (!isCallExpression(expression) || !factories.has(calleeName(expression) ?? ""))
      return undefined
    const make = call.arguments.length >= 2 ? call.arguments.at(-1) : undefined
    const heritage = call.parent
    const clause = heritage.parent
    const owner = clause.parent
    return make === undefined ||
      !isExpressionWithTypeArguments(heritage) ||
      !isHeritageClause(clause) ||
      !(isClassDeclaration(owner) || isClassExpression(owner))
      ? undefined
      : { name: owner.name?.text ?? "A service", make }
  }

  /** A call inside `reader`'s make: refused when it reads outside the make's requirements. */
  const judged = async (
    file: SourceFile,
    reader: string,
    call: CallExpression,
  ): Promise<ReadonlyArray<Finding>> => {
    const at = (message: string): ReadonlyArray<Finding> => [
      findingAt("reads-in-requirements", file, call, message),
    ]
    const [optional, context, contextWith] = await Promise.all([
      callsIn(call, EFFECT_MODULE, (called) => called === "serviceOption"),
      callsIn(call, EFFECT_MODULE, (called) => called === "context"),
      callsIn(call, EFFECT_MODULE, (called) => called === "contextWith"),
    ])
    if (optional) {
      const [key] = call.arguments
      if (key === undefined || isSpreadElement(key) || (await effectsOwn(key))) return []
      const service = key.getText(file)
      return at(
        `${reader} reads ${service} through Effect.serviceOption, which leaves it out of ${reader}'s requirements: no type, no step check and no standalone check sees that ${reader} needs it. Read it with \`yield* ${service}\`.`,
      )
    }
    if (context && call.typeArguments === undefined)
      return at(
        `${reader} reads its context through Effect.context() naming no service, which leaves what it reads off it out of ${reader}'s requirements. Name them (\`Effect.context<A | B>()\`) or read each with \`yield*\`.`,
      )
    if (contextWith)
      return at(
        `${reader} reads its context through Effect.contextWith, which leaves what it reads off it out of ${reader}'s requirements. Read each service with \`yield*\`, or name them (\`Effect.context<A | B>()\`).`,
      )
    // The Context module's `get*` (get, getOption, getOrElse, getOrUndefined, getUnsafe), by name.
    if (!(await callsIn(call, CONTEXT_MODULE, (called) => called.startsWith("get")))) return []
    const key = await unnamedRead(call)
    if (key === undefined) return []
    const service = key.getText(file)
    return at(
      `${reader} reads ${service} off a context whose type does not name it (Context.${calleeName(call) ?? "get"}), which leaves it out of ${reader}'s requirements. Name it (\`Effect.context<A | ${service}>()\`) or read it with \`yield* ${service}\`.`,
    )
  }

  return async (file) => {
    if ([...factories].every((name) => !file.text.includes(name))) return []
    const makes = tree
      .nodesIn(file)
      .filter(isCallExpression)
      .map(madeBy)
      .filter((made) => made !== undefined)
    const found = await Promise.all(
      makes.flatMap(({ name, make }) =>
        below(make, file)
          .filter(isCallExpression)
          .map(async (call) => judged(file, name, call)),
      ),
    )
    return found.flat()
  }
}
