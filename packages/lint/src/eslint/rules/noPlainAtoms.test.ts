// @vitest-environment node
import { Linter } from "eslint"
import { parser } from "typescript-eslint"
import { describe, expect, it } from "vitest"
import { composition } from "./plugin.ts"

/** What every case imports and declares, so the files parse and name what they call. */
const HEAD = [
  'import { Effect, SubscriptionRef } from "effect"',
  'import { Atom } from "effect/reactivity"',
  'import * as AtomModule from "effect/reactivity/Atom"',
  'import { family, keepAlive } from "effect/reactivity/Atom"',
  "declare const Service: <A>() => (key: string, make: unknown) => new () => A",
  "declare const Factory: <A>() => (key: string, make: unknown) => new () => A",
  "declare const ScopedRuntime: Effect.Effect<Record<string, (a: unknown) => unknown>>",
]

/** no-plain-atoms' findings in `lines`, by line, and the name each reports. */
const findings = (lines: ReadonlyArray<string>, config = composition()) => {
  const linter = new Linter()
  return linter
    .verify(
      [...HEAD, ...lines].join("\n"),
      [
        { files: ["**/*.ts"], languageOptions: { parser } },
        { ...config, files: ["**/*.ts"] },
      ],
      "case.ts",
    )
    .filter((message) => message.ruleId === "react-runtime/no-plain-atoms")
    .map(
      (message) =>
        `${String(message.line - HEAD.length)} ${message.message.split(" ", 1)[0] ?? ""}`,
    )
}

describe("no-plain-atoms", () => {
  it("refuses every Atom constructor in a service's make, however Atom is imported", () => {
    expect(
      findings([
        'export class Picker extends Service<Picker>()("Picker",',
        "  Effect.gen(function* () {",
        '    const picked = Atom.make("none")',
        "    const label = Atom.make((get) => get(picked))",
        "    const pick = Atom.fnSync((name: string, get) => get.set(picked, name))",
        "    const byKey = family((key: string) => AtomModule.make(key))",
        '    const later = Atom.debounce(picked, "200 millis")',
        "    return { picked, label, pick, byKey, later }",
        "  }),",
        ") {}",
      ]),
    ).toStrictEqual([
      "3 Atom.make",
      "4 Atom.make",
      "5 Atom.fnSync",
      "6 Atom.family",
      "6 Atom.make",
      "7 Atom.debounce",
    ])
  })

  it("refuses Atom's decorators and runtimes there too, its readers and writers allowed", () => {
    expect(
      findings([
        'export class Picker extends Service<Picker>()("Picker",',
        "  Effect.gen(function* () {",
        "    const runtime = yield* ScopedRuntime",
        '    const picked = yield* runtime.make("none")',
        '    const labelled = Atom.withLabel(picked, "picked")',
        "    const inner = Atom.context({})",
        "    const read = Atom.get(picked)",
        '    Atom.set(picked, "none")',
        "    return { picked, labelled, inner, read, reset: Atom.Reset }",
        "  }),",
        ") {}",
      ]),
    ).toStrictEqual(["5 Atom.withLabel", "6 Atom.context"])
  })

  // One factory making every service (ScopedRuntime is available in every provider, bound to the
  // service's lifecycle): a service provided for the app makes its atoms through its runtime too.
  it("leaves the runtime's atoms and code outside a make alone, refusing a plain atom in any service", () => {
    expect(
      findings([
        'export class Picker extends Service<Picker>()("Picker",',
        "  Effect.gen(function* () {",
        "    const runtime = yield* ScopedRuntime",
        '    const picked = yield* runtime.subscriptionRef(SubscriptionRef.make("none"))',
        '    return { picked: yield* runtime.withLabel(picked, "picked"), reset: Atom.Reset }',
        "  }),",
        ") {}",
        'export class Shared extends Service<Shared>()("Shared", Effect.sync(() => ({ a: Atom.make(1) }))) {}',
        "export const outside = Atom.make(2)",
      ]),
    ).toStrictEqual(["8 Atom.make"])
  })

  // keepAlive and setIdleTTL type-check and run on any atom, so the rule refuses them in a make.
  it("refuses keepAlive and setIdleTTL in any service's make, called or handed on, and leaves them alone outside one", () => {
    expect(
      findings([
        'export class Picker extends Service<Picker>()("Picker",',
        "  Effect.gen(function* () {",
        "    const runtime = yield* ScopedRuntime",
        '    const picked = yield* runtime.make("none")',
        "    const kept = picked.pipe(Atom.keepAlive)",
        '    const lingering = AtomModule.setIdleTTL(picked, "1 minute")',
        "    return { kept, lingering }",
        "  }),",
        ") {}",
        'export class Shared extends Service<Shared>()("Shared", Effect.sync(() => ({ a: Atom.keepAlive(Atom.make(1)), b: [Atom.make(2)].map(keepAlive) }))) {}',
        "export const outside = Atom.keepAlive(Atom.make(2)).pipe(keepAlive)",
      ]),
    ).toStrictEqual([
      "5 Atom.keepAlive",
      "6 Atom.setIdleTTL",
      "10 Atom.keepAlive",
      "10 Atom.make",
      "10 Atom.make",
      "10 Atom.keepAlive",
    ])
  })

  it("leaves a local name Atom alone, and takes the factories' names as an option", () => {
    expect(
      findings(
        [
          "declare const Local: { make: (a: unknown) => unknown }",
          'export class Picker extends Service<Picker>()("Picker",',
          "  Effect.sync(() => { const Atom = Local; return { a: Atom.make(1) } }),",
          ") {}",
          'export class Mine extends Factory<Mine>()("Mine", Effect.sync(() => ({ a: Atom.make(1) }))) {}',
        ],
        composition({ factories: ["Service", "Factory"] }),
      ),
    ).toStrictEqual(["5 Atom.make"])
  })
})
