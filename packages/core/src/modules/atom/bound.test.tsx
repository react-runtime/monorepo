import { RegistryProvider, useAtomSet } from "@effect/atom-react"
import { cleanup, render, screen } from "@testing-library/react"
import { userEvent } from "@testing-library/user-event"
import { Atom } from "effect/reactivity"
import type { JSX } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { useBound, type Bound } from "./bound.ts"

// useBound: a prop a component takes as a value or as an atom it reads itself (as MobX hands an
// observer component a function it calls in its own render). Handed an atom, the component reading
// it is drawn again when it changes, and what handed it over is not.

afterEach(cleanup)

/** Calls of each component's render, by name, with the prop it was handed. */
const drawn = vi.fn<(name: string, prop?: unknown) => void>()

/** Text that may be an atom it reads itself. */
function Label({ of }: { readonly of: Bound<string> }): JSX.Element {
  drawn("Label", of)
  return <span>{useBound(of)}</span>
}

/** Another reader, a sibling of Label. */
function Other({ of }: { readonly of: Bound<string> }): JSX.Element {
  drawn("Other", of)
  return <span>{useBound(of)}</span>
}

/** A view that hands its Label an atom and reads nothing itself, with a button changing the atom. */
function Holder({
  text,
  change,
}: {
  readonly text: Atom.Atom<string>
  readonly change: Atom.Writable<unknown, unknown>
}): JSX.Element {
  drawn("Holder")
  const onClick = useAtomSet(change)
  return (
    <>
      <Label of={text} />
      <button
        type="button"
        onClick={onClick}
      >
        change
      </button>
    </>
  )
}

/** Two readers side by side, each handed its own atom, and a button changing the first's. */
function Siblings({
  text,
  other,
  change,
}: {
  readonly text: Atom.Atom<string>
  readonly other: Atom.Atom<string>
  readonly change: Atom.Writable<unknown, unknown>
}): JSX.Element {
  drawn("Siblings")
  const onClick = useAtomSet(change)
  return (
    <>
      <Label of={text} />
      <Other of={other} />
      <button
        type="button"
        onClick={onClick}
      >
        change
      </button>
    </>
  )
}

/** How many times `name` was drawn. */
const draws = (name: string) => drawn.mock.calls.filter(([one]) => one === name).length

describe(useBound, () => {
  it("draws again the component reading an atom, not the one that handed it over", async () => {
    drawn.mockClear()
    const user = userEvent.setup()
    const text = Atom.make("before")
    const change = Atom.fnSync((_: unknown, get) => {
      get.set(text, "after")
    })
    render(
      <RegistryProvider>
        <Holder
          text={text}
          change={change}
        />
      </RegistryProvider>,
    )
    expect(screen.getByText("before")).toBeVisible()
    await user.click(screen.getByRole("button", { name: "change" }))
    expect(screen.getByText("after")).toBeVisible()
    expect(draws("Holder")).toBe(1)
    expect(draws("Label")).toBe(2)
  })

  // * The reader is drawn again by its own subscription, not by a prop that changed:
  // * it is handed the very same atom at both draws, and a sibling handed another atom, which did
  // * not change, is not drawn again at all.
  it("draws a reader again with the same props, and no sibling reading another atom", async () => {
    drawn.mockClear()
    const user = userEvent.setup()
    const text = Atom.make("before")
    const other = Atom.make("unchanged")
    const change = Atom.fnSync((_: unknown, get) => {
      get.set(text, "after")
    })
    render(
      <RegistryProvider>
        <Siblings
          text={text}
          other={other}
          change={change}
        />
      </RegistryProvider>,
    )
    await user.click(screen.getByRole("button", { name: "change" }))
    expect(screen.getByText("after")).toBeVisible()
    expect(draws("Siblings")).toBe(1)
    expect(draws("Other")).toBe(1)
    const labels = drawn.mock.calls.filter(([name]) => name === "Label")
    expect(labels).toHaveLength(2)
    expect(labels[1]?.[1]).toBe(labels[0]?.[1])
  })

  it("hands a value through as it is, in a registry of none's own", () => {
    render(<Label of="plain" />)
    expect(screen.getByText("plain")).toBeVisible()
  })

  it("follows a prop switching between a value and an atom", () => {
    const text = Atom.make("from the atom")
    const { rerender } = render(
      <RegistryProvider>
        <Label of="plain" />
      </RegistryProvider>,
    )
    rerender(
      <RegistryProvider>
        <Label of={text} />
      </RegistryProvider>,
    )
    expect(screen.getByText("from the atom")).toBeVisible()
    rerender(
      <RegistryProvider>
        <Label of="plain again" />
      </RegistryProvider>,
    )
    expect(screen.getByText("plain again")).toBeVisible()
  })
})
