import { cleanup, render as renderPlain, screen } from "@testing-library/react"
import { Context, Effect, pipe } from "effect"
import type { ReactElement } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import { withComponentProviders, withRootProviders } from "./withComponentProviders.tsx"

// What the tree says and does when a build or a letting go fails, and how long disposeAfter waits:
// a make that waits on anything
// is refused, naming its service, its component and the fix, its half-made build interrupted and
// let go; a make that reads what nothing provides names what read it; a finalizer may wait, and one
// that fails is reported, never thrown from the disposal timer; disposeAfter takes any length.

/** `ui` drawn under a test's root, as every composed component is. */
const render = (ui: ReactElement) => renderPlain(ui, { wrapper: TestRoot })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** What the services below did, by label. */
const happened = vi.fn<(label: string) => void>()

/** `label` told to `happened`, as an Effect. */
const telling = (label: string): Effect.Effect<void> =>
  Effect.sync(() => {
    happened(label)
  })

/** A while passed by the real clock: long past the waits of the makes below. */
const waited = async (): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 30)
  })
}

/** A component's service whose make waits, a finalizer of its own added first. */
class Waiting extends Service<Waiting>()(
  "compose/Waiting",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => telling("waiting closed"))
    yield* Effect.sleep("10 millis")
    yield* telling("waiting woke")
    return { name: "waiting" }
  }),
) {}

const WaitingPage = pipe(WaitingView, withComponentProviders(Waiting))

function WaitingView() {
  return <p>{WaitingPage.useService(Waiting).name}</p>
}

/** A shared service whose make waits, a finalizer of its own added first. */
class SharedWaiting extends Service<SharedWaiting>()(
  "compose/SharedWaiting",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => telling("shared closed"))
    yield* Effect.sleep("10 millis")
    yield* telling("shared woke")
    return { name: "shared" }
  }),
) {}

/** SharedWaiting read by a component's service: built as it is first read, never before. */
class ReadsSharedWaiting extends Service<ReadsSharedWaiting>()(
  "compose/ReadsSharedWaiting",
  //
  Effect.map(SharedWaiting, ({ name }) => ({ name })),
) {}

const SharedPage = pipe(
  SharedView,
  withRootProviders(SharedWaiting),
  withComponentProviders(ReadsSharedWaiting),
)

function SharedView() {
  return <p>{`shared page ${SharedPage.useService(ReadsSharedWaiting).name}`}</p>
}

/** A component's service whose make dies. */
class Failing extends Service<Failing>()(
  "compose/Failing",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => telling("failing closed"))
    yield* Effect.die(new Error("no paper in the tray"))
    return { name: "failing" }
  }),
) {}

const FailingPage = pipe(FailingView, withComponentProviders(Failing))

function FailingView() {
  FailingPage.useService(Failing)
  return <p>failing page</p>
}

/** A library's service nobody provides: one the types leave to the tree. */
class Paper extends Context.Service<Paper, { readonly size: string }>()(
  "@react-runtime/core/compose/failures.test/Paper",
) {}

/** A component's service reading Paper. */
class Printer extends Service<Printer>()(
  "compose/Printer",
  //
  Effect.gen(function* () {
    const { size } = yield* Paper
    return { size }
  }),
) {}

const PrinterPage = pipe(PrinterView, withComponentProviders(Printer))

function PrinterView() {
  return <p>{PrinterPage.useService(Printer).size}</p>
}

/** A shared service reading Paper. */
class SharedPrinter extends Service<SharedPrinter>()(
  "compose/SharedPrinter",
  //
  Effect.gen(function* () {
    const { size } = yield* Paper
    return { size }
  }),
) {}

/** SharedPrinter read by a component's service: built as it is first read. */
class ReadsSharedPrinter extends Service<ReadsSharedPrinter>()(
  "compose/ReadsSharedPrinter",
  //
  Effect.map(SharedPrinter, ({ size }) => ({ size })),
) {}

const SharedPrinterPage = pipe(
  SharedPrinterView,
  withRootProviders(SharedPrinter),
  withComponentProviders(ReadsSharedPrinter),
)

function SharedPrinterView() {
  return <p>{`shared printer page ${SharedPrinterPage.useService(ReadsSharedPrinter).size}`}</p>
}

/** How many times Flaky's make ran: its first run dies, every later one makes it. */
const flakyRuns = vi.fn<() => number>()

/** A shared service whose first build dies and every later one succeeds. */
class Flaky extends Service<Flaky>()(
  "compose/Flaky",
  //
  Effect.suspend(() =>
    flakyRuns() === 1 ? Effect.die(new Error("not yet")) : Effect.succeed({ name: "flaky" }),
  ),
) {}

/** Flaky read by a component's service: built as it is first read. */
class ReadsFlaky extends Service<ReadsFlaky>()(
  "compose/ReadsFlaky",
  //
  Effect.map(Flaky, ({ name }) => ({ name })),
) {}

const FlakyPage = pipe(FlakyView, withRootProviders(Flaky), withComponentProviders(ReadsFlaky))

function FlakyView() {
  return <p>{`flaky page ${FlakyPage.useService(ReadsFlaky).name}`}</p>
}

/** A component's service telling when it goes, its finalizer waiting first. */
class Graceful extends Service<Graceful>()(
  "compose/Graceful",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() =>
      Effect.andThen(Effect.sleep("5 millis"), telling("graceful closed")),
    )
    return { name: "graceful" }
  }),
) {}

const GracefulPage = pipe(GracefulView, withComponentProviders(Graceful))

function GracefulView() {
  return <p>{GracefulPage.useService(Graceful).name}</p>
}

/** A component's service one of whose finalizers dies, the other telling it ran. */
class Careless extends Service<Careless>()(
  "compose/Careless",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => telling("careless closed"))
    yield* Effect.addFinalizer(() => Effect.die(new Error("the socket was gone")))
    return { name: "careless" }
  }),
) {}

const CarelessPage = pipe(CarelessView, withComponentProviders(Careless))

function CarelessView() {
  return <p>{CarelessPage.useService(Careless).name}</p>
}

/** A component's service telling when it goes. */
class Lasting extends Service<Lasting>()(
  "compose/Lasting",
  //
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => telling("lasting closed"))
    return { name: "lasting" }
  }),
) {}

/** A day, in milliseconds. */
const DAY = 24 * 60 * 60 * 1000

/** A component whose Lasting outlives it `disposeAfter` milliseconds. */
const lastingFor = (disposeAfter: number) => {
  const Lasted = pipe(
    LastedView,
    withComponentProviders(({ configure }) => configure(Lasting, { disposeAfter })),
  )
  function LastedView() {
    return <p>{Lasted.useService(Lasting).name}</p>
  }
  return Lasted
}

describe("a build that fails", () => {
  it("of a component's service that waits, names it and its component, and is let go unfinished", async () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    happened.mockClear()
    expect(() => render(<WaitingPage />)).toThrow(
      /^\S+Waiting, made for withComponentProviders\(WaitingView\), waits on something as it is built: a service's make runs synchronously/u,
    )
    // Interrupted where it waited, its scope closed: it never wakes, and what it made is let go.
    expect(happened).toHaveBeenCalledWith("waiting closed")
    await waited()
    expect(happened).not.toHaveBeenCalledWith("waiting woke")
  })

  it("of a shared service that waits, names it and the component providing it, and is let go unfinished", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    happened.mockClear()
    expect(() => render(<SharedPage />)).toThrow(
      /^\S+compose\/SharedWaiting, provided for the app by withComponentProviders\(withRootProviders\(SharedView\)\), waits on something as it is built/u,
    )
    expect(happened).toHaveBeenCalledWith("shared closed")
    await waited()
    expect(happened).not.toHaveBeenCalledWith("shared woke")
  })

  it("of a make that dies, names it and its component, its own error the cause, what it made let go", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    happened.mockClear()
    const thrown = (): unknown => {
      try {
        render(<FailingPage />)
      } catch (error) {
        return error
      }
      return undefined
    }
    const error = thrown()
    expect(error).toBeInstanceOf(Error)
    expect(error).toHaveProperty(
      "message",
      expect.stringMatching(
        /^\S+compose\/Failing, made for withComponentProviders\(FailingView\), failed as it was built: no paper in the tray$/u,
      ),
    )
    expect(error).toHaveProperty(
      "cause",
      expect.objectContaining({ message: "no paper in the tray" }),
    )
    expect(happened).toHaveBeenCalledWith("failing closed")
  })

  it("reading what nothing provides, in a component's service, names the reader, its component and what it read", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<PrinterPage />)).toThrow(
      /^\S+Printer, made for withComponentProviders\(PrinterView\), reads \S+failures\.test\/Paper, which nothing it is built over provides\. A shared service: declare it with withRootProviders in withComponentProviders\(PrinterView\)\. An ancestor's service: no composition providing \S+Paper is loaded here/u,
    )
  })

  it("reading what nothing provides, in a shared service, names the reader, its component and what it read", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    expect(() => render(<SharedPrinterPage />)).toThrow(
      /^\S+SharedPrinter, provided for the app by withComponentProviders\(withRootProviders\(SharedPrinterView\)\), reads \S+failures\.test\/Paper, which nothing it is built over provides: a service made for the app sees/u,
    )
  })

  it("of a shared service is not kept: the next build of it runs its make again", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    flakyRuns.mockClear()
    // Each run of the make counts: the first dies.
    flakyRuns.mockReturnValueOnce(1).mockReturnValue(2)
    const recovered = vi.fn<(error: unknown) => void>()
    // React draws again once a concurrent draw fails, synchronously: the failed build let go (its
    // holder's scope closed, the RcMap's entry with it), that draw builds it anew and succeeds.
    renderPlain(<FlakyPage />, {
      wrapper: TestRoot,
      onRecoverableError: (error) => {
        recovered(error)
      },
    })
    expect(screen.getByText("flaky page flaky")).toBeInTheDocument()
    expect(flakyRuns).toHaveBeenCalledTimes(2)
    expect(recovered).toHaveBeenCalledExactlyOnceWith(expect.any(Error))
    expect(recovered.mock.calls[0]?.[0]).toHaveProperty(
      "cause.message",
      expect.stringMatching(
        /^\S+Flaky, provided for the app by withComponentProviders\(withRootProviders\(FlakyView\)\), failed as it was built: not yet$/u,
      ),
    )
  })
})

describe("letting go", () => {
  it("waits for a finalizer that waits, and throws nothing from the disposal timer", () => {
    vi.useFakeTimers()
    happened.mockClear()
    const { rerender } = render(<GracefulPage />)
    expect(screen.getByText("graceful")).toBeInTheDocument()
    // The component gone, the root kept (unmounting it lets everything go at once).
    rerender(null)
    // Let go a second after its component goes (the default): its finalizer starts, and waits.
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow()
    expect(happened).not.toHaveBeenCalledWith("graceful closed")
    vi.advanceTimersByTime(5)
    expect(happened).toHaveBeenCalledWith("graceful closed")
  })

  it("reports a finalizer that dies, naming its service and component, and runs the others", () => {
    vi.useFakeTimers()
    happened.mockClear()
    const reported = vi.spyOn(console, "error").mockReturnValue(undefined)
    const { rerender } = render(<CarelessPage />)
    // The component gone, the root kept (unmounting it lets everything go at once).
    rerender(null)
    expect(() => vi.advanceTimersByTime(1000)).not.toThrow()
    expect(happened).toHaveBeenCalledWith("careless closed")
    expect(reported).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\S+compose\/Careless \(withComponentProviders\(CarelessView\)\): a finalizer failed as it was let go\.$/u,
      ),
      expect.objectContaining({ message: "the socket was gone" }),
    )
  })
})

describe("disposeAfter", () => {
  it("of thirty days waits thirty days, past a timer's longest wait", () => {
    vi.useFakeTimers()
    happened.mockClear()
    const Lasted = lastingFor(30 * DAY)
    const { rerender } = render(<Lasted />)
    // The component gone, the root kept (unmounting it lets everything go at once).
    rerender(null)
    vi.advanceTimersByTime(30 * DAY - 1)
    expect(happened).not.toHaveBeenCalledWith("lasting closed")
    vi.advanceTimersByTime(1)
    expect(happened).toHaveBeenCalledWith("lasting closed")
  })

  it("of Infinity keeps the instance for the app's life", () => {
    vi.useFakeTimers()
    happened.mockClear()
    const Lasted = lastingFor(Infinity)
    const { rerender } = render(<Lasted />)
    // The component gone, the root kept (unmounting it lets everything go at once).
    rerender(null)
    vi.advanceTimersByTime(365 * DAY)
    expect(happened).not.toHaveBeenCalledWith("lasting closed")
  })

  it.each([-1, NaN])("of %d is refused, naming the service and its component", (after) => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const Lasted = lastingFor(after)
    expect(() => render(<Lasted />)).toThrow(
      /^\S+Lasting \(withComponentProviders\(LastedView\)\): disposeAfter is how long the instance outlives its component/u,
    )
  })
})
