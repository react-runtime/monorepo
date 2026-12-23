// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { API, type Project } from "@typescript/native/async"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { ATOM_RULES_FILES } from "#/test/atomRulesFixture"
import { buildTimeFiles } from "#/test/buildTimeFixture"
import { ownServicesFiles } from "#/test/ownServicesFixture"
import { providedAboveFiles } from "#/test/providedAboveFixture"
import { requirementsFiles } from "#/test/requirementsFixture"
import { rootRuntimeFiles } from "#/test/rootRuntimeFixture"
import { standaloneFiles } from "#/test/standaloneFixture"
import { uniqueNamesFiles } from "#/test/uniqueNamesFixture"
import { unreadFiles } from "#/test/unreadFixture"
import { upstreamBoundFiles } from "#/test/upstreamBoundFixture"
import { upstreamOptionalFiles } from "#/test/upstreamOptionalFixture"
import { analysis, trees, type Finding } from "./index.ts"

/** The package's folder: the typed projects read its sources, its node_modules linked. */
const PACKAGE = path.resolve(import.meta.dirname, "../..")

/**
 * A fixture's typed project, written to a folder of its own before the tests of the `describe` it
 * is made in, over TypeScript 7's API (@typescript/native).
 */
const fixture = (
  prefix: string,
  files: Readonly<Record<string, string>>,
  { link = true }: { readonly link?: boolean } = {},
) => {
  const folder = mkdtempSync(path.join(tmpdir(), prefix))
  const linked = path.join(folder, "node_modules")
  const tsconfig = path.join(folder, "tsconfig.json")
  const api = new API({ cwd: folder })

  beforeAll(() => {
    Object.entries(files).forEach(([file, text]) => {
      mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
      writeFileSync(path.join(folder, file), text)
    })
    if (link) symlinkSync(path.join(PACKAGE, "node_modules"), linked, "dir")
  })

  afterAll(async () => {
    await api.close()
    // The link first, so nothing follows it into the package's node_modules.
    if (link) unlinkSync(linked)
    rmSync(folder, { recursive: true, force: true })
  })

  return {
    folder,
    /** The project as a new snapshot holds it. */
    project: async (): Promise<Project> => {
      const snapshot = await api.createSnapshot({ openProjects: [tsconfig], ensurePrograms: true })
      const opened = snapshot.getConfiguredProject(tsconfig)
      if (opened === undefined) throw new Error(`${tsconfig} was not opened`)
      return opened
    },
    /** The fixture's own sources. */
    ownSource: (fileName: string): boolean => fileName.startsWith(path.join(folder, "src")),
    /** `rule`'s findings as the ESLint rule's test compares them, by file. */
    said: (
      findings: ReadonlyArray<Finding>,
      rule: string,
    ): ReadonlyArray<readonly [string, number, string]> =>
      findings
        .filter((finding) => finding.rule === rule)
        .map((finding): readonly [string, number, string] => [
          path.relative(folder, finding.fileName),
          finding.start.line + 1,
          finding.message,
        ])
        .toSorted(([left, leftLine], [right, rightLine]) =>
          left === right ? leftLine - rightLine : left.localeCompare(right),
        ),
  }
}

describe("provided-above on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture("analysis-", providedAboveFiles(PACKAGE))
  const RULE = "provided-above"
  const EXPECTED = [
    [
      "src/Clocked.tsx",
      5,
      "ReadsClock reads Clock from above, and no component above Clocked provides it where it is drawn: App > Clocked. No component provides it: one meant for the app is declared with withRootProviders in Clocked, or carried in ReadsClock's providers (its second argument).",
    ],
    [
      "src/Editor.tsx",
      5,
      "DraftReader reads Draft from above, and no component above DraftBar provides it where it is drawn: App > DraftBar. Editor (src/Editor.tsx:7) provides it: draw DraftBar under it.",
    ],
    [
      "src/Toolbar.tsx",
      5,
      "ToolbarService reads PageService from above, and no component above Toolbar provides it where it is drawn: App > Toolbar. Page (src/Page.tsx:7) provides it: draw Toolbar under it.",
    ],
  ] as const

  it("finds what the ESLint rule finds, every file judged at once (the command line's)", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), RULE)).toStrictEqual(EXPECTED)
  }, 60_000)

  it("finds the same one file at a time, lazily (the editor's)", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    const perFile = await Promise.all(
      ["src/Clocked.tsx", "src/Editor.tsx", "src/Toolbar.tsx", "src/Player.tsx", "src/App.tsx"].map(
        async (file) => judged.findingsIn(path.join(folder, file)),
      ),
    )
    expect(said(perFile.flat(), RULE)).toStrictEqual(EXPECTED)
  }, 60_000)

  it("finds the same on a new snapshot with the trees kept from the last", async () => {
    const kept = trees()
    const first = await analysis(await project(), { cwd: folder, trees: kept })
    await first.findings(ownSource)
    const second = await analysis(await project(), { cwd: folder, trees: kept })
    expect(said(await second.findings(ownSource), RULE)).toStrictEqual(EXPECTED)
  }, 60_000)
})

/**
 * What no-upstream-bound-services says of `reader` reading `service`, bound to `tag` at `site`, as
 * ESLint's.
 */
const reads = (reader: string, service: string, tag: string, site: string): string =>
  `${reader} reads ${service}, which a component providing ${reader}, or one above it, binds an abstract service to (${site}, configure(${tag}, { service })): it provides the abstract service alone, never ${service} itself. Read ${tag}.`

describe("no-upstream-bound-services on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture(
    "analysis-bound-",
    upstreamBoundFiles(PACKAGE),
  )
  const RULE = "no-upstream-bound-services"
  const EXPECTED = [
    ["src/services.ts", 10, reads("ReadsHttp", "HttpTransport", "Transport", "src/Player.tsx:11")],
    ["src/services.ts", 12, reads("ReadsOwnSocket", "OwnSocket", "Socket", "src/Below.tsx:15")],
    [
      "src/services.ts",
      14,
      reads("CarriesReadingHttp", "HttpTransport", "Transport", "src/Player.tsx:11"),
    ],
  ] as const

  it("finds what the ESLint rule finds, every file judged at once", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), RULE)).toStrictEqual(EXPECTED)
  }, 60_000)

  it("finds the same in the services' file alone, lazily", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    const found = await judged.findingsIn(path.join(folder, "src/services.ts"))
    expect(said(found, RULE)).toStrictEqual(EXPECTED)
  }, 60_000)
})

describe("no-upstream-optional-services on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture(
    "analysis-optional-",
    upstreamOptionalFiles(PACKAGE),
  )
  const RULE = "no-upstream-optional-services"
  const EXPECTED = [
    [
      "src/services.ts",
      6,
      "Grabber reads Extra outright, which Parent (src/Parent.tsx:8), providing Grabber or above it, leaves out of its withComponentProviders list for some props: read it with optionalService(Extra), which answers an atom of an Option that follows it as it comes and goes.",
    ],
    [
      "src/services.ts",
      11,
      "CarriesGrabbing reads Extra outright, which Parent (src/Parent.tsx:8), providing CarriesGrabbing or above it, leaves out of its withComponentProviders list for some props: read it with optionalService(Extra), which answers an atom of an Option that follows it as it comes and goes.",
    ],
  ] as const

  it("finds what the ESLint rule finds, every file judged at once", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), RULE)).toStrictEqual(EXPECTED)
  }, 60_000)

  it("finds the same in the services' file alone, lazily", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    const found = await judged.findingsIn(path.join(folder, "src/services.ts"))
    expect(said(found, RULE)).toStrictEqual(EXPECTED)
  }, 60_000)
})

/** The atom fixture's files the tests read, from its folder. */
const CHILD_SERVICE = "src/modules/Parent/modules/Child/services/ChildService.ts"
const PARENT_SERVICE = "src/modules/Parent/services/ParentService.ts"

describe("the atom rules on TypeScript 7", () => {
  // No node_modules: the fixture declares what it reads (atom.d.ts), as the ESLint rules' test.
  const { folder, project, ownSource, said } = fixture("analysis-atoms-", ATOM_RULES_FILES, {
    link: false,
  })
  /** `rule`'s findings in `file`, the analysis given `options`. */
  const found = async (
    rule: string,
    file: string,
    options: Partial<Parameters<typeof analysis>[1]> = {},
  ): Promise<ReadonlyArray<readonly [number, string]>> => {
    const judged = await analysis(await project(), { cwd: folder, ...options })
    return said(await judged.findings(ownSource), rule)
      .filter(([at]) => at === file)
      .map(([, line, message]) => [line, message] as const)
  }

  it("refuses an ancestor's atom reaching another service, as atom-service-depth's ESLint rule", async () => {
    const depth = await found("atom-service-depth", CHILD_SERVICE)
    expect(depth.map(([line]) => line)).toStrictEqual([7, 8])
    expect(depth[0]?.[1]).toContain(
      "ParentService.fromSession reaches 2 services (ParentService, SessionService: ParentService.fromSession → SessionService.session)",
    )
    expect(depth[1]?.[1]).toContain(
      "ParentService.fromUser reaches 3 services (ParentService, UserService, SessionService: ParentService.fromUser → UserService.user, UserService.user → SessionService.session)",
    )
  }, 60_000)

  it("counts a chain inside a service past maxDepth, as atom-chain-depth's ESLint rule, and nothing without it", async () => {
    const chain = await found("atom-chain-depth", PARENT_SERVICE, { atoms: { maxDepth: 2 } })
    expect(chain.map(([line]) => line)).toStrictEqual([7])
    expect(chain[0]?.[1]).toContain(
      "ParentService.double is atom 3 of a chain inside ParentService (lifted.lifted → ParentService.derived → ParentService.double): a chain inside a service may hold 2",
    )
    await expect(found("atom-chain-depth", PARENT_SERVICE)).resolves.toStrictEqual([])
  }, 60_000)

  it("shows the chain across services when asked, as information, as atom-service-chain-info's ESLint rule", async () => {
    const shown = await found("atom-service-chain-info", CHILD_SERVICE, { info: true })
    expect(shown.map(([line]) => line)).toStrictEqual([5, 6, 7, 8, 9, 11, 12])
    expect(shown[3]?.[1]).toBe(
      "ParentService.fromUser reaches 3 services:\n→ UserService.user\n    → SessionService.session",
    )
    await expect(found("atom-service-chain-info", CHILD_SERVICE)).resolves.toStrictEqual([])
  }, 60_000)
})

/** What standalone-covers-descendants says of `reader` lacking `service`, as its ESLint rule. */
const lacking = (reader: string, service: string, lacks: string): string =>
  `${reader} reads ${service} from above, which nothing above it provides here, and the story lacks what standalone needs to provide it: ${lacks}.`

describe("standalone-covers-descendants on TypeScript 7", () => {
  const files = standaloneFiles(PACKAGE)
  const { folder, project, ownSource, said } = fixture("analysis-standalone-", files)
  /** The line of the story `name` declares in the stories' file. */
  const lineOf = (name: string): number =>
    (files["src/stories.tsx"] ?? "")
      .split("\n")
      .findIndex((line) => line.startsWith(`export const ${name} =`)) + 1
  const BOOK = lacking(
    "Book",
    "ShelfService",
    "name Shelf off-tree, withOffTreeComponent(Shelf, { shelf }) (src/Shelf.tsx)",
  )
  const LINKED = lacking(
    "Linked",
    "LinkService",
    "name Links off-tree, withOffTreeComponent(Links) (src/Links.tsx)",
  )

  it("names the components a story lacks, as its ESLint rule", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    const found = said(await judged.findings(ownSource), "standalone-covers-descendants")
    /** The messages at a story's line. */
    const at = (name: string): ReadonlyArray<string> =>
      found
        .filter(([file, line]) => file === "src/stories.tsx" && line === lineOf(name))
        .map((one) => one[2])
    expect(at("Bare")).toStrictEqual([BOOK, LINKED])
    expect(at("Partial")).toStrictEqual([LINKED])
    expect(at("TopLacking")).toStrictEqual([BOOK])
    expect(at("LazyStory")).toStrictEqual([BOOK])
    expect(at("Complete")).toStrictEqual([])
  }, 60_000)
})

// The rules judged in one file each, each on its ESLint rule's fixture: the same findings, as the
// rule's test lists them.

/** What no-root-services-in-pipes says of a root service read in a component's pipe. */
const rootService = (service: string): string =>
  `${service} is a root service: the app's root provides it once, a component its own services alone. Read it in the component service's make (\`yield* ${service}\`).`

describe("no-root-services-in-pipes on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture("analysis-root-", ATOM_RULES_FILES, {
    link: false,
  })
  const RULE = "no-root-services-in-pipes"
  const CHILD = "src/modules/Parent/modules/Child/Child.ts"

  it("refuses a root service in a component's pipe, the singletons by their globs", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), RULE)).toStrictEqual(
      [5, 6, 8, 9].map((line) => [CHILD, line, rootService("UserService")]),
    )
  }, 60_000)

  it("finds none when the root services are declared elsewhere", async () => {
    const judged = await analysis(await project(), {
      cwd: folder,
      singletons: ["src/elsewhere/**"],
    })
    expect(said(await judged.findings(ownSource), RULE)).toStrictEqual([])
  }, 60_000)
})

/** What unique-service-names says of `name`, also a service's at `other`. */
const sameName = (name: string, other: string): string =>
  `${name} is also the name of a service at ${other}: the types tell services apart by their names (Effect's, and the composition's checks), so within a package each needs its own.`

describe("unique-service-names on TypeScript 7", () => {
  const RULE = "unique-service-names"
  const { folder, project, ownSource, said } = fixture("analysis-names-", uniqueNamesFiles, {
    link: false,
  })
  const BOARD = [
    ["src/modules/board/a.ts", 2, sameName("board/Panel", "src/modules/board/b.ts:3")],
    ["src/modules/board/b.ts", 3, sameName("board/Panel", "src/modules/board/a.ts:2")],
  ] as const

  it("refuses two services of one name in a package", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), RULE)).toStrictEqual([
      ...BOARD,
      ["src/modules/gauge/c.ts", 2, sameName("gauge/Gauge", "src/modules/gauge/d.ts:2")],
      ["src/modules/gauge/d.ts", 2, sameName("gauge/Gauge", "src/modules/gauge/c.ts:2")],
    ])
  }, 60_000)
})

describe("view-reads-own-services on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture("analysis-own-", ownServicesFiles(PACKAGE))

  it("refuses a view or a part reading another composition's services", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), "view-reads-own-services")).toStrictEqual([
      [
        "src/Child.tsx",
        6,
        "ChildView, the view of Child, reads Parent's services: a descendant reads them in its own service's make (`yield*`, read from above) and hands its view what it needs.",
      ],
      [
        "src/Panel.tsx",
        4,
        "Panel reads Parent's services, which Parent's view alone reads: the view hands the parts it draws what they need as props.",
      ],
      [
        "src/Panel.tsx",
        7,
        "useParent reads Parent's services, which Parent's view alone reads: the view hands the parts it draws what they need as props.",
      ],
      [
        "src/ReadsNamed.tsx",
        4,
        "Reader reads Named's services, which Named's view alone reads: the view hands the parts it draws what they need as props.",
      ],
    ])
  }, 60_000)
})

/** What no-unread-declarations says of `service`, which `composition` declares and none reads. */
const unread = (service: string, composition: string): string =>
  `${service} is declared with withRootProviders, and none of ${composition}'s services read it: take it out of withRootProviders.`

describe("no-unread-declarations on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture("analysis-unread-", unreadFiles(PACKAGE))

  it("refuses a shared service none of its composition's services read", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), "no-unread-declarations")).toStrictEqual([
      ["src/compositions.tsx", 6, unread("Store", "SharedStale")],
      ["src/compositions.tsx", 8, unread("Clock", "Holder")],
      ["src/compositions.tsx", 9, unread("Store", "KeptAlive")],
      ["src/compositions.tsx", 11, unread("Source", "SourceUnread")],
    ])
  }, 60_000)
})

/** What reads-in-requirements says of `reader` reading `service` through Effect.serviceOption. */
const serviceOption = (reader: string, service: string): string =>
  `${reader} reads ${service} through Effect.serviceOption, which leaves it out of ${reader}'s requirements: no type, no step check and no standalone check sees that ${reader} needs it. Read it with \`yield* ${service}\`.`

/** What it says of `reader` reading Local off a context through `getter`. */
const offContext = (reader: string, getter: string): string =>
  `${reader} reads Local off a context whose type does not name it (Context.${getter}), which leaves it out of ${reader}'s requirements. Name it (\`Effect.context<A | Local>()\`) or read it with \`yield* Local\`.`

describe("reads-in-requirements on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture(
    "analysis-requirements-",
    requirementsFiles(PACKAGE),
  )

  it("refuses a read its make leaves out of its requirements", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), "reads-in-requirements")).toStrictEqual([
      ["src/services.ts", 7, serviceOption("Optional", "Clock")],
      ["src/services.ts", 8, serviceOption("OptionalShared", "Clock")],
      ["src/services.ts", 9, serviceOption("Imported", "Local")],
      ["src/services.ts", 10, serviceOption("InAtom", "Local")],
      [
        "src/services.ts",
        11,
        "Whole reads its context through Effect.context() naming no service, which leaves what it reads off it out of Whole's requirements. Name them (`Effect.context<A | B>()`) or read each with `yield*`.",
      ],
      [
        "src/services.ts",
        14,
        "WithContext reads its context through Effect.contextWith, which leaves what it reads off it out of WithContext's requirements. Read each service with `yield*`, or name them (`Effect.context<A | B>()`).",
      ],
      ["src/services.ts", 15, offContext("OffContext", "getOption")],
      ["src/services.ts", 16, offContext("OffPiped", "getOrUndefined")],
      ["src/services.ts", 17, offContext("OffApplied", "getUnsafe")],
    ])
  }, 60_000)
})

/** What no-build-time-calls says of `callee`, a function of Clock called as its reader is built. */
const builtTime = (callee: string): string =>
  `${callee} calls a function of Clock, an abstract service, as its reader is built: a class swapped in behind Clock later is not seen by what this call made. Call it inside an atom (runtime.make, runtime.atom) or runtime.fn/fnSync, or hand the function on.`

describe("no-build-time-calls on TypeScript 7", () => {
  const { folder, project, ownSource, said } = fixture(
    "analysis-build-time-",
    buildTimeFiles(PACKAGE),
  )

  it("refuses an abstract service's function called as its reader is built", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), "no-build-time-calls")).toStrictEqual([
      ["src/services.ts", 8, builtTime("clock.name")],
      ["src/services.ts", 9, builtTime("name")],
      ["src/services.ts", 10, builtTime("clock.name")],
      ["src/services.ts", 12, builtTime("clock.name")],
    ])
  }, 60_000)
})

describe("provided-above on TypeScript 7, under a root runtime", () => {
  const { folder, project, ownSource, said } = fixture(
    "analysis-root-runtime-",
    rootRuntimeFiles(PACKAGE),
  )

  it("counts the root runtime's services as provided, and reports what nothing provides", async () => {
    const judged = await analysis(await project(), { cwd: folder })
    expect(said(await judged.findings(ownSource), "provided-above")).toStrictEqual([
      [
        "src/compositions.tsx",
        7,
        "FarewellService reads Parting from above, and no component above Farewell provides it where it is drawn: Farewell. No component provides it: one meant for the app is declared with withRootProviders in Farewell, or carried in FarewellService's providers (its second argument).",
      ],
    ])
  }, 60_000)
})
