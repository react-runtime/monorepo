// The component services' makes a file declares, as the eslint module's no-upstream-bound-services
// and no-upstream-optional-services find them (`class X extends Service<X>()(key, make) {}`, or
// `(key, providers, make)`: the call's last argument), and which of their identifiers are read at
// run time.
import {
  findAncestor,
  isArrayLiteralExpression,
  isCallExpression,
  isClassDeclaration,
  isExpressionWithTypeArguments,
  isHeritageClause,
  isIdentifier,
  isNonNullExpression,
  isSatisfiesExpression,
  isTypeNode,
  isTypeParameterDeclaration,
  SyntaxKind,
  type CallExpression,
  type Identifier,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { below, calleeName, same } from "./tree.ts"

/** A component service's make: its class's name, the make, and what its providers list carries. */
export interface Make {
  readonly owner: Identifier
  readonly make: Node
  readonly carried: ReadonlyArray<Node>
}

/**
 * What a service's providers list carries (its second argument of three, `(key, providers, make)`):
 * each entry, a configure entry by what it configures. What it carries is made for the app, so its
 * make's read of one is never a read from above.
 */
const carriedBy = (call: CallExpression): ReadonlyArray<Node> => {
  const list = call.arguments.length >= 3 ? call.arguments[1] : undefined
  if (list === undefined) return []
  const entries = isArrayLiteralExpression(list) ? [...list.elements] : [list]
  return entries.map((entry) =>
    isCallExpression(entry) && entry.arguments[0] !== undefined ? entry.arguments[0] : entry,
  )
}

/** The makes of the services a file declares with the factory `component`, among its `nodes`. */
export const makesIn = (nodes: ReadonlyArray<Node>, component: string): ReadonlyArray<Make> =>
  nodes
    .filter(isCallExpression)
    .map((call): Make | undefined => {
      const { expression } = call
      if (!isCallExpression(expression) || calleeName(expression) !== component) return undefined
      // The make is the last argument: `(key, make)`, or `(key, providers, make)` carrying what it
      // yields, as the ESLint rules take it.
      const make = call.arguments.length >= 2 ? call.arguments.at(-1) : undefined
      // The class extending the call: the call in its heritage clause's expression.
      const heritage = call.parent
      const clause = heritage.parent
      const owner = clause.parent
      return make === undefined ||
        !isExpressionWithTypeArguments(heritage) ||
        !isHeritageClause(clause) ||
        !isClassDeclaration(owner) ||
        owner.name === undefined
        ? undefined
        : { owner: owner.name, make, carried: carriedBy(call) }
    })
    .filter((one) => one !== undefined)

/**
 * Whether `node` is part of a type, not a value, below `until`: what ESTree names TS* (a type, a
 * non-null or satisfies expression, a type assertion, type parameters), an `as` expression's value
 * read.
 */
export const inType = (node: Node, until: Node): boolean =>
  findAncestor(node, (above) =>
    same(above, until)
      ? "quit"
      : isTypeNode(above) ||
        isNonNullExpression(above) ||
        isSatisfiesExpression(above) ||
        above.kind === SyntaxKind.TypeAssertionExpression ||
        isTypeParameterDeclaration(above),
  ) !== undefined

/** The identifiers of `make` read at run time: none inside a type. */
export const readsIn = (make: Node, file: SourceFile): ReadonlyArray<Identifier> =>
  below(make, file)
    .filter(isIdentifier)
    .filter((identifier) => !inType(identifier, make))
