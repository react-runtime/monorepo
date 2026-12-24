import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Context, Effect, Layer, pipe } from "effect"
import { Activity, useReducer, type ComponentType, type ReactNode } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { Provide, TestRoot } from "#/modules/testing"
import { createServiceHook, withProps, withComponentProviders } from "./withComponentProviders.tsx"
import { Service } from "./Service.ts"

// A composition hidden by React's Activity, as a tab is: React keeps the hidden component's state
// but cleans its effects up, which a composition reads as its component gone. Within the time an
// instance outlives its component it is claimed back; past it, it is let go, and the component, its
// state kept, makes its instances anew rather than read the closed ones.

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Where the service below tells it was built and closed: a test's recorder. */
class Lives extends Context.Service<
  Lives,
  { readonly built: (id: string) => void; readonly closed: (id: string) => void }
>()("@react-runtime/core/compose/activity.test/Lives") {}

/** A tab's service: an id of its own, telling Lives when it is built and closed. */
class Tab extends Service<Tab>()(
  "compose/Tab",
  //
  Effect.gen(function* () {
    const lives = yield* Lives
    const id = crypto.randomUUID()
    lives.built(id)
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        lives.closed(id)
      }),
    )
    return { id }
  }),
) {}

/** A tab: its service's id, and a count of its own in React state. */
const Panel = pipe(PanelView, withComponentProviders(Tab))

/** The tab's service, read by its view (in either composition below: by the type alone). */
const usePanelService = createServiceHook<typeof Panel>()

function PanelView() {
  const [count, click] = useReducer((clicks: number) => clicks + 1, 0)
  return (
    <>
      <output>{usePanelService(Tab).id}</output>
      <button
        type="button"
        onClick={click}
      >
        {`clicked ${String(count)}`}
      </button>
    </>
  )
}

/** The panel declaring its (optional) props, handed to its view as committed. */
const DeclaredPanel = pipe(
  PanelView,
  withProps<{ readonly label?: string }>(),
  withComponentProviders(Tab),
)

/** The panel, its instance outliving it 5 s. */
const LongPanel = pipe(
  PanelView,
  withComponentProviders(({ configure }) => configure(Tab, { disposeAfter: 5000 })),
)

/** A service over the tab's: what a step after a component between the steps reads of the one before. */
class Above extends Service<Above>()(
  "compose/Above",
  //
  Effect.map(Tab, (tab) => ({ over: tab.id })),
) {}

/** A component of one's own between the steps, passing its props on. */
const passing = <P extends object>(Inner: ComponentType<P>): ComponentType<P> =>
  function Passing(props: P) {
    return <Inner {...props} />
  }

/** The tab's service, then a component between, then Above over it: one frame of two parts. */
const SplitInner = pipe(SplitView, withComponentProviders(Tab))
const Split = pipe(SplitInner, passing, withComponentProviders(Above))

function SplitView() {
  const [count, click] = useReducer((clicks: number) => clicks + 1, 0)
  const tab = SplitInner.useService(Tab)
  const above = Split.useService(Above)
  return (
    <>
      <output>{`${tab.id}|${above.over}`}</output>
      <button
        type="button"
        onClick={click}
      >
        {`clicked ${String(count)}`}
      </button>
    </>
  )
}

/**
 * The panels as one element each whatever draws them: React then draws one again only for what it
 * reads, so shown again it mounts without drawing (a parent keeping its tabs' elements).
 */
const PANEL = <Panel />
const DECLARED_PANEL = <DeclaredPanel />

/**
 * The panel in an Activity in `mode`, under a test's root with a Lives recorder: a new element at
 * each draw, or the one `PANEL` when `kept`.
 */
const tabs = (
  built: (id: string) => void,
  closed: (id: string) => void,
  mode: "visible" | "hidden",
  kept: "drawn" | "kept" | "declared",
): ReactNode => (
  <TestRoot>
    <Provide layer={Layer.succeed(Lives, { built, closed })}>
      <Activity mode={mode}>
        {kept === "drawn" ? <Panel /> : kept === "kept" ? PANEL : DECLARED_PANEL}
      </Activity>
    </Provide>
  </TestRoot>
)

/** The tab's state and its service's id, as shown. */
const shown = () => ({
  text: screen.getByRole("button", { hidden: true }).textContent,
  id: screen.getByRole("status", { hidden: true }).textContent,
})

/** The tab drawn, clicked once, hidden for `hidden` ms, and shown again: what it shows after. */
const hiddenFor = async (hidden: number, kept: "drawn" | "kept" | "declared" = "drawn") => {
  const built = vi.fn<(id: string) => void>()
  const closed = vi.fn<(id: string) => void>()
  const { rerender } = render(tabs(built, closed, "visible", kept))
  await userEvent.setup().click(screen.getByRole("button"))
  const before = shown()
  // The hidden time counted from here.
  vi.useFakeTimers()
  rerender(tabs(built, closed, "hidden", kept))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(hidden)
  })
  rerender(tabs(built, closed, "visible", kept))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
  })
  return { before, after: shown(), built, closed }
}

/** `panel` drawn in an Activity, clicked once, hidden for 2 s and shown again. */
const hiddenLong = async (panel: ReactNode) => {
  const built = vi.fn<(id: string) => void>()
  const closed = vi.fn<(id: string) => void>()
  const drawn = (mode: "visible" | "hidden") => (
    <TestRoot>
      <Provide layer={Layer.succeed(Lives, { built, closed })}>
        <Activity mode={mode}>{panel}</Activity>
      </Provide>
    </TestRoot>
  )
  const { rerender } = render(drawn("visible"))
  await userEvent.setup().click(screen.getByRole("button"))
  const before = shown()
  vi.useFakeTimers()
  rerender(drawn("hidden"))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000)
  })
  rerender(drawn("visible"))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10)
  })
  return { before, after: shown(), built, closed }
}

describe("a composition hidden by React's Activity", () => {
  it("keeps its instance hidden for less than an instance outlives its component", async () => {
    const { before, after, built, closed } = await hiddenFor(500)
    expect(after).toStrictEqual({ text: "clicked 1", id: before.id })
    expect(built).toHaveBeenCalledExactlyOnceWith(before.id)
    expect(closed).not.toHaveBeenCalled()
  })

  // A frame's entry stays while React keeps the component, whatever its instances' disposeAfter, so
  // a tab hidden longer than a second does not come back as new.
  it("keeps its instance hidden for longer than a second while its disposeAfter keeps it", async () => {
    const { before, after, built, closed } = await hiddenLong(<LongPanel />)
    expect(after).toStrictEqual({ text: "clicked 1", id: before.id })
    expect(built).toHaveBeenCalledExactlyOnceWith(before.id)
    expect(closed).not.toHaveBeenCalled()
  })

  it("with a component between its steps, let go hidden, keeps its view's state and makes its instances anew in order", async () => {
    const { before, after, built, closed } = await hiddenLong(<Split />)
    const [beforeTab] = before.id.split("|", 1)
    const [tab, over] = after.id.split("|", 2)
    // The view's state kept: its part placed again as a part, not an owner of its own.
    expect(after.text).toBe("clicked 1")
    // Made anew, the tab's first, Above over the new one.
    expect(tab).not.toBe(beforeTab)
    expect(over).toBe(tab)
    expect(built).toHaveBeenCalledTimes(2)
    expect(closed.mock.calls.map(([id]) => id)).toStrictEqual([beforeTab])
  })

  it.each<readonly [string, "drawn" | "kept" | "declared"]>([
    ["drawn again as it is shown", "drawn"],
    ["its element kept, drawn again by its committed props' subscription", "kept"],
    ["its element kept and its props declared, so mounting without drawing", "declared"],
  ])(
    "makes its instance anew once it was let go hidden, %s: its React state kept, never the closed one shown",
    async (_case, kept) => {
      const { before, after, built, closed } = await hiddenFor(2000, kept)
      expect(after.text).toBe("clicked 1")
      expect(closed.mock.calls.map(([id]) => id)).toStrictEqual([before.id])
      expect(built).toHaveBeenCalledTimes(2)
      expect(after.id).not.toBe(before.id)
      expect(after.id).toBe(built.mock.calls[1]?.[0])
    },
  )
})
