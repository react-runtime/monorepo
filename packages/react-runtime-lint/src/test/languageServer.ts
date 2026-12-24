// A TypeScript 7 language server for the tests of a server already running: `tsc --lsp --stdio`,
// this process its LSP client, which hands out API sessions (`custom/initializeAPISession`) as an
// editor's extension would. The tests then point a run at a session's address.
import { spawn } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import url from "node:url"

/** TypeScript 7's executable, the one @typescript/native runs. */
const executable = async (): Promise<string> => {
  const require = createRequire(import.meta.url)
  const folder = path.dirname(require.resolve("@typescript/native/package.json"))
  const loaded: unknown = await import(
    url.pathToFileURL(path.join(folder, "lib", "getExePath.js")).href
  )
  const getExePath: unknown =
    typeof loaded === "object" && loaded !== null ? Reflect.get(loaded, "default") : undefined
  if (typeof getExePath !== "function") throw new TypeError("no getExePath in @typescript/native")
  const found: unknown = Reflect.apply(getExePath, undefined, [
    { fs, module: await import("node:module"), path, url },
  ])
  if (typeof found !== "string") throw new TypeError("getExePath answered no path")
  return found
}

/** A running language server. */
export interface LanguageServer {
  /** A new API session's address. */
  readonly session: () => Promise<string>
  /** Whether the server still runs. */
  readonly running: () => boolean
  readonly stop: () => void
}

/** `value`'s fields, none when it is no object. */
const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {}

/** A language server over the workspace at `cwd`, initialized. */
export const languageServer = async (cwd: string): Promise<LanguageServer> => {
  const server = spawn(await executable(), ["--lsp", "--stdio"], {
    cwd,
    stdio: ["pipe", "pipe", "ignore"],
  })
  let buffer = Buffer.alloc(0)
  let nextId = 0
  const pending = new Map<number, (message: Readonly<Record<string, unknown>>) => void>()
  const send = (message: object): void => {
    const text = JSON.stringify({ jsonrpc: "2.0", ...message })
    server.stdin.write(`Content-Length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`)
  }
  const request = async (method: string, params: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      nextId += 1
      pending.set(nextId, (message) => {
        if (message.error === undefined) resolve(message.result)
        else reject(new Error(`${method}: ${JSON.stringify(message.error)}`))
      })
      send({ id: nextId, method, params })
    })
  server.stdout.on("data", (data: Buffer) => {
    buffer = Buffer.concat([buffer, data])
    for (;;) {
      const head = buffer.indexOf("\r\n\r\n")
      if (head < 0) return
      const length = Number(
        /Content-Length: (\d+)/iu.exec(buffer.subarray(0, head).toString())?.[1],
      )
      if (buffer.length < head + 4 + length) return
      const message = fieldsOf(JSON.parse(buffer.subarray(head + 4, head + 4 + length).toString()))
      buffer = buffer.subarray(head + 4 + length)
      const { id, method } = message
      if (method === undefined) {
        if (typeof id !== "number") continue
        pending.get(id)?.(message)
        pending.delete(id)
        // A request of the server's (registerCapability, configuration), its id a number or a
        // string: answered empty.
      } else if (id !== undefined)
        send({ id, result: method === "workspace/configuration" ? [] : null })
    }
  })
  const root = url.pathToFileURL(cwd).href
  await request("initialize", {
    processId: process.pid,
    rootUri: root,
    workspaceFolders: [{ uri: root, name: path.basename(cwd) }],
    capabilities: {},
  })
  send({ method: "initialized", params: {} })
  return {
    session: async () => {
      const pipe = fieldsOf(await request("custom/initializeAPISession", {})).pipe
      if (typeof pipe !== "string") throw new TypeError("the server answered no session")
      return pipe
    },
    running: () => server.exitCode === null && server.signalCode === null,
    stop: () => {
      server.kill()
    },
  }
}
