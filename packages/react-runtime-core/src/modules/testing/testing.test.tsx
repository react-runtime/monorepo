import { act, cleanup, render, screen } from "@testing-library/react"
import { Context, Effect, Layer, pipe } from "effect"
import { StrictMode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Service, withComponentProviders, withRootProviders } from "#/modules/compose"
import { built, buildServices, providersLayer, TestRoot, testRootWith } from "./testing.ts"

afterEach(cleanup)

/** A root service with state a test seeds. */
class Settings extends Service<Settings>()(
  "testing/Settings",
  //
  Effect.sync(() => ({ shown: { title: "first" } })),
) {}

/** The title's own service: the root's Settings, yielded in its make, handed on. */
class TitleService extends Service<TitleService>()(
  "testing/TitleService",
  //
  Effect.gen(function* () {
    const settings = yield* Settings
    return { settings }
  }),
) {}

function TitleView() {
  const { settings } = Title.useService(TitleService)
  return <h1>{settings.shown.title}</h1>
}
// Settings declared as every shared service it reads is, though the test's root holds it (a
// declaration the root runtime already meets builds nothing).
const Title = pipe(TitleView, withRootProviders(Settings), withComponentProviders(TitleService))

describe(buildServices, () => {
  it("hands a test the instances its root draws with", () => {
    const services = buildServices(Settings.layer)
    const settings = services.get(Settings)
    settings.shown.title = "seeded"
    render(<Title />, { wrapper: testRootWith(services.layer) })
    expect(screen.getByText("seeded")).toBeDefined()
  })
})

/** A root service built over Settings, which a root component declares after it. */
class Heading extends Service<Heading>()(
  "testing/Heading",
  //
  Effect.gen(function* () {
    const settings = yield* Settings
    return { settings }
  }),
) {}

describe(providersLayer, () => {
  it("builds each service over the ones it reads, in any order, as withRootProviders provides them", () => {
    const listed = buildServices(providersLayer([Settings, Heading]))
    expect(listed.get(Heading).settings).toBe(listed.get(Settings))
    // Settings listed after Heading, which reads it: built first, on demand.
    const reversed = buildServices(providersLayer([Heading, Settings]))
    expect(reversed.get(Heading).settings).toBe(reversed.get(Settings))
  })

  it("requires what no service of the list provides", () => {
    // @ts-expect-error -- Heading requires Settings, which the list does not provide
    expect(() => buildServices(providersLayer([Heading]))).toThrow(/testing\/Settings/u)
  })
})

// What a test builds let go with the root it is drawn under: cleanup is part of the component
// lifecycle, everything cleaned up as the test root unmounts.

/** Where the services below tell they were let go: a recorder each test makes. */
class Goings extends Context.Service<Goings, { readonly gone: (name: string) => void }>()(
  "@react-runtime/core/testing/testing.test/Goings",
) {}

/** A root service telling when it is let go. */
class Ledger extends Service<Ledger>()(
  "testing/Ledger",
  //
  Effect.gen(function* () {
    const { gone } = yield* Goings
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        gone("ledger")
      }),
    )
    return { entries: 0 }
  }),
) {}

/** A module's service over Ledger, telling when it is let go. */
class Page extends Service<Page>()(
  "testing/Page",
  //
  Effect.gen(function* () {
    const { gone } = yield* Goings
    const ledger = yield* Ledger
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        gone("page")
      }),
    )
    return { ledger }
  }),
) {}

/** The root services of a test: Ledger over a recorder of what goes. */
const ledgerOf = (gone: (name: string) => void) =>
  Ledger.layer.pipe(Layer.provideMerge(Layer.succeed(Goings, { gone })))

/** A microtask later: when a root unmounted lets its runtime go. */
const settled = async (): Promise<void> => {
  await act(async () => {
    await Promise.resolve()
  })
}

describe(TestRoot, () => {
  it("lets its root services go as it unmounts, StrictMode's remount keeping them", async () => {
    const gone = vi.fn<(name: string) => void>()
    const { unmount } = render(
      <StrictMode>
        <TestRoot layer={ledgerOf(gone)}>
          <p>drawn</p>
        </TestRoot>
      </StrictMode>,
    )
    await settled()
    expect(gone).not.toHaveBeenCalled()
    unmount()
    await settled()
    expect(gone).toHaveBeenCalledExactlyOnceWith("ledger")
  })
})

describe("what buildServices and built make", () => {
  it("is let go once the last root drawn over it unmounts, a module built over them first", async () => {
    const gone = vi.fn<(name: string) => void>()
    const services = buildServices(ledgerOf(gone))
    built(Page, Page.layer.pipe(Layer.provide(services.layer)))
    const { unmount: unmountFirst } = render(<p>first</p>, {
      wrapper: testRootWith(services.layer),
    })
    const { unmount: unmountSecond } = render(<p>second</p>, {
      wrapper: testRootWith(services.layer),
    })
    unmountFirst()
    await settled()
    expect(gone).not.toHaveBeenCalled()
    unmountSecond()
    await settled()
    expect(gone.mock.calls).toStrictEqual([["page"], ["ledger"]])
  })
})
