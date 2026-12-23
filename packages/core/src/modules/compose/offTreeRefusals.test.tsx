import { cleanup, render, screen } from "@testing-library/react"
import { Effect, pipe } from "effect"
import type { JSX } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { standalone, TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import { withComponentProviders, withOffTreeComponent } from "./withComponentProviders.tsx"

// What a story's pipe names off-tree (withOffTreeComponent) is drawn by its standalone() alone,
// and each service it reads from above by one of them. A story names them outermost first, so the
// order named says which stands above: two providing one service are taken, as in the app.

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** A component's service another reads from above. */
class Shelf extends Service<Shelf>()(
  "compose/Shelf",
  //
  Effect.succeed({ shelf: "oak" }),
) {}

/** A component's service reading Shelf from above. */
class Book extends Service<Book>()(
  "compose/Book",
  //
  Effect.map(Shelf, (shelf) => ({ on: shelf.shelf })),
) {}

/** A component's service reading nothing. */
class Lamp extends Service<Lamp>()(
  "compose/Lamp",
  //
  Effect.succeed({ lamp: "on" }),
) {}

function CaseView(): JSX.Element {
  return <p>case</p>
}
/** Provides Shelf. */
const Case = pipe(CaseView, withComponentProviders(Shelf))

function CupboardView(): JSX.Element {
  return <p>cupboard</p>
}
/** Provides Shelf too. */
const Cupboard = pipe(CupboardView, withComponentProviders(Shelf))

function ReaderView(): JSX.Element {
  return <p>{`book on ${Reader.useService(Book).on}`}</p>
}
/** Reads Shelf from above. */
const Reader = pipe(ReaderView, withComponentProviders(Book))

function LitView(): JSX.Element {
  return <p>{`lamp ${Lit.useService(Lamp).lamp}`}</p>
}
/** Reads nothing from above. */
const Lit = pipe(LitView, withComponentProviders(Lamp))

/** What `draw` threw, its message: none when it threw nothing. */
const thrownBy = (draw: () => unknown): string => {
  try {
    draw()
    return ""
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

describe(withOffTreeComponent, () => {
  it("refuses a pipe with no standalone(), its reader's build saying to close it", () => {
    // React reports the failure on the console as well as throwing it.
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // eslint-disable-next-line react-runtime/composition-order -- the pipe refused at run time: no standalone() closes it
    const Unclosed = pipe(Reader, withOffTreeComponent(Case))
    const thrown = thrownBy(() => render(<Unclosed />, { wrapper: TestRoot }))
    expect(thrown).toMatch(
      /its pipe names Case off-tree \(withOffTreeComponent\), which only a story's standalone\(\) draws above it: close the pipe with standalone\(\)/u,
    )
    expect(thrown).not.toMatch(/name it off-tree, withOffTreeComponent\(/u)
  })

  it("refuses a pipe with no standalone() whose component reads nothing from above", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined)
    // eslint-disable-next-line react-runtime/composition-order -- the pipe refused at run time: no standalone() closes it
    const Unclosed = pipe(Lit, withOffTreeComponent(Case))
    expect(() => render(<Unclosed />, { wrapper: TestRoot })).toThrow(
      /withOffTreeComponent\(Case\) names Case off-tree for a story, .* only standalone\(\) draws Case above it\. Close the pipe with standalone\(\)/u,
    )
  })

  it("draws as before with standalone()", () => {
    const Closed = pipe(Reader, withOffTreeComponent(Case), standalone())
    render(<Closed />)
    expect(screen.getByText("book on oak")).toBeDefined()
    const Plain = pipe(Lit, withOffTreeComponent(Case), standalone())
    render(<Plain />)
    expect(screen.getByText("lamp on")).toBeDefined()
  })

  it("stands two components named off-tree that provide one service one inside the other, as named", () => {
    // The cupboard, named later, stands inside the case: the book reads the cupboard's shelf, as it
    // would drawn so in the app.
    const Doubled = pipe(
      Reader,
      withOffTreeComponent(Case),
      withOffTreeComponent(Cupboard),
      standalone(),
    )
    render(<Doubled />)
    expect(screen.getByText("book on oak")).toBeDefined()
  })
})
