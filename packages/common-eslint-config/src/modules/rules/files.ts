// The files a layer judges by default, as ESLint's `files` globs from a package's folder: every
// source file, and the TypeScript ones (index.ts exports them too).

/**
 * `value` frozen, typed as it is: ESLint's config types ask for mutable arrays (a `files` list),
 * though ESLint only reads a config (index.ts's frozen, for the state rule).
 */
function frozen<T extends object>(value: T): T {
  return Object.freeze(value)
}

export const SOURCES = frozen(["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"])
export const TYPESCRIPT = frozen(["**/*.{ts,mts,cts,tsx}"])
