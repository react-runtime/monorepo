import http from "node:http"
import https from "node:https"
import { Effect } from "effect"

import { getJson } from "./wait.ts"

/**
 * VS Code's ColorThemeKind as the word a page's server is told; null for a kind VS Code adds
 * later, which is not told at all.
 */
export function themeKind(kind: unknown): string | null {
  switch (kind) {
    case 1: {
      return "light"
    }
    case 2: {
      return "dark"
    }
    case 3: {
      return "high-contrast"
    }
    case 4: {
      return "high-contrast-light"
    }
    default: {
      return null
    }
  }
}

/**
 * One POST of `body` as JSON to `url`. Resolves to the answer's status code; rejects when the
 * server cannot be reached or does not answer within `timeoutMs`.
 */
export async function postJson(url: string, body: unknown, timeoutMs = 2000): Promise<number> {
  const { protocol } = new URL(url)
  const client = protocol === "https:" ? https : http
  const data = Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const request = client.request(
      url,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": data.length },
      },
      (response) => {
        response.resume()
        resolve(response.statusCode ?? 0)
      },
    )
    request.on("error", reject)
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`no answer within ${timeoutMs} ms`))
    })
    request.end(data)
  })
}

/** `key` of `value` when it is an object: a JSON answer's field, read without trusting it. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

/** Where followTold stands: the version the server last answered, and whether it has told. */
interface Told {
  readonly since: number | null
  readonly started: boolean
}

/**
 * Wait on the theme as a page's server holds it, at `address` (a GET answered with {"version",
 * "kind"}, `?since=N` once the version is not N or after a while unchanged), and call `tell` at the
 * server's first answer, the window starting, and again whenever it answers with no kind: a server
 * that restarted, which starts with none. A server that cannot be reached is waited on again after
 * `retryMs`, and so is one `tell` did not reach (it resolves false), rather than at once. It never
 * ends of itself: its fiber is interrupted to stop it (the extension's, when the window closes). A
 * `tell` that throws fails it.
 */
export function followTold(
  address: string,
  tell: () => boolean | Promise<boolean>,
  {
    get = getJson,
    retryMs = 5000,
    waitMs = 60_000,
  }: {
    /** The JSON answer at the address, or a promise of it (getJson's). */
    readonly get?: (url: string, timeoutMs: number) => unknown
    readonly retryMs?: number
    readonly waitMs?: number
  } = {},
): Effect.Effect<never> {
  const pause = Effect.sleep(retryMs)
  /** One ask of the server and what follows from its answer: where it then stands. */
  const step = ({ since, started }: Told): Effect.Effect<Told> =>
    Effect.gen(function* () {
      const answer: unknown = yield* Effect.promise(
        async () => await get(since === null ? address : `${address}?since=${since}`, waitMs),
      )
      const version = field(answer, "version")
      if (typeof version !== "number") {
        yield* pause
        return { since: null, started }
      }
      if (started && typeof field(answer, "kind") === "string") return { since: version, started }
      // What `tell` answers, awaited when it is a promise.
      const told = yield* Effect.promise(async () => {
        const answered = await tell()
        return answered
      })
      if (!told) yield* pause
      return { since: version, started: true }
    })
  // Each step's continuation is the next: the fiber's stack does not grow with the asks.
  const follow = (held: Told): Effect.Effect<never> => Effect.flatMap(step(held), follow)
  return follow({ since: null, started: false })
}
