// API sessions on the editor's TypeScript 7 server for VS Code's ESLint server: POST
// 127.0.0.1:8893/session `{ folder }` answers `{ pipe }`, a fresh session (TypeScript 7's
// `initializeAPIConnection`) on the server the TypeScript 7 extension runs, for a folder of this
// window's workspace. A session's socket serves one client and goes once it disconnects, so each
// ESLint backend asks for its own (@react-runtime/common-eslint-config's eslintLink.ts, its bridge). Only
// this machine's clients are answered, as the extensions' MCP servers answer (common-mcp): no
// browser (an Origin refused) and the loopback Host alone.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import path from "node:path"
import { text } from "node:stream/consumers"

/** The port, beside the local extensions' MCP servers (devcontainer.json's never-forwarded ports). */
export const SESSIONS_PORT = 8893

/** What the server needs: its TypeScript 7 server, once started, and the workspace's folders. */
export interface Sessions {
  /** A fresh API session's socket on the editor's TypeScript 7 server; none before it started. */
  readonly open: (() => Promise<string>) | undefined
  /** The window's workspace folders. */
  readonly roots: ReadonlyArray<string>
}

/** Where what goes wrong is told. */
export interface Log {
  readonly info: (message: string) => void
  readonly warn: (message: string) => void
}

/** A request refused, with its status and why, unless it comes from this machine's own client. */
export const refusal = (
  req: Pick<IncomingMessage, "headers">,
  port: number,
): readonly [status: number, why: string] | null => {
  if ((req.headers.origin ?? "") !== "") return [403, "requests from browsers are refused"]
  const host = (req.headers.host ?? "").toLowerCase()
  return host === `127.0.0.1:${String(port)}` || host === `localhost:${String(port)}`
    ? null
    : [403, "unexpected Host"]
}

/** Whether `folder` is one of `roots` or inside one. */
export const inWorkspace = (folder: string, roots: ReadonlyArray<string>): boolean =>
  roots.some((root) => folder === root || folder.startsWith(`${root}${path.sep}`))

/** The folder a request's body names, if it names one. */
const folderOf = (body: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(body)
    const folder: unknown =
      typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "folder") : undefined
    return typeof folder === "string" ? folder : undefined
  } catch {
    return undefined
  }
}

/** The node:http handler for POST /session on `port`, with `sessions()` as they stand. */
export const handler =
  (sessions: () => Sessions, port: number, log: Log) =>
  async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, body: object): void => {
      res.writeHead(status, { "Content-Type": "application/json" })
      res.end(JSON.stringify(body))
    }
    const refused = refusal(req, port)
    if (refused !== null) {
      send(refused[0], { error: refused[1] })
      return
    }
    if ((req.url ?? "").split("?", 1)[0] !== "/session" || req.method !== "POST") {
      send(404, { error: "POST /session alone" })
      return
    }
    const folder = folderOf(await text(req))
    const { open, roots } = sessions()
    if (folder === undefined || !inWorkspace(folder, roots)) {
      send(400, { error: `${folder ?? "no folder"} is not in this window's workspace` })
      return
    }
    if (open === undefined) {
      send(503, { error: "the TypeScript 7 server has not started in this window" })
      return
    }
    try {
      const pipe = await open()
      log.info(`ESLint's session for ${folder} on ${pipe}`)
      send(200, { pipe })
    } catch (error) {
      send(503, { error: `no session opened: ${String(error)}` })
    }
  }

/** Serves sessions on 127.0.0.1:`port`; what to dispose of as the extension stops. */
export const serveSessions = (
  sessions: () => Sessions,
  log: Log,
  port = SESSIONS_PORT,
): { readonly dispose: () => void } => {
  const handle = handler(sessions, port, log)
  const server = createServer((req, res) => {
    void handle(req, res)
  })
  server.on("error", (error: NodeJS.ErrnoException) => {
    log.warn(
      error.code === "EADDRINUSE"
        ? `port ${String(port)} is taken (another window serves it): ESLint gets no session here`
        : `the session server failed: ${error.message}`,
    )
  })
  server.listen(port, "127.0.0.1", () => {
    log.info(`handing ESLint sessions on http://127.0.0.1:${String(port)}/session`)
  })
  return {
    dispose: () => {
      server.close()
    },
  }
}
