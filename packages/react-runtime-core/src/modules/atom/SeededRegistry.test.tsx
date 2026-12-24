import { RegistryProvider, useAtomValue } from "@effect/atom-react"
import { act, cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Effect } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useReducer, type JSX } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { SeededRegistry } from "./SeededRegistry.tsx"
import { answered } from "./seeds.ts"

// SeededRegistry: a registry whose answered seeds hold while it is drawn, as effect-atom lets a
// seeded node nothing reads go at the registry's next task.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** An atom running an Effect, its start recorded. */
const recorded = () => {
  const started = vi.fn<() => void>()
  const atom = Atom.make(
    Effect.sync(() => {
      started()
      return started.mock.calls.length
    }),
  )
  return { started, atom }
}

/** `atom` answered with `value`. */
const answeredWith = (atom: Atom.Atom<AsyncResult.AsyncResult<number>>, value: number) => [
  answered(atom, AsyncResult.success(value)),
]

/** `atom` answered with 7. */
const sevenFor = (atom: Atom.Atom<AsyncResult.AsyncResult<number>>) => answeredWith(atom, 7)
/** Two seeds of one atom in one list, 7 and then 8. */
const sevenThenEight = (atom: Atom.Atom<AsyncResult.AsyncResult<number>>) => [
  ...answeredWith(atom, 7),
  ...answeredWith(atom, 8),
]

/** Past the registry's own scheduling of a release. */
const settled = async () =>
  new Promise((resolve) => {
    setTimeout(resolve, 10)
  })

/** `atom`'s value drawn only once the button is clicked: its first read a task or more later. */
function Late({
  atom,
  name,
}: {
  readonly atom: Atom.Atom<AsyncResult.AsyncResult<number>>
  readonly name?: string
}): JSX.Element {
  const [shown, show] = useReducer(() => true, false)
  return (
    <>
      <button
        type="button"
        onClick={show}
      >
        {name === undefined ? "show" : `show ${name}`}
      </button>
      {shown ? <Shown atom={atom} /> : null}
    </>
  )
}

/** `atom`'s value, or its state while it has none. */
function Shown({
  atom,
}: {
  readonly atom: Atom.Atom<AsyncResult.AsyncResult<number>>
}): JSX.Element {
  const read = useAtomValue(atom)
  return <p>{AsyncResult.isSuccess(read) ? `value ${String(read.value)}` : read._tag}</p>
}

describe(SeededRegistry, () => {
  it("holds an answered seed until it is first read, however late", async () => {
    const { started, atom } = recorded()
    render(
      <SeededRegistry initialValues={sevenFor(atom)}>
        <Late atom={atom} />
      </SeededRegistry>,
    )
    await act(settled)
    await act(settled)
    await userEvent.setup().click(screen.getByRole("button", { name: "show" }))
    expect(screen.getByRole("paragraph")).toHaveTextContent("value 7")
    expect(started).not.toHaveBeenCalled()
  })

  // A seed added on a rerender: seeded as the first render's are, its read not run.
  it("seeds one added on a rerender, its first run skipped, and holds it until it is first read", async () => {
    const first = recorded()
    const added = recorded()
    const page = (seeds: ReturnType<typeof sevenFor>) => (
      <SeededRegistry initialValues={seeds}>
        <Late
          atom={added.atom}
          name="added"
        />
      </SeededRegistry>
    )
    const { rerender } = render(page(sevenFor(first.atom)))
    rerender(page([...sevenFor(first.atom), ...sevenFor(added.atom)]))
    await act(settled)
    await act(settled)
    expect(added.started).not.toHaveBeenCalled()
    await userEvent.setup().click(screen.getByRole("button", { name: "show added" }))
    expect(screen.getByRole("paragraph")).toHaveTextContent("value 7")
    expect(added.started).not.toHaveBeenCalled()
  })

  it("applies a seed once: a later value for a seeded atom changes nothing", async () => {
    const { started, atom } = recorded()
    const page = (value: number) => (
      <SeededRegistry initialValues={answeredWith(atom, value)}>
        <Shown atom={atom} />
      </SeededRegistry>
    )
    const { rerender } = render(page(7))
    rerender(page(8))
    await act(settled)
    expect(screen.getByRole("paragraph")).toHaveTextContent("value 7")
    expect(started).not.toHaveBeenCalled()
  })

  // Within one list the last seed of an atom wins, as RegistryProvider's (a test seeding an app's
  // defaults, then its own value for one of them).
  it("seeds the last of one list's seeds of an atom, as RegistryProvider does", () => {
    const { started, atom } = recorded()
    render(
      <SeededRegistry initialValues={sevenThenEight(atom)}>
        <Shown atom={atom} />
      </SeededRegistry>,
    )
    expect(screen.getByRole("paragraph")).toHaveTextContent("value 8")
    expect(started).not.toHaveBeenCalled()
  })

  it("refuses a seed added once the registry has read its atom: its first run has run", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    const { atom } = recorded()
    const page = (seeds: ReturnType<typeof sevenFor>) => (
      <SeededRegistry initialValues={seeds}>
        <Shown atom={atom} />
      </SeededRegistry>
    )
    const { rerender } = render(page([]))
    expect(() => {
      rerender(page(sevenFor(atom)))
    }).toThrow(/^SeededRegistry: a seed of an unnamed atom came after the registry had read it/u)
  })

  // Why it is there: effect-atom lets an unread seed go at the registry's next task.
  it("is needed: RegistryProvider's seed is gone by a later first read, which runs the atom", async () => {
    const { started, atom } = recorded()
    render(
      <RegistryProvider initialValues={sevenFor(atom)}>
        <Late atom={atom} />
      </RegistryProvider>,
    )
    await act(settled)
    await act(settled)
    await userEvent.setup().click(screen.getByRole("button", { name: "show" }))
    expect(started).toHaveBeenCalledExactlyOnceWith()
  })
})
