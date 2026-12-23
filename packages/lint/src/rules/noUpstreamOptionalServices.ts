// no-upstream-optional-services on TypeScript 7: the eslint module's noUpstreamOptionalServices.ts
// judged over tree.ts' drawn tree, the same judgement and the same message (its test's fixture
// reported the same finding, line and message). See it for what it judges and why; a class a
// service carries is never reported, its composition's type counting it provided. What it asks
// TypeScript of a make, a composition's type or the program's function forms is asked together, a
// round of questions at a time.
import {
  findAncestor,
  isArrayLiteralExpression,
  isArrowFunction,
  isBlock,
  isCallExpression,
  isConditionalExpression,
  isFunctionExpression,
  isFunctionLike,
  isParenthesizedExpression,
  isReturnStatement,
  type ArrowFunction,
  type Expression,
  type FunctionExpression,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { SymbolFlags, TypeFlags, type Type } from "@typescript/native/async"
import { MutableHashMap } from "effect"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import { makesIn, readsIn } from "./makes.ts"
import type { Candidate, ComponentReadNames } from "./noUpstreamBoundServices.ts"
import {
  calleeName,
  lazy,
  memo,
  nodeAt,
  same,
  type Composition,
  type DrawnTree,
  type Path,
} from "./tree.ts"

/**
 * The classes some function form leaves out: their symbols' ids, and the names they are read by.
 */
interface LeftOut {
  readonly ids: ReadonlySet<number>
  readonly names: ReadonlySet<string>
}

/** The names no-upstream-optional-services reads: the reads' rules', and the optional reads. */
export interface OptionalReadNames extends ComponentReadNames {
  /** The optional reads, whose argument is no read outright. */
  readonly optionalReads: ReadonlySet<string>
}

/** The name of a unique symbol's property, as TypeScript keeps it: `__@NAME@id`. */
const symbolKeyed = (name: string): RegExp => new RegExp(String.raw`^__@${name}@\d+$`, "u")

const PROVIDES = symbolKeyed("PROVIDES")
const OPTIONALLY_PROVIDED = symbolKeyed("OPTIONALLY_PROVIDED")

/** The expressions a function form returns: an arrow's body, else its return statements'. */
const returnsOf = (
  form: ArrowFunction | FunctionExpression,
  file: SourceFile,
): ReadonlyArray<Expression> => {
  if (!isBlock(form.body)) return [form.body]
  const own = (node: Node): ReadonlyArray<Expression> => {
    if (isFunctionLike(node)) return []
    if (isReturnStatement(node)) return node.expression === undefined ? [] : [node.expression]
    return node.getChildren(file).flatMap(own)
  }
  return own(form.body)
}

/** A returned expression's branches: each side of a conditional, at any depth. */
const branchesOf = (expression: Expression): ReadonlyArray<Expression> => {
  if (isParenthesizedExpression(expression)) return branchesOf(expression.expression)
  return isConditionalExpression(expression)
    ? [...branchesOf(expression.whenTrue), ...branchesOf(expression.whenFalse)]
    : [expression]
}

/** What a branch lists: its array's elements, or itself; a configure call by what it configures. */
const listedIn = (branch: Expression): ReadonlyArray<Expression> => {
  const elements = isArrayLiteralExpression(branch) ? [...branch.elements] : [branch]
  return elements.map((element) =>
    isCallExpression(element) && element.arguments[0] !== undefined
      ? element.arguments[0]
      : element,
  )
}

/** Where a class is left out: the composition, as a message names it. */
interface LeftOutSite {
  readonly name: string
  readonly file: string
  readonly line: number
}

/** A composition as a message names it, with its place. */
const siteOf = (composition: Composition): LeftOutSite => {
  const file = composition.call.getSourceFile()
  return {
    name: composition.symbol.name,
    file: file.fileName,
    line: file.getLineAndCharacterOfPosition(composition.call.getStart(file)).line + 1,
  }
}

/** One of the classes a composition's type says it provides: always, or for some props alone. */
interface Provided {
  readonly optionally: boolean
  readonly id: number | undefined
}

/** no-upstream-optional-services' judge over `tree`: the findings of the makes a file declares. */
export const noUpstreamOptionalServices = (
  tree: DrawnTree,
  { providers, component, optionalReads }: OptionalReadNames,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { checker, files, symbolOf, symbolsOf, namesFor, typeOfSymbol, pathsFrom, providing } = tree

  /** The ids of the symbols `nodes` name, none for a node naming none. */
  const idsOf = async (nodes: ReadonlyArray<Node>): Promise<ReadonlyArray<number>> => {
    const symbols = await symbolsOf(nodes)
    return symbols.map((symbol) => symbol?.id).filter((id) => id !== undefined)
  }

  /**
   * The classes some providers' function form leaves out of a list it returns (a ternary's or an
   * if's branches differing), read from the source, once: only a read of one is walked.
   */
  const leftOutSomewhere = lazy(async (): Promise<LeftOut> => {
    const forms = files
      .filter((file) => [...providers].some((name) => file.text.includes(name)))
      .flatMap((file) =>
        [...providers].flatMap((name) =>
          // Each call of a providers step found by its name in the text, as the ESLint rule finds
          // it.
          [...file.text.matchAll(new RegExp(String.raw`\b${name}\s*\(`, "gu"))]
            .map(
              (found) =>
                findAncestor(nodeAt(file, found.index + found[0].length - 1), isCallExpression)
                  ?.arguments[0],
            )
            .filter(
              (form): form is ArrowFunction | FunctionExpression =>
                form !== undefined && (isArrowFunction(form) || isFunctionExpression(form)),
            )
            .map((form) => ({ form, file })),
        ),
      )
    const leftOut = await Promise.all(
      forms.map(async ({ form, file }) => {
        const branches = returnsOf(form, file).flatMap(branchesOf)
        if (branches.length < 2) return []
        const listed = branches.map(listedIn)
        const lists = await Promise.all(listed.map(idsOf))
        const all = new Set(lists.flat())
        const out = new Set([...all].filter((id) => lists.some((list) => !list.includes(id))))
        // Each left out with what it is written as, for the names a read of one may be written by.
        const flat = listed.flat()
        const symbols = await symbolsOf(flat)
        return flat
          .map((node, index) => ({ id: symbols[index]?.id, name: node.getText() }))
          .filter((one) => one.id !== undefined && out.has(one.id))
      }),
    )
    const found = leftOut.flat()
    return {
      ids: new Set(found.map((one) => one.id).filter((id) => id !== undefined)),
      // Only an identifier written as one of them is asked about (every identifier of every make
      // would be, 1,105 aliases on a large app).
      names: namesFor(new Set(found.map((one) => one.name))),
    }
  })

  /** The class a type stands for: its own symbol, or an intersection's class member's. */
  const classOf = async (type: Type): Promise<number | undefined> => {
    const parts = type.isIntersectionType() ? await type.getTypes() : [type]
    const symbols = await Promise.all(parts.map(async (part) => part.getSymbol()))
    return symbols.find(
      (symbol) => symbol !== undefined && (symbol.flags & SymbolFlags.Class) !== 0,
    )?.id
  }

  const providedOf = MutableHashMap.empty<number, Promise<ReadonlyArray<Provided>>>()
  /**
   * The classes a composition's type says it provides (Provides), each always or for some props.
   */
  const providedBy = async (composition: Composition): Promise<ReadonlyArray<Provided>> =>
    memo(providedOf, composition.symbol.id, async () => {
      const type = await typeOfSymbol(composition.symbol)
      const properties = await checker.getPropertiesOfType(type)
      const provides = properties.find((property) => PROVIDES.test(property.escapedName))
      if (provides === undefined) return []
      // Its non-nullable type's members, read off its declared type's without asking for that.
      const declared = await typeOfSymbol(provides)
      const members = (declared.isUnionType() ? await declared.getTypes() : [declared]).filter(
        (member) => (member.flags & (TypeFlags.Undefined | TypeFlags.Null)) === 0,
      )
      return Promise.all(
        members.map(async (member): Promise<Provided> => {
          const own = await checker.getPropertiesOfType(member)
          const optionally = own.find((property) => OPTIONALLY_PROVIDED.test(property.escapedName))
          return optionally === undefined
            ? { optionally: false, id: await classOf(member) }
            : { optionally: true, id: await classOf(await typeOfSymbol(optionally)) }
        }),
      )
    })

  /**
   * How `composition` provides `target`, read off its type: in every list, in some alone, or not at
   * all.
   */
  const provisionOf = async (
    composition: Composition,
    target: number,
  ): Promise<"always" | "sometimes" | "none"> => {
    const all = await providedBy(composition)
    const provided = all.filter((one) => one.id === target)
    if (provided.some((one) => !one.optionally)) return "always"
    return provided.length > 0 ? "sometimes" : "none"
  }

  /**
   * The compositions on `paths` leaving `target` out, each path read nearest first up to one
   * providing it always.
   */
  const leftOutOn = async (
    paths: ReadonlyArray<Path>,
    target: number,
  ): Promise<ReadonlyArray<LeftOutSite>> => {
    const found = await Promise.all(
      paths.map(async (path) => {
        const provisions = await Promise.all(
          path.map(async (composition) => provisionOf(composition, target)),
        )
        const nearest = provisions.findIndex((provision) => provision !== "none")
        const composition = path[nearest]
        return composition !== undefined && provisions[nearest] === "sometimes"
          ? [siteOf(composition)]
          : []
      }),
    )
    return found.flat()
  }

  /** The sites, each once, as a message names them. */
  const sited = (sites: ReadonlyArray<LeftOutSite>): string =>
    [
      ...new Set(
        sites.map((site) => `${site.name} (${relativeTo(cwd, site.file)}:${String(site.line)})`),
      ),
    ].join(", ")

  /** Whether `node` is (inside) the argument of an optional read, below `until`. */
  const readOptionally = (node: Node, until: Node): boolean =>
    findAncestor(node, (child) => {
      if (same(child, until)) return "quit"
      const { parent } = child
      const name = isCallExpression(parent) ? calleeName(parent) : undefined
      return (
        name !== undefined &&
        optionalReads.has(name) &&
        isCallExpression(parent) &&
        parent.arguments.some((argument) => same(argument, child))
      )
    }) !== undefined

  return async (file) => {
    // A file not naming the services' factory has no read to check.
    if (!file.text.includes(component)) return []
    const makes = makesIn(tree.nodesIn(file), component)
    if (makes.length === 0) return []
    const leftOut = await leftOutSomewhere()
    const found = await Promise.all(
      makes.map(async ({ owner, make }): Promise<ReadonlyArray<Finding>> => {
        const reads = readsIn(make, file).filter(
          (reference) => leftOut.names.has(reference.text) && !readOptionally(reference, make),
        )
        if (reads.length === 0) return []
        const [reader, symbols] = await Promise.all([symbolOf(owner), symbolsOf(reads)])
        const candidates = reads
          .map((reference, index) => ({ reference, target: symbols[index]?.id }))
          .filter(
            (one): one is Candidate => one.target !== undefined && leftOut.ids.has(one.target),
          )
        if (reader === undefined || candidates.length === 0) return []
        const compositions = await providing(reader, providers)
        const upward = await Promise.all(
          compositions.map(async (composition) => pathsFrom(composition, new Set())),
        )
        const paths = upward.flat()
        const judged = await Promise.all(
          candidates.map(async ({ reference, target }) => {
            const sites = await leftOutOn(paths, target)
            return sites.length === 0
              ? []
              : [
                  findingAt(
                    "no-upstream-optional-services",
                    file,
                    reference,
                    `${owner.text} reads ${reference.text} outright, which ${sited(sites)}, providing ${owner.text} or above it, leaves out of its withComponentProviders list for some props: read it with optionalService(${reference.text}), which answers an atom of an Option that follows it as it comes and goes.`,
                  ),
                ]
          }),
        )
        return judged.flat()
      }),
    )
    return found.flat()
  }
}
