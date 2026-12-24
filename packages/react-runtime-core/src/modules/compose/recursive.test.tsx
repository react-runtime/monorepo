import { useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { Effect, Option, pipe, SubscriptionRef, type Scope } from "effect"
import type { Atom } from "effect/reactivity"
import type { JSX } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { standalone, TestRoot, withOffTreeComponent } from "#/modules/testing"
import { propsRef } from "#/modules/tree"
import { optionalService } from "./optionalService.ts"
import { ScopedRuntime } from "./runtime.ts"
import { Service } from "./Service.ts"
import { withComponentProviders } from "./withComponentProviders.tsx"

// Folders drawing themselves, as a directory structure does, each folder's component service
// reading its parent folder's. A class cannot read itself in its own make (TypeScript: it is
// "referenced directly or indirectly in its own base expression", TS2506), so a folder reads its
// parent through an abstract service, ParentFolder, which each folder binds to its own service for
// the folders below it: its own read starts above its node, so it finds its parent folder's, never
// its own or a sibling's. Read optionally (optionalService), the top folder finding none; or
// outright, from above, the top drawn under a drive providing it. A folder's path is an atom over
// its parent's: an optional read answers an atom (of an optional stand-in), read in an atom alone,
// so a folder tells its name as it is built, its path drawn.

// The letting-go waits on a fake clock: only setTimeout and clearTimeout faked, what the scope tree
// lets a node go with, and the clock kept moving with real time, so user events, findBy and waitFor
// run as before; a helper advances it past the wait at once.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true })
})

afterEach(() => {
  cleanup()
  told.mockClear()
  vi.useRealTimers()
})

/** Every build and close below, in order: "built NAME", "closed NAME". */
const told = vi.fn<(event: string) => void>()

/** A folder as its caller draws it: its name, and the folders in it. */
interface Entry {
  readonly name: string
  readonly entries: ReadonlyArray<Entry>
}

/**
 * What a folder's service is: its path, from the top folder's name down, an atom (an abstract
 * service's shape holds atoms, functions and objects of them, never a plain value; and an
 * optional read answers an atom, so a path over one is an atom too).
 */
interface FolderShape {
  readonly path: Atom.Atom<string>
}

/** An instance named `name`, its path `path`, told built and closed. */
const folderAt = (
  name: string,
  path: Effect.Effect<Atom.Atom<string>, never, ScopedRuntime>,
): Effect.Effect<FolderShape, never, Scope.Scope | ScopedRuntime> =>
  Effect.gen(function* () {
    told(`built ${name}`)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        told(`closed ${name}`)
      }),
    )
    return { path: yield* path }
  })

/** The folder a folder is in: each folder binds it to its own service, for the folders below. */
abstract class ParentFolder extends Service<ParentFolder, FolderShape>()("compose/ParentFolder") {}

/** A folder's service: its parent's path, if it has one, and its own name. */
class FolderService extends Service<FolderService>()(
  "compose/FolderService",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const parent = yield* optionalService(ParentFolder)
    const { name } = yield* SubscriptionRef.get(yield* propsRef<Entry>())
    return yield* folderAt(
      name,
      runtime.make((get) =>
        Option.match(get(parent), {
          onNone: () => name,
          onSome: (one) => `${get(one.path)}/${name}`,
        }),
      ),
    )
  }),
) {}

// The name reaches its service alone (propsRef): the view draws the folders in it.
function FolderView({ entries }: Entry): JSX.Element {
  const path = useAtomValue(Folder.useService(ParentFolder).path)
  return (
    <li>
      <p>{path}</p>
      <ul>
        {entries.map((entry) => (
          <Folder
            key={entry.name}
            name={entry.name}
            entries={entry.entries}
          />
        ))}
      </ul>
    </li>
  )
}

/** A folder reading the one it is in optionally: the top folder finds none. */
const Folder = pipe(
  FolderView,
  withComponentProviders(({ configure }) => configure(ParentFolder, { service: FolderService })),
)

/** A folder's service reading the one it is in outright, marked from above. */
class MarkedFolderService extends Service<MarkedFolderService>()(
  "compose/MarkedFolderService",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const parent = yield* ParentFolder
    const { name } = yield* SubscriptionRef.get(yield* propsRef<Entry>())
    return yield* folderAt(
      name,
      runtime.make((get) => `${get(parent.path)}/${name}`),
    )
  }),
) {}

function MarkedFolderView({ entries }: Entry): JSX.Element {
  const path = useAtomValue(MarkedFolder.useService(ParentFolder).path)
  return (
    <li>
      <p>{path}</p>
      <ul>
        {entries.map((entry) => (
          <MarkedFolder
            key={entry.name}
            name={entry.name}
            entries={entry.entries}
          />
        ))}
      </ul>
    </li>
  )
}

/** A folder reading the one it is in outright: one is above it, a folder or the drive. */
const MarkedFolder = pipe(
  MarkedFolderView,
  withComponentProviders(({ configure }) =>
    configure(ParentFolder, { service: MarkedFolderService }),
  ),
)

/** The drive: the top of the marked folders. */
class DriveService extends Service<DriveService>()(
  "compose/DriveService",
  //
  Effect.flatMap(ScopedRuntime, (runtime) => folderAt("drive", runtime.make("drive"))),
) {}

function DriveView({ top }: { readonly top: Entry }): JSX.Element {
  return (
    <MarkedFolder
      name={top.name}
      entries={top.entries}
    />
  )
}

/** The drive, its top folder drawn in it. */
const Drive = pipe(
  DriveView,
  withComponentProviders(({ configure }) => configure(ParentFolder, { service: DriveService })),
)

/** root holding a (holding b) and c. */
const TREE: Entry = {
  name: "root",
  entries: [
    { name: "a", entries: [{ name: "b", entries: [] }] },
    { name: "c", entries: [] },
  ],
}

/** TREE with b gone and d added in c. */
const CHANGED: Entry = {
  name: "root",
  entries: [
    { name: "a", entries: [] },
    { name: "c", entries: [{ name: "d", entries: [] }] },
  ],
}

/** No folders. */
const NONE: ReadonlyArray<Entry> = []

/** One folder, c, empty. */
const ONLY_C: ReadonlyArray<Entry> = [{ name: "c", entries: NONE }]

/** One folder, in, empty. */
const ONLY_IN: ReadonlyArray<Entry> = [{ name: "in", entries: NONE }]

/** The paths shown, in the order drawn. */
const shown = (): ReadonlyArray<string> =>
  screen.getAllByRole("paragraph").map((one) => one.textContent)

/** The events told, as told. */
const events = (): ReadonlyArray<string> => told.mock.calls.map(([event]) => event)

/** Past letting go (a second). */
const lettingGo = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1100)
  })
}

describe.each([false, true])("folders drawing themselves (StrictMode: %s)", (strict) => {
  it("each reads the folder it is in, never its own or a sibling's, at any depth", () => {
    render(
      <Folder
        name={TREE.name}
        entries={TREE.entries}
      />,
      { wrapper: TestRoot, reactStrictMode: strict },
    )
    expect(shown()).toStrictEqual(["root", "root/a", "root/a/b", "root/c"])
    // Each built once, a folder before the folders in it.
    expect(events()).toStrictEqual(["built root", "built a", "built b", "built c"])
  })

  it("lets go of a folder gone, after its time, and builds one added alone, the others kept", async () => {
    const { rerender } = render(
      <Folder
        name={TREE.name}
        entries={TREE.entries}
      />,
      { wrapper: TestRoot, reactStrictMode: strict },
    )
    told.mockClear()
    rerender(
      <Folder
        name={CHANGED.name}
        entries={CHANGED.entries}
      />,
    )
    expect(shown()).toStrictEqual(["root", "root/a", "root/c", "root/c/d"])
    expect(events()).toStrictEqual(["built d"])
    await lettingGo()
    expect(events()).toStrictEqual(["built d", "closed b"])
  })

  it("lets go of a subtree deepest first: a folder after the folders built over it", async () => {
    const { rerender } = render(
      <Folder
        name={TREE.name}
        entries={TREE.entries}
      />,
      { wrapper: TestRoot, reactStrictMode: strict },
    )
    told.mockClear()
    rerender(
      <Folder
        name="root"
        entries={ONLY_C}
      />,
    )
    await lettingGo()
    // A node below closes before the one it is drawn in.
    expect(events()).toStrictEqual(["closed b", "closed a"])
  })

  it("reads it outright, marked, the top folder under the drive", () => {
    render(<Drive top={TREE} />, { wrapper: TestRoot, reactStrictMode: strict })
    expect(shown()).toStrictEqual(["drive/root", "drive/root/a", "drive/root/a/b", "drive/root/c"])
    expect(events()).toStrictEqual(["built drive", "built root", "built a", "built b", "built c"])
  })

  it("refuses a folder read outright drawn under none, naming its mark", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() =>
      render(
        <MarkedFolder
          name="alone"
          entries={NONE}
        />,
        { wrapper: TestRoot, reactStrictMode: strict },
      ),
    ).toThrow(/ParentFolder/u)
  })

  it("draws a folder alone in a story, the drive named off-tree, the folders in it reading it", () => {
    const Story = pipe(MarkedFolder, withOffTreeComponent(Drive, { top: TREE }), standalone())
    render(
      <Story
        name="alone"
        entries={ONLY_IN}
      />,
      { reactStrictMode: strict },
    )
    expect(shown()).toStrictEqual(["drive/alone", "drive/alone/in"])
    expect(events()).toStrictEqual(["built drive", "built alone", "built in"])
  })

  it("draws a folder alone in a story, the drive and its parent folder named off-tree, outermost first", () => {
    const Story = pipe(
      MarkedFolder,
      withOffTreeComponent(Drive, { top: TREE }),
      withOffTreeComponent(MarkedFolder, { name: "parent", entries: [] }),
      standalone(),
    )
    render(
      <Story
        name="alone"
        entries={NONE}
      />,
      { reactStrictMode: strict },
    )
    expect(shown()).toStrictEqual(["drive/parent/alone"])
  })
})
