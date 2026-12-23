// How a run reaches TypeScript 7, its backend, one of three:
// - a fresh server, the default: `new API({ cwd })` starts a TypeScript 7 server (`tsc --api`)
//   of the run's own, and closing the run stops it;
// - `server`, the address of a TypeScript 7 server already running: a Unix socket's path or a
//   Windows named pipe, as a language server's `custom/initializeAPISession` answers it. The run
//   opens its own API session there and closes that session when done; it never starts or stops
//   the server. TypeScript 7 takes one connection on such an address, so its owner hands out one
//   for each run;
// - `connect`, a function answering an API connected to a server of the caller's. The run
//   disposes the snapshots it took and leaves the connection open: it is the caller's.
// On a server of someone else's (`server`, `connect`) every snapshot asks for fresh programs
// (`ensurePrograms`), and file changes are the owner's to tell the server of (TypeScript 7.1's
// language server watches no files on Linux without an editor): the run sends no notices itself.
// A server that cannot be reached falls back to a fresh one with one warning line, unless
// `serverRequired`, which fails the run instead.
import { API, type FileNotifications, type Snapshot } from "@typescript/native/async"

/** The environment variable naming a running server's address, for the command line and ESLint. */
export const SERVER_VARIABLE = "REACT_RUNTIME_LINT_SERVER"

/** An API connected to a server of the caller's. */
export type Connect = () => Promise<API<boolean>>

/** Which backend a run uses: a fresh server unset. */
export interface BackendOptions {
  /** A running TypeScript 7 server's address: a socket's path or a Windows named pipe. */
  readonly server?: string | undefined
  /** An API connected to a server of the caller's; `server` is left unread with it. */
  readonly connect?: Connect | undefined
  /** Whether a server that cannot be reached fails the run, rather than falling back. */
  readonly serverRequired?: boolean | undefined
  /** Where the fallback's warning goes; standard error unset. */
  readonly warn?: ((line: string) => void) | undefined
}

/** A run's connection to TypeScript 7. */
export interface Connection {
  /** The backend in use: `fresh` after a fallback too. */
  readonly kind: "fresh" | "server" | "connect"
  readonly api: API<boolean>
  /**
   * A snapshot holding `configs`' projects, their programs built. On a fresh server `notices`
   * tells it what changed on disk since its last snapshot; elsewhere they are the owner's, and
   * left out.
   */
  readonly snapshot: (
    configs: ReadonlyArray<string>,
    notices?: FileNotifications,
  ) => Promise<Snapshot>
  /** Ends the run's part: a fresh server stopped, a session closed, snapshots disposed. */
  readonly close: () => Promise<void>
}

/** What a server not of the run's own refuses when it is no language server's session. */
const NOT_LANGUAGE_SERVER = /requires an LSP-connected API session/u

/** A fresh server of the run's own, its programs read from disk. */
const fresh = (cwd: string): Connection => {
  const api = new API({ cwd })
  return {
    kind: "fresh",
    api,
    snapshot: async (configs, notices) =>
      api.createSnapshot({
        openProjects: [...configs],
        ...(notices !== undefined && { fileNotifications: notices }),
        ensurePrograms: true,
      }),
    close: async () => api.close(),
  }
}

/**
 * A connection over `api`, a session on a server of someone else's: the language server's current
 * snapshot, with fresh programs, or a snapshot of the session's own on a server that is no
 * language server's. A snapshot the server answers again unchanged is the one held.
 */
const borrowed = (
  kind: "server" | "connect",
  api: API<boolean>,
  end: () => Promise<void>,
): Connection => {
  let held: Snapshot | undefined
  let languageServer = true
  const taken = async (configs: ReadonlyArray<string>): Promise<Snapshot> => {
    const asked = { openProjects: [...configs], ensurePrograms: true } as const
    if (!languageServer) return api.createSnapshot(asked)
    try {
      return await api.getCurrentLanguageServerSnapshot(asked)
    } catch (error) {
      if (!(error instanceof Error && NOT_LANGUAGE_SERVER.test(error.message))) throw error
      languageServer = false
      return api.createSnapshot(asked)
    }
  }
  return {
    kind,
    api,
    snapshot: async (configs) => {
      const snapshot = await taken(configs)
      if (held?.id === snapshot.id) {
        await snapshot.dispose()
        return held
      }
      await held?.dispose().catch(() => undefined)
      held = snapshot
      return snapshot
    },
    close: async () => {
      await held?.dispose().catch(() => undefined)
      held = undefined
      await end()
    },
  }
}

/** Why `error` happened, in a line. */
const reason = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? ""

/**
 * A run's connection, for the package at `cwd`: a fresh server unless `server` or `connect` names
 * one, falling back to a fresh one when it cannot be reached (`serverRequired` fails instead).
 */
export const connection = async (
  cwd: string,
  options: BackendOptions = {},
): Promise<Connection> => {
  const { server, connect, serverRequired = false } = options
  if (connect === undefined && (server === undefined || server === "")) return fresh(cwd)
  const named = connect === undefined ? `the TypeScript 7 server at ${String(server)}` : "connect()"
  try {
    if (connect !== undefined) return borrowed("connect", await connect(), () => Promise.resolve())
    const api = await API.fromLSPConnection({ pipe: String(server) })
    return borrowed("server", api, async () => api.close())
  } catch (error) {
    if (serverRequired)
      throw new Error(`${named} could not be reached: ${reason(error)}`, { cause: error })
    const warn = options.warn ?? ((line: string) => process.stderr.write(`${line}\n`))
    warn(
      `react-runtime-lint: ${named} could not be reached (${reason(error)}); using a fresh server.`,
    )
    return fresh(cwd)
  }
}
