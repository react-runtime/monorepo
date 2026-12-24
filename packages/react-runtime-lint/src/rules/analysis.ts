// A project's analysis: every rule judging the drawn tree of a project of TypeScript 7's API, its
// findings as the rules give them. The host (src/host) names them in full, turns off what a
// package turns off for some files and applies the directives. See index.ts.
import type { SourceFile } from "@typescript/native/ast"
import type { Project } from "@typescript/native/async"
import { atomChainDepth } from "./atomChainDepth.ts"
import { atomsOf, GETTERS, globPattern, HOOKS, SINGLETONS } from "./atoms.ts"
import { atomServiceChainInfo } from "./atomServiceChainInfo.ts"
import { atomServiceDepth } from "./atomServiceDepth.ts"
import { noBuildTimeCalls } from "./noBuildTimeCalls.ts"
import { noRootServicesInPipes } from "./noRootServicesInPipes.ts"
import { noUnreadDeclarations } from "./noUnreadDeclarations.ts"
import { readsInRequirements } from "./readsInRequirements.ts"
import { uniqueServiceNames } from "./uniqueServiceNames.ts"
import { viewReadsOwnServices } from "./viewReadsOwnServices.ts"
import type { Finding } from "./finding.ts"
import { noUpstreamBoundServices } from "./noUpstreamBoundServices.ts"
import { noUpstreamOptionalServices } from "./noUpstreamOptionalServices.ts"
import { packageOptions, type AtomOptions } from "./packageOptions.ts"
import { providedAbove } from "./providedAbove.ts"
import { standaloneCoversDescendants } from "./standaloneCoversDescendants.ts"
import { drawnTree, trees, type Trees } from "./tree.ts"

/** The calls a root draws its component in besides a `.render(...)`, as provided-above's. */
const ROOTS: ReadonlyArray<string> = Object.freeze([
  "hydrateRoot",
  "renderToString",
  "renderToStaticMarkup",
  "renderToReadableStream",
  "renderToPipeableStream",
  "prerender",
  "prerenderToNodeStream",
])

/** The components drawing a root runtime, whose services provided-above counts as provided. */
const SERVICE_ROOTS: ReadonlyArray<string> = Object.freeze(["ServiceRoot", "AtomServiceRoot"])

/** What an analysis reads: the project's folder, the trees kept, and the rules' names. */
export interface AnalysisOptions {
  /** The folder paths in messages are written from: the package's. */
  readonly cwd: string
  /** The syntax trees kept across snapshots; none kept unset. */
  readonly trees?: Trees
  /** The calls composing a component (pipe unset). */
  readonly composers?: ReadonlyArray<string>
  /**
   * The steps providing for what is below them (withComponentProviders, withModuleProviders unset).
   */
  readonly providers?: ReadonlyArray<string>
  /**
   * The steps whose configure binds, or whose function form leaves a service out
   * (withComponentProviders unset): no-upstream-bound-services' and no-upstream-optional-services'.
   */
  readonly componentProviders?: ReadonlyArray<string>
  /** The atom rules' options; the package's (its package.json's `react-runtime-lint`) unset. */
  readonly atoms?: AtomOptions
  /** Globs of the root services' files; the package's, else `src/services/**`, unset. */
  readonly singletons?: ReadonlyArray<string>
  /** Whether the information rules (atom-service-chain-info) judge too: the editor's alone. */
  readonly info?: boolean
}

/** One snapshot's analysis of a project. */
export interface Analysis {
  /** The findings of one file, its walk asked lazily: the editor's, for the file shown. */
  readonly findingsIn: (fileName: string) => Promise<ReadonlyArray<Finding>>
  /**
   * The findings of every file `keep` keeps: the command line's. Each name is asked when a rule
   * needs it, with the turn's others (tree.ts), not every name that could be a declaration's
   * first, which makes the run slower once questions go in batches.
   */
  readonly findings: (keep: (fileName: string) => boolean) => Promise<ReadonlyArray<Finding>>
}

/** An analysis of `project` as its snapshot holds it. */
export const analysis = async (project: Project, options: AnalysisOptions): Promise<Analysis> => {
  const composers = new Set(options.composers ?? ["pipe"])
  const providers = new Set(options.providers ?? ["withComponentProviders", "withModuleProviders"])
  const offTree = new Set(["withOffTreeComponent"])
  const tree = await drawnTree(project, { composers, providers, offTree }, options.trees ?? trees())
  const componentProviders = new Set(options.componentProviders ?? ["withComponentProviders"])
  const reads = { providers: componentProviders, component: "Service" }
  const own = packageOptions(options.cwd)
  const atomOptions = options.atoms ?? own.atoms ?? {}
  const reading = {
    getters: new Set(atomOptions.getters ?? GETTERS),
    hooks: new Set(atomOptions.hooks ?? HOOKS),
  }
  const atoms = atomsOf(tree, reading.getters)
  const singletons = (options.singletons ?? own.singletons ?? SINGLETONS).map(globPattern)
  const factories = new Set(["Service"])
  // Each rule's judge, by the rule's name: a file's findings.
  const judges: ReadonlyArray<
    readonly [string, (file: SourceFile) => Promise<ReadonlyArray<Finding>>]
  > = [
    [
      "provided-above",
      providedAbove(
        tree,
        {
          composers,
          providers,
          offTree,
          closers: new Set(["standalone"]),
          roots: new Set(ROOTS),
          serviceRoots: new Set(SERVICE_ROOTS),
        },
        options.cwd,
      ),
    ],
    ["no-upstream-bound-services", noUpstreamBoundServices(tree, reads, options.cwd)],
    [
      "no-upstream-optional-services",
      noUpstreamOptionalServices(
        tree,
        { ...reads, optionalReads: new Set(["optionalService"]) },
        options.cwd,
      ),
    ],
    [
      "atom-service-depth",
      atomServiceDepth(
        atoms,
        { ...reading, maxServices: atomOptions.maxServices ?? 1, singletons },
        options.cwd,
      ),
    ],
    ["atom-chain-depth", atomChainDepth(atoms, atomOptions.maxDepth)],
    [
      "standalone-covers-descendants",
      standaloneCoversDescendants(
        tree,
        { closers: new Set(["standalone"]), composers, providers, offTree },
        options.cwd,
      ),
    ],
    ...(options.info === true
      ? [["atom-service-chain-info", atomServiceChainInfo(atoms, reading)] as const]
      : []),
    // Judged in one file each: composition()'s defaults for their names.
    [
      "no-root-services-in-pipes",
      noRootServicesInPipes(tree, { providers: componentProviders, singletons }, options.cwd),
    ],
    ["unique-service-names", uniqueServiceNames(tree, factories, options.cwd)],
    [
      "view-reads-own-services",
      viewReadsOwnServices(tree, {
        steps: new Set([
          "withComponentProviders",
          "withRootProviders",
          "withModuleProviders",
          "withOffTreeComponent",
        ]),
        composers,
      }),
    ],
    [
      "no-unread-declarations",
      noUnreadDeclarations(tree, {
        providers,
        rootProviders: new Set(["withRootProviders"]),
        composers,
      }),
    ],
    ["reads-in-requirements", readsInRequirements(tree, factories)],
    ["no-build-time-calls", noBuildTimeCalls(tree, factories)],
  ]
  /** A file's findings, every rule's. */
  const judge = async (file: SourceFile): Promise<ReadonlyArray<Finding>> => {
    const found = await Promise.all(judges.map(async ([, one]) => one(file)))
    return found.flat()
  }
  return {
    findingsIn: async (fileName) => {
      const file = tree.files.find((one) => one.fileName === fileName)
      return file === undefined ? [] : judge(file)
    },
    findings: async (keep) => {
      const found = await Promise.all(tree.files.filter((file) => keep(file.fileName)).map(judge))
      return found.flat()
    },
  }
}

/**
 * The framework's rules as a rule set, for a host that runs rule sets over a TypeScript 7 project:
 * its name, the prefix its rules are named by (`react-runtime/<rule>`), and its analysis.
 */
export const rules = Object.freeze({ name: "react-runtime", analysis })
