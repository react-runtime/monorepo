// The npm side of a new public package, done once by a maintainer (`pnpm run npm:setup`). CI
// publishes every release with npm's trusted publishing, so no machine keeps an npm login; but npm
// lets a package trust CI only once the package exists. So for each public package npm does not
// have, this publishes a placeholder and has the package trust this repository's CI workflow, each
// asked for first; npm has the login and each step confirmed in the browser.
//
// `--status` only looks, without a login, and speaks only when something is left to do: the dev
// container runs it as a window attaches (devcontainer.json's postAttachCommand). It never fails.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createInterface } from "node:readline/promises"

const ROOT = path.join(import.meta.dirname, "..")
const REGISTRY = (process.env.npm_config_registry ?? "https://registry.npmjs.org").replace(
  /\/$/u,
  "",
)
/** The workflow that publishes, in .github/workflows. */
const WORKFLOW = "ci.yml"
/** The placeholder's version: below any release. */
const PLACEHOLDER = "0.0.0-setup.0"
/** The first npm with `npm trust --allow-publish`. */
const TRUST_NPM = "^11.15.0"

interface Manifest {
  readonly name: string
  readonly private?: boolean
  readonly license?: string
  readonly repository: { readonly url: string }
}
interface Package {
  readonly folder: string
  readonly manifest: Manifest
}
/** What npm has of a package: nothing, only the placeholder, a release, or it did not say. */
type State = "missing" | "placeholder" | "released" | "unknown"

const publicPackages = (): ReadonlyArray<Package> =>
  fs
    .readdirSync(path.join(ROOT, "packages"))
    .filter((folder) => fs.existsSync(path.join(ROOT, "packages", folder, "package.json")))
    .map((folder) => ({
      folder,
      manifest: JSON.parse(
        fs.readFileSync(path.join(ROOT, "packages", folder, "package.json"), "utf8"),
      ) as Manifest,
    }))
    .filter(({ manifest }) => manifest.private !== true)

const stateOf = async (name: string): Promise<State> => {
  try {
    const response = await fetch(`${REGISTRY}/${name.replace("/", "%2f")}`, {
      signal: AbortSignal.timeout(5000),
    })
    if (response.status === 404) return "missing"
    if (!response.ok) return "unknown"
    const { versions = {} } = (await response.json()) as { versions?: Record<string, unknown> }
    return Object.keys(versions).some((version) => version !== PLACEHOLDER)
      ? "released"
      : "placeholder"
  } catch {
    return "unknown"
  }
}

/** Runs a command in this terminal; whether it succeeded. */
const run = (command: string, args: ReadonlyArray<string>, cwd = os.tmpdir()): boolean =>
  spawnSync(command, args, { cwd, stdio: "inherit" }).status === 0

/** `owner/name` on GitHub, from the package's own repository field. */
const repositoryOf = ({ repository }: Manifest): string => {
  const found = /github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/u.exec(repository.url)?.[1]
  if (found === undefined) throw new Error(`no GitHub repository in ${repository.url}`)
  return found
}

const publishPlaceholder = ({ manifest }: Package): boolean => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "npm-setup-"))
  try {
    const { name, license, repository } = manifest
    const description = "A placeholder: the first release is on its way."
    fs.writeFileSync(
      path.join(folder, "package.json"),
      JSON.stringify({ name, version: PLACEHOLDER, description, license, repository }, null, 2),
    )
    fs.writeFileSync(path.join(folder, "README.md"), `# ${name}\n\n${description}\n`)
    return run("npm", ["publish", "--access", "public"], folder)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

/** Whether the workflow's release steps name the package's folder. */
const releasedByCI = (folder: string): boolean => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github", "workflows", WORKFLOW), "utf8")
  const lists = [...workflow.matchAll(/for pkg in ([^;\n]+)/gu)].map(([, list]) => list ?? "")
  return lists.length > 0 && lists.every((list) => list.trim().split(/\s+/u).includes(folder))
}

const packages = await Promise.all(
  publicPackages().map(async (one) => ({ ...one, state: await stateOf(one.manifest.name) })),
)
const missing = packages.filter(({ state }) => state === "missing" || state === "placeholder")

const status = (): void => {
  if (missing.length === 0) return
  for (const { manifest, state } of missing) {
    console.log(
      state === "missing"
        ? `${manifest.name} isn't on npm yet, so CI can't publish it.`
        : `${manifest.name} has only its placeholder on npm: CI's first release is still to come.`,
    )
  }
  console.log("Maintainers: pnpm run npm:setup (README, Releasing)")
}

const setup = async (): Promise<boolean> => {
  const unknown = packages.filter(({ state }) => state === "unknown")
  if (unknown.length > 0) {
    console.error(`npm did not answer for ${unknown.map((one) => one.manifest.name).join(", ")}.`)
    return false
  }
  if (missing.length === 0) {
    console.log("Every public package is on npm. CI publishes the releases: nothing to do.")
    return true
  }
  if (!process.stdin.isTTY) {
    console.error("Run this in a terminal: it asks before each step.")
    return false
  }
  const terminal = async (question: string): Promise<boolean> => {
    const lines = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await lines.question(`${question} (y/N) `)
    lines.close()
    return /^y(?:es)?$/iu.test(answer.trim())
  }
  if (spawnSync("npm", ["whoami"], { cwd: os.tmpdir(), stdio: "ignore" }).status !== 0) {
    console.log("npm needs a login (it lasts two hours).")
    if (!run("npm", ["login"])) return false
  }
  let done = true
  for (const one of missing) {
    const { name } = one.manifest
    const repository = repositoryOf(one.manifest)
    if (one.state === "missing") {
      if (!(await terminal(`Publish the placeholder ${name}@${PLACEHOLDER} to npm, publicly?`))) {
        done = false
        continue
      }
      if (!publishPlaceholder(one)) return false
    }
    const trust = ["trust", "github", name, "--repo", repository, "--file", WORKFLOW]
    if (await terminal(`Let ${repository}'s ${WORKFLOW} publish ${name}?`)) {
      const args = ["--yes", `npm@${TRUST_NPM}`, ...trust, "--allow-publish", "--yes"]
      if (!run("npx", args)) {
        console.error(`Not set up. If npm says it exists already, see README, Releasing.`)
        done = false
      }
    } else done = false
  }
  console.log(
    done
      ? "Done. Release from CI within two days: a trust setting not used by then expires."
      : "Not finished: run pnpm run npm:setup again for the rest.",
  )
  for (const { folder } of missing.filter((one) => !releasedByCI(one.folder))) {
    console.log(`Before that release: add ${folder} to the "for pkg in" lists in ${WORKFLOW}.`)
  }
  return done
}

if (process.argv.includes("--status")) status()
else if (!(await setup())) process.exitCode = 1
