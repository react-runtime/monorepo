import http, { type IncomingMessage } from "node:http"
import https from "node:https"
import { text } from "node:stream/consumers"

/** The client for `url`'s scheme. */
function clientFor(url: string): typeof http | typeof https {
  const { protocol } = new URL(url)
  return protocol === "https:" ? https : http
}

/** One GET of `url`; true when the server answers 200 within `timeoutMs`. */
export async function answers(url: string, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    const request = clientFor(url).get(url, (response) => {
      response.resume()
      resolve(response.statusCode === 200)
    })
    request.on("error", () => {
      resolve(false)
    })
    request.setTimeout(timeoutMs, () => {
      request.destroy()
      resolve(false)
    })
  })
}

/**
 * Poll until `url` answers. The server may start with the container, but the window can
 * finish starting first.
 */
export async function waitForServer(
  url: string,
  {
    attempts = 240,
    intervalMs = 500,
    probe = answers,
  }: {
    readonly attempts?: number
    readonly intervalMs?: number
    readonly probe?: (url: string) => boolean | Promise<boolean>
  } = {},
): Promise<boolean> {
  return poll(url, attempts, intervalMs, probe)
}

/** waitForServer's asks, one at a time with a wait after each, `attempts` of them at most. */
async function poll(
  url: string,
  attempts: number,
  intervalMs: number,
  probe: (url: string) => boolean | Promise<boolean>,
): Promise<boolean> {
  if (attempts <= 0) return false
  if (await probe(url)) return true
  await new Promise((resolve) => {
    setTimeout(resolve, intervalMs)
  })
  return poll(url, attempts - 1, intervalMs, probe)
}

/**
 * One GET of `url` and its JSON answer; null when the server cannot be reached, answers
 * anything but 200 or JSON, or does not answer within `timeoutMs`.
 */
export async function getJson(url: string, timeoutMs = 1000): Promise<unknown> {
  return new Promise((resolve) => {
    const request = clientFor(url).get(url, (response) => {
      void jsonOf(response).then(resolve)
    })
    request.on("error", () => {
      resolve(null)
    })
    request.setTimeout(timeoutMs, () => {
      request.destroy()
      resolve(null)
    })
  })
}

/** A response's JSON when it answers 200; null for any other answer, or one that is not JSON. */
async function jsonOf(response: IncomingMessage): Promise<unknown> {
  try {
    const body = await text(response)
    return response.statusCode === 200 ? JSON.parse(body) : null
  } catch {
    return null
  }
}
