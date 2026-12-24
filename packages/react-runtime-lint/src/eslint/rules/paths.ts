// Paths as the rules compare them: with forward slashes, from the project's folder, against globs
// (atom-chain-depth's and no-root-services-in-pipes' `singletons`).

/**
 * The root services' files unless named: domain state (atom-service-depth,
 * no-root-services-in-pipes).
 */
export const SINGLETONS: ReadonlyArray<string> = Object.freeze(["src/services/**"])

/**
 * A path with forward slashes, as TypeScript's program gives them (ESLint's on Windows has others).
 */
export const slashed = (file: string): string => file.replaceAll("\\", "/")

/** A file's path from a folder, with forward slashes; as it is when outside it. */
export const relativeTo = (folder: string, file: string): string => {
  const base = `${slashed(folder).replace(/\/$/u, "")}/`
  const path = slashed(file)
  return path.startsWith(base) ? path.slice(base.length) : path
}

/** A glob as a regular expression over a path with forward slashes: `**`, `*` and `?`. */
export const globPattern = (glob: string): RegExp =>
  new RegExp(
    `^${glob
      .split(/(?<token>\*\*\/?|\*|\?)/u)
      .map((part) => {
        if (part === "**/") return "(?:.*/)?"
        if (part === "**") return ".*"
        if (part === "*") return "[^/]*"
        if (part === "?") return "[^/]"
        return part.replaceAll(/[$()+.[\\\]^{|}]/gu, String.raw`\$&`)
      })
      .join("")}$`,
    "u",
  )
