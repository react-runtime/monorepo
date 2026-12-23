// no-upstream-bound-services on TypeScript 7: the eslint module's noUpstreamBoundServices.ts judged
// over tree.ts' drawn tree, the same judgement and the same message (its test's fixture reported
// the same two findings, lines and messages). See it for what it judges and why. What it asks
// TypeScript of a make, a composition or the program's bindings is asked together, a round of
// questions at a time. A class the service's own providers list carries is made for the app, never
// read from above, and is left alone.
import {
  findAncestor,
  isCallExpression,
  isIdentifier,
  isPropertyAssignment,
  type CallExpression,
  type Identifier,
  type Node,
  type SourceFile,
} from "@typescript/native/ast"
import { findingAt, relativeTo, type Finding } from "./finding.ts"
import { makesIn, readsIn } from "./makes.ts"
import {
  below,
  calleeName,
  insideCall,
  lazy,
  nodeAt,
  type Composition,
  type DrawnTree,
  type Path,
} from "./tree.ts"

/** The names the reads' rules read, as their ESLint options name them. */
export interface ComponentReadNames {
  /** The steps whose configure binds, or whose function form leaves a service out. */
  readonly providers: ReadonlySet<string>
  /** The services' factory: its make's reads are checked. */
  readonly component: string
}

/** A binding of an abstract service to a class: its tag as written, and where it is. */
interface BindingSite {
  readonly tag: string
  readonly file: string
  readonly line: number
}

/** A read of a class some binding names: the reference, and the class's symbol's id. */
export interface Candidate {
  readonly reference: Identifier
  readonly target: number
}

/** The classes bound to an abstract service: their symbols' ids, and the names they are read by. */
interface Bound {
  readonly ids: ReadonlySet<number>
  readonly names: ReadonlySet<string>
}

/** The sites, each once. */
const once = (sites: ReadonlyArray<BindingSite>): ReadonlyArray<BindingSite> =>
  sites.filter(
    (site, index) =>
      sites.findIndex((other) => other.file === site.file && other.line === site.line) === index,
  )

/** The configure call `node` is the `service` of, if it is one's. */
const bindingOf = (node: Node): CallExpression | undefined => {
  const property = findAncestor(node, isPropertyAssignment)
  const configure = property?.parent.parent
  return configure !== undefined &&
    property !== undefined &&
    isIdentifier(property.name) &&
    property.name.text === "service" &&
    isCallExpression(configure) &&
    calleeName(configure) === "configure"
    ? configure
    : undefined
}

/** The sites' tags, as a message names them. */
const tagsOf = (sites: ReadonlyArray<BindingSite>): string =>
  [...new Set(sites.map((site) => site.tag))].join(" or ")

/** no-upstream-bound-services' judge over `tree`: the findings of the makes a file declares. */
export const noUpstreamBoundServices = (
  tree: DrawnTree,
  { providers, component }: ComponentReadNames,
  cwd: string,
): ((file: SourceFile) => Promise<ReadonlyArray<Finding>>) => {
  const { files, symbolOf, symbolsOf, namesFor, pathsFrom, providing } = tree

  /** The ids of the symbols `nodes` name, none for a node naming none. */
  const idsOf = async (nodes: ReadonlyArray<Node>): Promise<ReadonlyArray<number | undefined>> => {
    const symbols = await symbolsOf(nodes)
    return symbols.map((symbol) => symbol?.id)
  }

  /** The bindings among `nodes`: configure's `service` in a providers call. */
  const bindings = (nodes: ReadonlyArray<Node>): ReadonlyArray<Node> =>
    nodes
      .filter(isIdentifier)
      .filter(
        (identifier) => insideCall(identifier, providers) && bindingOf(identifier) !== undefined,
      )

  /**
   * The classes bound to an abstract service anywhere in the program, read from the files that
   * could hold one alone, once: only a read of one is walked up the tree.
   */
  const boundClasses = lazy(async (): Promise<Bound> => {
    const named = files
      .filter((file) => file.text.includes("configure"))
      .flatMap((file) =>
        [...file.text.matchAll(/\bservice\s*:\s*/gu)].flatMap((found) => {
          // The value written after `service:`, and the classes it names.
          const property = findAncestor(
            nodeAt(file, found.index + found[0].length),
            isPropertyAssignment,
          )
          return property === undefined ? [] : below(property.initializer, file)
        }),
      )
    const bound = bindings(named)
    const ids = await idsOf(bound)
    return {
      ids: new Set(ids.filter((id) => id !== undefined)),
      // What a read of one may be written as: only an identifier so written is asked about (every
      // identifier of every make would be, 1,105 aliases on a large app).
      names: namesFor(
        new Set(bound.filter((_, index) => ids[index] !== undefined).map((node) => node.getText())),
      ),
    }
  })

  /**
   * How a composition's providers name `target`: the bindings to it, and whether it is provided as
   * itself.
   */
  const provisionsIn = async (
    composition: Composition,
    target: number,
  ): Promise<{ readonly bound: ReadonlyArray<BindingSite>; readonly itself: boolean }> => {
    const file = composition.call.getSourceFile()
    const inProviders = below(composition.call, file)
      .filter(isIdentifier)
      .filter((identifier) => insideCall(identifier, providers))
    const ids = await idsOf(inProviders)
    const named = inProviders.filter((_, index) => ids[index] === target)
    return {
      bound: named
        .map(bindingOf)
        .filter((configure) => configure !== undefined)
        .map((configure) => ({
          tag: configure.arguments[0]?.getText(file) ?? "an abstract service",
          file: file.fileName,
          line: file.getLineAndCharacterOfPosition(configure.getStart(file)).line + 1,
        })),
      itself: named.some((identifier) => bindingOf(identifier) === undefined),
    }
  }

  /**
   * The bindings of `target` on `paths`, each read nearest first up to one providing it as itself.
   */
  const boundOn = async (
    paths: ReadonlyArray<Path>,
    target: number,
  ): Promise<ReadonlyArray<BindingSite>> => {
    const found = await Promise.all(
      paths.map(async (path) => {
        const provided = await Promise.all(
          path.map(async (composition) => provisionsIn(composition, target)),
        )
        const stop = provided.findIndex((one) => one.itself)
        return (stop === -1 ? provided : provided.slice(0, stop)).flatMap((one) => one.bound)
      }),
    )
    return found.flat()
  }

  /**
   * The classes the compositions on `paths` bind abstract services to: what a read is checked
   * against.
   */
  const boundAnywhere = async (paths: ReadonlyArray<Path>): Promise<ReadonlySet<number>> => {
    const byId = new Map(paths.flat().map((composition) => [composition.symbol.id, composition]))
    const compositions = [...byId.values()]
    const ids = await idsOf(
      bindings(
        compositions.flatMap((composition) =>
          below(composition.call, composition.call.getSourceFile()),
        ),
      ),
    )
    return new Set(ids.filter((id) => id !== undefined))
  }

  /**
   * A binding site as a message names it: its file from the project's folder, its line, its tag.
   */
  const sited = (site: BindingSite): string =>
    `${relativeTo(cwd, site.file)}:${String(site.line)}, configure(${site.tag}, { service })`

  return async (file) => {
    // A file not naming the services' factory has no read to check.
    if (!file.text.includes(component)) return []
    const makes = makesIn(tree.nodesIn(file), component)
    if (makes.length === 0) return []
    const bound = await boundClasses()
    const found = await Promise.all(
      makes.map(async ({ owner, make, carried }): Promise<ReadonlyArray<Finding>> => {
        const reads = readsIn(make, file).filter((reference) => bound.names.has(reference.text))
        if (reads.length === 0) return []
        const [reader, ids, carriedIds] = await Promise.all([
          symbolOf(owner),
          idsOf(reads),
          idsOf(carried),
        ])
        // Only a read of a class bound somewhere is walked up from where its reader is provided;
        // one its providers list carries is made for the app, no read from above.
        const own = new Set(carriedIds)
        const candidates = reads
          .map((reference, index) => ({ reference, target: ids[index] }))
          .filter(
            (one): one is Candidate =>
              one.target !== undefined && bound.ids.has(one.target) && !own.has(one.target),
          )
        if (reader === undefined || candidates.length === 0) return []
        const compositions = await providing(reader, providers)
        const upward = await Promise.all(
          compositions.map(async (composition) => pathsFrom(composition, new Set())),
        )
        const paths = upward.flat()
        const anywhere = await boundAnywhere(paths)
        const judged = await Promise.all(
          candidates
            .filter(({ target }) => anywhere.has(target))
            .map(async ({ reference, target }) => {
              const sites = once(await boundOn(paths, target))
              return sites.length === 0
                ? []
                : [
                    findingAt(
                      "no-upstream-bound-services",
                      file,
                      reference,
                      `${owner.text} reads ${reference.text}, which a component providing ${owner.text}, or one above it, binds an abstract service to (${sites.map(sited).join("; ")}): it provides the abstract service alone, never ${reference.text} itself. Read ${tagsOf(sites)}.`,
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
