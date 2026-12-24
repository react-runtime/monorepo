// atom-chain-depth on TypeScript 7: the eslint module's atomChainDepth.ts judged over atoms.ts'
// reading of the program, the same judgement and the same message. See it for what it judges and
// why: every atom past `maxDepth` along a chain inside its service is refused at its definition,
// with its place.
import {
  isCallExpression,
  isPropertyAssignment,
  isVariableDeclaration,
  isYieldExpression,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { labelOf, serviceOf, type Atoms, type Definition } from "./atoms.ts"
import { findingAt, type Finding } from "./finding.ts"
import { nodeKey } from "./tree.ts"

/**
 * The longest chain of reads below `definition` staying in its service: its atoms' labels,
 * `definition` first.
 */
const chainInside = async (
  atoms: Atoms,
  definition: Definition,
  above: ReadonlySet<string> = new Set(),
): Promise<ReadonlyArray<string>> => {
  const label = labelOf(definition)
  const key = nodeKey(definition.node)
  if (above.has(key)) return [label]
  const service = serviceOf(definition.file)
  const seen = new Set([...above, key])
  const reads = await atoms.readsOf(definition)
  const chains = await Promise.all(
    reads
      .filter((read) => serviceOf(read.file) === service && !seen.has(nodeKey(read.node)))
      .map(async (read) => [label, ...(await chainInside(atoms, read, seen))]),
  )
  return chains.reduce<ReadonlyArray<string>>(
    (best, chain) => (chain.length > best.length ? chain : best),
    [label],
  )
}

/** atom-chain-depth's judge: the findings of the atoms a file defines; none without `maxDepth`. */
export const atomChainDepth = (
  atoms: Atoms,
  maxDepth: number | undefined,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  /** The chain of the atom a definition's name makes, refused when too deep. */
  const check = async (file: SourceFile, name: Node): Promise<ReadonlyArray<Finding>> => {
    const definition = await atoms.definitionOf(name)
    if (definition === undefined || maxDepth === undefined) return []
    // Counted from the chain's first atom: this one is its last, at the chain's length.
    const inside = await chainInside(atoms, definition)
    const chain = inside.toReversed()
    if (chain.length <= maxDepth) return []
    return [
      findingAt(
        "atom-chain-depth",
        file,
        name,
        `${labelOf(definition)} is atom ${String(chain.length)} of a chain inside ${labelOf(definition).split(".", 1)[0] ?? serviceOf(definition.file)} (${chain.join(" → ")}): a chain inside a service may hold ${String(maxDepth)}.`,
      ),
    ]
  }

  /**
   * The name a node defines an atom by, if it may: a variable's, or a returned object's property's.
   */
  const named = async (node: Node): Promise<Node | undefined> => {
    if (isVariableDeclaration(node)) {
      const { initializer } = node
      // An atom made here, or by a factory called here (whose atom the analysis follows), a
      // `yield*` of either.
      const value =
        initializer !== undefined &&
        isYieldExpression(initializer) &&
        initializer.asteriskToken !== undefined
          ? initializer.expression
          : initializer
      return (await atoms.atomCallOf(initializer)) !== undefined ||
        (value !== undefined && isCallExpression(value))
        ? node.name
        : undefined
    }
    return isPropertyAssignment(node) && (await atoms.atomCallOf(node.initializer)) !== undefined
      ? node.name
      : undefined
  }

  return async (file) => {
    if (maxDepth === undefined) return []
    const names = await Promise.all(
      atoms
        .nodesIn(file)
        .filter((node) => isVariableDeclaration(node) || isPropertyAssignment(node))
        .map(named),
    )
    const found = await Promise.all(
      names.filter((name) => name !== undefined).map(async (name) => check(file, name)),
    )
    return found.flat()
  }
}
