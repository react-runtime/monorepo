// TypeScript 7 as the workspace runs it: every `tsc` (the root's postinstall patches Effect's build
// in, `effect-tsgo patch --typescript`) and the editor's language server (bin/editor.mts).
//
// TypeScript 7, the compiler in Go, type-checks and emits; TypeScript 6 stays the workspace's
// `typescript` for what needs its JavaScript API, which 7 has none of: the editor's language
// service and its Effect plugin, Vite's plugins. @effect/tsgo's build reports the Effect language
// service's diagnostics of a project taking its plugin (effect.json) in the same pass.
//
// Its version is @effect/tsgo's default, named nowhere here, so it follows each @effect/tsgo
// upgrade (7.1.2 on @effect/tsgo 0.79).
//
// It finds `@effect/tsgo` from the package it runs in, not from this one, which does not depend
// on it: in the workspace the root's devDependencies hold it.
import { createRequire } from "node:module"
import path from "node:path"

/** Resolves a package as the package this runs in would: its own, else the workspace root's. */
export const fromCaller = createRequire(path.join(process.cwd(), "package.json"))

/**
 * TypeScript 7's executable itself, @effect/tsgo's default build: in its platform package
 * (`@effect/tsgo-<platform>-<arch>`, an optional dependency of @effect/tsgo), `lib/tsc`, its
 * standard library's files beside it. What the editor runs as its language server.
 */
export const executable = (): string => {
  const platform = `@effect/tsgo-${process.platform}-${process.arch}`
  const fromEffectTsgo = createRequire(fromCaller.resolve("@effect/tsgo/package.json"))
  return path.join(
    path.dirname(fromEffectTsgo.resolve(`${platform}/package.json`)),
    "lib",
    process.platform === "win32" ? "tsc.exe" : "tsc",
  )
}
