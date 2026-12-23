import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { act, cleanup, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Effect, Layer, pipe } from "effect"
import { useState, type ReactNode } from "react"
import { hydrateRoot } from "react-dom/client"
import { renderToString } from "react-dom/server"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ScopedRuntime,
  Service,
  withComponentProviders,
  withRootProviders,
} from "#/modules/compose"
import { AtomServiceRoot, makeAtomRoot } from "./index.ts"

// Server rendering (a site whose every page is rendered by its Worker and hydrated in the
// browser). A composition renders on the server as in
// a browser, its services built for the render and its atoms read there, and hydrates in the
// browser with no mismatch: what a store reads on the server is what it reads as it hydrates.

afterEach(() => {
  cleanup()
})

/** The app's clock, made for the app. */
class Clock extends Service<Clock>()(
  "atom/Clock",
  //
  Effect.sync(() => ({ now: 7 })),
) {}

/** A component's counter over the clock: a count it starts at, and a step. */
class Counter extends Service<Counter>()(
  "atom/Counter",
  //
  Effect.gen(function* () {
    const runtime = yield* ScopedRuntime
    const clock = yield* Clock
    const count = yield* runtime.make(clock.now)
    // What only a browser knows, read as its server value (`auto`) on the server and as the page
    // hydrates, then as it is.
    const where = yield* runtime.withServerValue(
      yield* runtime.make(() => "browser"),
      () => "server",
    )
    const step = yield* runtime.fnSync((_: unknown, get) => {
      get.set(count, get(count) + 1)
    })
    return { count, where, step }
  }),
) {}

function CountView(): ReactNode {
  const counter = Count.useService(Counter)
  const count = useAtomValue(counter.count)
  const where = useAtomValue(counter.where)
  const step = useAtomSet(counter.step)
  return (
    <button
      type="button"
      onClick={step}
    >{`${String(count)} ${where}`}</button>
  )
}

const Count = pipe(CountView, withRootProviders(Clock), withComponentProviders(Counter))

/** An app's root as a server-rendered page makes it: one a render, in its root component. */
function Page({ children }: { readonly children?: ReactNode }): ReactNode {
  const [made] = useState(() => {
    const memoMap = Layer.makeMemoMapUnsafe()
    return { memoMap, root: makeAtomRoot({ memoMap }) }
  })
  return (
    <AtomServiceRoot
      root={made.root}
      memoMap={made.memoMap}
    >
      {children}
    </AtomServiceRoot>
  )
}

describe("server rendering", () => {
  it("renders a composition on the server and hydrates it in the browser", async () => {
    const view = renderToString(
      <Page>
        <Count />
      </Page>,
    )
    expect(view).toContain("7 server")

    const container = document.createElement("div")
    container.innerHTML = view
    document.body.append(container)
    const errors = vi.spyOn(console, "error")
    const recoverable = vi.fn<(error: unknown) => void>()
    await act(async () => {
      hydrateRoot(
        container,
        <Page>
          <Count />
        </Page>,
        { onRecoverableError: recoverable },
      )
      await Promise.resolve()
    })
    expect(recoverable).not.toHaveBeenCalled()
    expect(errors).not.toHaveBeenCalled()
    expect(screen.getByRole("button")).toHaveTextContent("7 browser")
    const user = userEvent.setup()
    await user.click(screen.getByRole("button"))
    expect(screen.getByRole("button")).toHaveTextContent("8 browser")
    container.remove()
  })
})
