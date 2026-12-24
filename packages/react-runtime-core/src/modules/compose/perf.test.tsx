import { cleanup, render } from "@testing-library/react"
import { Effect, pipe } from "effect"
import { useState, type ComponentType, type JSX } from "react"
import { afterEach, expect, test } from "vitest"
import { TestRoot } from "#/modules/testing"
import { Service } from "./Service.ts"
import { withComponentProviders } from "./withComponentProviders.tsx"

// What a composed component costs against a plain one: 300 siblings
// mounted, drawn again with the same props and with new ones, and unmounted, each the median of
// PERF_ROUNDS draws after two passes warming the code up. Development React in jsdom, so the
// ratios alone mean anything. Run on demand alone, as a time on a shared machine is no test's
// verdict: `PERF=1 npx vitest run src/modules/compose/perf.test.tsx` (PERF_COUNT siblings,
// PERF_ROUNDS rounds, PERF_ONLY one kind).

afterEach(cleanup)

const COUNT = Number(process.env.PERF_COUNT ?? 300)
const ROUNDS = Number(process.env.PERF_ROUNDS ?? 15)

/** One instance's service: nothing but a number. */
class Item extends Service<Item>()(
  "compose/Item",
  //
  Effect.sync(() => ({ n: 1 })),
) {}

/** What each sibling is handed. */
interface Props {
  readonly i: number
}

/** A plain component with a state of its own. */
function Plain({ i }: Props): JSX.Element {
  const [n] = useState(0)
  return <p>{i + n}</p>
}

/** A composed component whose view reads its service. */
function ReadingView({ i }: Props): JSX.Element {
  return <p>{i + Reading.useService(Item).n}</p>
}
const Reading = pipe(ReadingView, withComponentProviders(Item))

/** A composed component whose view reads nothing: its instance never made. */
function SilentView({ i }: Props): JSX.Element {
  return <p>{i}</p>
}
const Silent = pipe(SilentView, withComponentProviders(Item))

const KINDS: ReadonlyArray<readonly [string, ComponentType<Props>]> = [
  ["plain", Plain],
  ["silent", Silent],
  ["reading", Reading],
]

/** `COUNT` siblings of `Each`, handed `offset` more than their place. */
const siblings = (Each: ComponentType<Props>, offset: number): JSX.Element => (
  <TestRoot>
    {Array.from({ length: COUNT }, (_, i) => (
      <Each
        key={i}
        i={i + offset}
      />
    ))}
  </TestRoot>
)

/** What `f` made, and the milliseconds it took. */
const timed = <A,>(f: () => A): readonly [A, number] => {
  const start = performance.now()
  const made = f()
  return [made, performance.now() - start]
}

/** One round's mount, same props, new props and unmount, in milliseconds. */
const round = (Each: ComponentType<Props>): ReadonlyArray<number> => {
  const [view, mount] = timed(() => render(siblings(Each, 0)))
  const [, same] = timed(() => {
    view.rerender(siblings(Each, 0))
  })
  const [, changed] = timed(() => {
    view.rerender(siblings(Each, 1))
  })
  const [, unmount] = timed(() => {
    view.unmount()
  })
  return [mount, same, changed, unmount]
}

/** The median of `times`. */
const median = (times: ReadonlyArray<number>): number =>
  times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)] ?? NaN

/** `Each`'s medians over ROUNDS rounds, as a line. */
const measured = (label: string, Each: ComponentType<Props>): string => {
  const rounds = Array.from({ length: ROUNDS }, () => round(Each))
  const [mount, same, changed, unmount] = [0, 1, 2, 3].map((at) =>
    median(rounds.map((times) => times[at] ?? NaN)).toFixed(1),
  )
  return `${label.padEnd(8)} mount ${String(mount)} ms, same props ${String(same)} ms, new props ${String(changed)} ms, unmount ${String(unmount)} ms\n`
}

test.skipIf(process.env.PERF === undefined)(
  `${String(COUNT)} siblings, plain and composed`,
  () => {
    const only = process.env.PERF_ONLY
    const picked = KINDS.filter(([label]) => only === undefined || only === label)
    // Two passes warming the code up, then the one reported.
    const lines = [0, 1, 2].map(() => picked.map(([label, Each]) => measured(label, Each))).at(-1)
    process.stderr.write((lines ?? []).join(""))
    expect(lines).toHaveLength(picked.length)
  },
  600_000,
)
