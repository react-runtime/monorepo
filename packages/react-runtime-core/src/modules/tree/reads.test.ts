import { Context } from "effect"
import { describe, expect, it } from "vitest"
import { subscribeOnRead } from "./reads.ts"

// What subscribeOnRead changes on a service class: its evaluation, and its `use` and
// `useSync` when they are Effect's own; a library's own `use` is left as it is.

/** A library's own `use`, not Effect's. */
const own = (): string => "own"

describe(subscribeOnRead, () => {
  it("replaces Effect's own use and useSync, once", () => {
    class Plain extends Context.Service<Plain, { readonly n: number }>()(
      "@react-runtime/core/tree/reads.test/Plain",
    ) {}
    const effects = [Reflect.get(Plain, "use"), Reflect.get(Plain, "useSync")]
    subscribeOnRead(Plain)
    const replaced = [Reflect.get(Plain, "use"), Reflect.get(Plain, "useSync")]
    expect(replaced[0]).not.toBe(effects[0])
    expect(replaced[1]).not.toBe(effects[1])
    subscribeOnRead(Plain)
    expect([Reflect.get(Plain, "use"), Reflect.get(Plain, "useSync")]).toStrictEqual(replaced)
  })

  it("leaves a use of a library's own as it is", () => {
    class Library extends Context.Service<Library, { readonly n: number }>()(
      "@react-runtime/core/tree/reads.test/Library",
    ) {}
    Reflect.defineProperty(Library, "use", { value: own })
    subscribeOnRead(Library)
    expect(Reflect.get(Library, "use")).toBe(own)
  })
})
