// provided-above on TypeScript 7: the eslint module's providedAbove.ts judged over tree.ts' drawn
// tree, the same judgement and the same message (its test's fixture reported the same three
// findings, lines and messages). See providedAbove.ts in the eslint module for what it judges and
// why.
import {
  findAncestor,
  isFunctionLike,
  isCallExpression,
  isIdentifier,
  isJsxAttribute,
  isJsxElement,
  isJsxExpression,
  isPropertyAccessExpression,
  isSourceFile,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { TypeFlags, type Symbol as TsSymbol, type Type } from "@typescript/native/async"
import { MutableHashMap } from "effect"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import {
  below,
  calls,
  holderOf,
  memo,
  type Composition,
  type DrawnTree,
  type Path,
} from "./tree.ts"

/** The names provided-above reads, as its ESLint options name them. */
export interface ProvidedAboveNames {
  readonly composers: ReadonlySet<string>
  readonly providers: ReadonlySet<string>
  readonly offTree: ReadonlySet<string>
  readonly closers: ReadonlySet<string>
  readonly roots: ReadonlySet<string>
  /**
   * The components drawing a root runtime (`<ServiceRoot runtime={…}>`): every service of the
   * runtime's type (its `R`) counts as provided above all they draw.
   */
  readonly serviceRoots: ReadonlySet<string>
}

/** The name of a unique symbol's property, as TypeScript keeps it: `__@NAME@id`. */
const symbolKeyed = (name: string): RegExp => new RegExp(String.raw`^__@${name}@\d+$`, "u")

const UPSTREAM = symbolKeyed("UPSTREAM")
const PROVIDES = symbolKeyed("PROVIDES")
const SHARED_PROVIDED = symbolKeyed("SHARED_PROVIDED")
const MODULE_PROVIDED = symbolKeyed("MODULE_PROVIDED")
const OPTIONALLY_PROVIDED = symbolKeyed("OPTIONALLY_PROVIDED")
const NEEDS = symbolKeyed("NEEDS")

/** A service read from above: its key, its class's symbol, its name as a message says it. */
interface Read {
  readonly key: string
  readonly symbol: TsSymbol | undefined
  readonly name: string
}

/** A path as a message names it: its compositions from its top down. */
const pathSaid = (path: Path): string =>
  path
    .toReversed()
    .map((composition) => composition.symbol.name)
    .join(" > ")

/** provided-above's judge over `tree`: the findings of the compositions a file declares. */
export const providedAbove = (
  tree: DrawnTree,
  { composers, providers, closers, roots, serviceRoots }: ProvidedAboveNames,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { checker, symbolOf, referencesTo, compositionOf, composing, pathsFrom, providing } = tree

  const typesOf = MutableHashMap.empty<number, Promise<Type>>()
  const typeOfSymbol = async (symbol: TsSymbol): Promise<Type> =>
    memo(typesOf, symbol.id, async () => tree.typeOfSymbol(symbol))
  const propertiesOf = MutableHashMap.empty<number, Promise<ReadonlyArray<TsSymbol>>>()
  const properties = async (type: Type): Promise<ReadonlyArray<TsSymbol>> =>
    memo(propertiesOf, type.id, async () => checker.getPropertiesOfType(type))

  /** The members of a union, or the type alone; undefined and never left out. */
  const members = async (type: Type): Promise<ReadonlyArray<Type>> =>
    (type.isUnionType() ? await type.getTypes() : [type]).filter(
      (member) => (member.flags & (TypeFlags.Undefined | TypeFlags.Never)) === 0,
    )

  /** The unique symbol's property of `type` `name` matches, if it has one. */
  const phantomProperty = async (type: Type, name: RegExp): Promise<TsSymbol | undefined> => {
    const all = await properties(type)
    return all.find((candidate) => name.test(candidate.escapedName))
  }

  /** Whether `type` has the unique symbol's property: read for its presence alone. */
  const hasPhantom = async (type: Type, name: RegExp): Promise<boolean> =>
    (await phantomProperty(type, name)) !== undefined

  /**
   * The members of the type of a unique symbol's property of `type`, if it has one: its declared
   * type's, null left out too, as the members of its non-nullable type were, without asking for
   * that (getNonNullableType, otherwise 440 of provided-above's 687 requests on a large app).
   */
  const phantomMembers = async (
    type: Type,
    name: RegExp,
  ): Promise<ReadonlyArray<Type> | undefined> => {
    const property = await phantomProperty(type, name)
    if (property === undefined) return undefined
    const all = await members(await typeOfSymbol(property))
    return all.filter((member) => (member.flags & TypeFlags.Null) === 0)
  }

  /**
   * The type of a unique symbol's property of `type`, if it has one: its one member, or
   * non-nullable.
   */
  const phantom = async (type: Type, name: RegExp): Promise<Type | undefined> => {
    const property = await phantomProperty(type, name)
    if (property === undefined) return undefined
    const declared = await typeOfSymbol(property)
    const all = await members(declared)
    const [only, ...rest] = all.filter((member) => (member.flags & TypeFlags.Null) === 0)
    return only !== undefined && rest.length === 0 ? only : checker.getNonNullableType(declared)
  }

  /** A composed component's phantom (Upstream, Provides): on its type, else in its props. */
  const componentPhantom = async (type: Type, name: RegExp): Promise<ReadonlyArray<Type>> => {
    const own = await phantomMembers(type, name)
    if (own !== undefined) return own
    const [signature] = await type.getCallSignatures()
    const [parameter] = signature === undefined ? [] : await signature.getParameters()
    if (parameter === undefined) return []
    const props = await phantomMembers(await typeOfSymbol(parameter), name)
    return props ?? []
  }

  const keysOf = MutableHashMap.empty<number, Promise<string | undefined>>()
  /** The key a service class or instance names (its `key`), if it names one. */
  const keyOf = async (type: Type): Promise<string | undefined> =>
    memo(keysOf, type.id, async () => {
      const property = await checker.getPropertyOfType(type, "key")
      const key = property === undefined ? undefined : await typeOfSymbol(property)
      return key?.isStringLiteralType() === true ? key.value : undefined
    })

  /** What a composition reads from above, off its type (Upstream). */
  const readsOf = async (composition: Composition): Promise<ReadonlyArray<Read>> => {
    const instances = await componentPhantom(await typeOfSymbol(composition.symbol), UPSTREAM)
    const reads = await Promise.all(
      instances.map(async (instance) => {
        const [key, symbol] = await Promise.all([keyOf(instance), instance.getSymbol()])
        return key === undefined
          ? []
          : [{ key, symbol, name: symbol?.name ?? key.replace(/^.*\//u, "") }]
      }),
    )
    return reads.flat()
  }

  const providedByOf = MutableHashMap.empty<number, Promise<ReadonlyArray<string>>>()
  /**
   * The keys a composition provides for what is below it, off its type (Provides): its component
   * services and its module-scoped ones, those provided for some props alone too, never what it
   * declares for the app.
   */
  const providedBy = async (composition: Composition): Promise<ReadonlyArray<string>> =>
    memo(providedByOf, composition.symbol.id, async () => {
      const provided = await componentPhantom(await typeOfSymbol(composition.symbol), PROVIDES)
      const keys = await Promise.all(
        provided.map(async (one) => {
          const optionally = await phantom(one, OPTIONALLY_PROVIDED)
          if (optionally !== undefined) return keyOf(optionally)
          const [shared, scoped] = await Promise.all([
            hasPhantom(one, SHARED_PROVIDED),
            hasPhantom(one, MODULE_PROVIDED),
          ])
          return shared && !scoped ? undefined : keyOf(one)
        }),
      )
      return keys.filter((key) => key !== undefined)
    })

  /** Whether a composition's pipe ends with a closer: a story's, standalone-covers-descendants'. */
  const isStory = (composition: Composition): boolean =>
    composition.call.arguments.some((step) => calls(step, closers))

  /** Whether `node` is inside a root's call: a `.render(...)`, or one of `roots`. */
  const inRoot = (node: Node): boolean =>
    findAncestor(
      node,
      (above) =>
        isCallExpression(above) &&
        ((isPropertyAccessExpression(above.expression) &&
          above.expression.name.text === "render") ||
          (isIdentifier(above.expression) && roots.has(above.expression.text))),
    ) !== undefined

  const runtimeKeysOf = MutableHashMap.empty<number, Promise<ReadonlyArray<string>>>()
  /** The keys of the services a root runtime's type holds: its first type argument's (`R`). */
  const runtimeKeys = async (expression: Node): Promise<ReadonlyArray<string>> => {
    const type = await tree.typeAt(expression)
    return memo(runtimeKeysOf, type.id, async () => {
      const [services] = type.isTypeReference() ? await checker.getTypeArguments(type) : []
      if (services === undefined) return []
      const keys = await Promise.all((await members(services)).map(keyOf))
      return keys.filter((key) => key !== undefined)
    })
  }

  /**
   * The services the root runtimes around `node` provide: those of each `runtime` a service root
   * (`<ServiceRoot runtime={…}>`) enclosing it in its own function is handed.
   */
  const rootServicesAround = async (node: Node): Promise<ReadonlyArray<string>> => {
    const expressions: Array<Node> = []
    for (
      let above: Node = node.parent;
      !isSourceFile(above) && !isFunctionLike(above);
      above = above.parent
    ) {
      if (
        isJsxElement(above) &&
        serviceRoots.has(above.openingElement.tagName.getText().replace(/^.*\./u, ""))
      )
        for (const attribute of above.openingElement.attributes.properties)
          if (
            isJsxAttribute(attribute) &&
            isIdentifier(attribute.name) &&
            attribute.name.text === "runtime" &&
            attribute.initializer !== undefined &&
            isJsxExpression(attribute.initializer) &&
            attribute.initializer.expression !== undefined
          )
            expressions.push(attribute.initializer.expression)
    }
    const keys = await Promise.all(expressions.map(runtimeKeys))
    return keys.flat()
  }

  /**
   * How a root draws what `symbol` names, directly or through a plain component or value: for each
   * way, the services its root runtimes provide there; none when no root draws it.
   */
  const rooted = async (
    symbol: TsSymbol,
    seen: ReadonlySet<number>,
  ): Promise<ReadonlyArray<ReadonlySet<string>>> => {
    const references = await referencesTo(symbol)
    const direct = await Promise.all(
      references
        .filter(inRoot)
        .map(async (reference) => new Set(await rootServicesAround(reference))),
    )
    const through = await Promise.all(
      references.map(async (reference): Promise<ReadonlyArray<ReadonlySet<string>>> => {
        const holder = holderOf(reference, composers)
        const held = holder?.name === undefined ? undefined : await symbolOf(holder.name)
        if (held === undefined || seen.has(held.id)) return []
        const [composition, compositions] = await Promise.all([
          compositionOf(holder),
          composing(held),
        ])
        if (composition !== undefined || compositions.length > 0) return []
        const [ways, around] = await Promise.all([
          rooted(held, new Set([...seen, held.id])),
          rootServicesAround(reference),
        ])
        return ways.map((way) => new Set([...way, ...around]))
      }),
    )
    return [...direct, ...through.flat()]
  }

  /** What every root drawing a path's top provides: the services all its ways have. */
  const providedByRoots = (ways: ReadonlyArray<ReadonlySet<string>>): ReadonlySet<string> => {
    const [first, ...rest] = ways
    return new Set([...(first ?? [])].filter((key) => rest.every((way) => way.has(key))))
  }

  /**
   * What the compositions on `path` above its first provide for what is below them, together with
   * what the root runtimes drawing its top provide.
   */
  const providedOn = async (
    path: Path,
    roots: ReadonlySet<string>,
  ): Promise<ReadonlySet<string>> => {
    const provided = await Promise.all(path.slice(1).map(providedBy))
    return new Set([...provided.flat(), ...roots])
  }

  /** Whether a composition on `path` above its first names `read`'s class in a providers step. */
  const namedOn = async (path: Path, read: Read): Promise<boolean> => {
    if (read.symbol === undefined) return false
    const compositions = await providing(read.symbol)
    return compositions.some((composition) =>
      path.slice(1).some((above) => above.symbol.id === composition.symbol.id),
    )
  }

  /** Where a composition is declared, from the project's folder. */
  const siteOf = (composition: Composition): string => {
    const file = composition.call.getSourceFile()
    const { line } = file.getLineAndCharacterOfPosition(composition.call.getStart(file))
    return `${relativeTo(cwd, file.fileName)}:${String(line + 1)}`
  }

  /** What to do of `read`: the compositions providing it, or, none, declare or carry it. */
  const adviceFor = async (read: Read, reader: string, composition: string): Promise<string> => {
    const owners = read.symbol === undefined ? [] : await providing(read.symbol)
    if (owners.length > 0)
      return `${owners.map((owner) => `${owner.symbol.name} (${siteOf(owner)})`).join(", ")} ${owners.length === 1 ? "provides" : "each provide"} it: draw ${composition} under ${owners.length === 1 ? "it" : "one of them"}.`
    return `No component provides it: one meant for the app is declared with withRootProviders in ${composition}, or carried in ${reader}'s providers (its second argument).`
  }

  /** Whether `identifier`'s type is a service class whose make reads `key`. */
  const readsKey = async (identifier: Node, key: string): Promise<boolean> => {
    const type = await tree.typeAt(identifier)
    const [signature] = await type.getConstructSignatures()
    const needs =
      signature === undefined ? undefined : await phantom(await signature.getReturnType(), NEEDS)
    const [reads] = needs === undefined ? [] : await needs.getCallSignatures()
    if (reads === undefined) return false
    const returned = await reads.getReturnType()
    const requirements = await members(returned)
    const keys = await Promise.all(requirements.map(keyOf))
    return keys.includes(key)
  }

  /**
   * The service of a providers step of `composition` whose make reads `key`, else its first step.
   */
  const readerIn = async (composition: Composition, key: string): Promise<Node | undefined> => {
    const steps = composition.call.arguments.filter((step) => calls(step, providers))
    const file = composition.call.getSourceFile()
    const identifiers = steps.flatMap((step) => below(step, file)).filter(isIdentifier)
    const reading = await Promise.all(
      identifiers.map(async (identifier) => readsKey(identifier, key)),
    )
    return identifiers.find((_, index) => reading[index] === true) ?? steps[0]
  }

  /** The findings of `composition`, declared in `file`: each read no path provides. */
  const judge = async (
    file: SourceFile,
    composition: Composition,
  ): Promise<ReadonlyArray<Finding>> => {
    // The paths a root draws first: a composition no root draws (a test's, a story's) has its type
    // never asked for.
    const paths = await pathsFrom(composition, new Set())
    const ways = await Promise.all(
      paths.map(async (path) => {
        const top = path.at(-1)
        return top === undefined || path.some(isStory)
          ? []
          : rooted(top.symbol, new Set([top.symbol.id]))
      }),
    )
    const rootsOf = new Map(
      paths.flatMap((path, index) => {
        const drawn = ways[index] ?? []
        return drawn.length === 0 ? [] : [[path, providedByRoots(drawn)] as const]
      }),
    )
    const judged = paths.filter((path) => rootsOf.has(path))
    if (judged.length === 0) return []
    const { name } = composition.symbol
    const reads = await readsOf(composition)
    const lacking = await Promise.all(
      reads.map(async (read) => {
        const unprovided = await Promise.all(
          judged.map(async (path) => {
            const provided = await providedOn(path, rootsOf.get(path) ?? new Set())
            return !provided.has(read.key) && !(await namedOn(path, read))
          }),
        )
        return { read, paths: judged.filter((_, index) => unprovided[index] === true) }
      }),
    )
    return Promise.all(
      lacking
        .filter(({ paths: unprovided }) => unprovided.length > 0)
        .map(async ({ read, paths: unprovided }): Promise<Finding> => {
          const at = (await readerIn(composition, read.key)) ?? composition.call
          const reader = isIdentifier(at) ? at.text : `${name}'s services`
          return findingAt(
            "provided-above",
            file,
            at,
            `${reader} reads ${read.name} from above, and no component above ${name} provides it where it is drawn: ${unprovided.map(pathSaid).join("; ")}. ${await adviceFor(read, reader, name)}`,
          )
        }),
    )
  }

  return async (file) => {
    // A file composing nothing with a providers step declares no composition reading from above.
    if ([...providers].every((one) => !file.text.includes(one))) return []
    const found = await Promise.all(
      tree
        .nodesIn(file)
        .filter((node) => calls(node, composers))
        .map(async (call) => {
          const composition = await compositionOf(holderOf(call, composers))
          // A composition held by a variable alone, this call its initializer; a story is
          // standalone-covers-descendants'.
          return composition?.call !== call || isStory(composition) ? [] : judge(file, composition)
        }),
    )
    return found.flat()
  }
}
