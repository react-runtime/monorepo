// Late Start: starts the extensions VS Code gave up on while the window was hidden. VS Code
// searches the workspace once for the file an extension waits for, for 7 seconds; a hidden window
// answers about once a minute, so the search times out and the extension stays off until a reload.
// Here the search is repeated once the window has the focus.
import * as vscode from "vscode"
import { MutableHashSet, MutableRef } from "effect"
import { awaited, found, waiting, type Workspace } from "./missed.ts"

/**
 * How long after the window starts, or extensions are installed, VS Code is left to it: its own
 * search takes up to 7 s. A focus later than that is answered at once.
 */
const SETTLE_MS = 10_000

/** The window's workspace. */
const workspace: Workspace = Object.freeze({
  exists: async (path: string) => {
    const looked = await Promise.allSettled(
      (vscode.workspace.workspaceFolders ?? []).map(async (folder) =>
        vscode.workspace.fs.stat(vscode.Uri.joinPath(folder.uri, path)),
      ),
    )
    return looked.some(({ status }) => status === "fulfilled")
  },
  matches: async (glob: string) => {
    const files = await vscode.workspace.findFiles(glob, undefined, 1)
    return files.length > 0
  },
})

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("Late Start", { log: true })
  const searched = MutableHashSet.empty<string>()
  const timer = MutableRef.make<NodeJS.Timeout | undefined>(undefined)
  const running = MutableRef.make(false)
  const settled = MutableRef.make(Date.now() + SETTLE_MS)

  /** Starts `extension` when the workspace has a file it waits for. */
  const catchUp = async (extension: vscode.Extension<unknown>): Promise<void> => {
    try {
      const file = await found(awaited(extension.packageJSON), workspace)
      MutableHashSet.add(searched, extension.id)
      if (extension.isActive) return
      if (file === undefined) {
        log.info(`${extension.id} stays off: the workspace has none of its files`)
        return
      }
      await extension.activate()
      log.info(`started ${extension.id}: the workspace has ${file}`)
    } catch (error) {
      log.error(`${extension.id}: ${String(error)}`)
    }
  }

  /** Each of `extensions`, one after the other, to the end even if the window loses the focus. */
  const each = async ([next, ...rest]: ReadonlyArray<vscode.Extension<unknown>>): Promise<void> => {
    if (next === undefined) return
    await catchUp(next)
    await each(rest)
  }

  /** Every missed extension, unless a run is under way. */
  const run = async (): Promise<void> => {
    if (MutableRef.get(running)) return
    MutableRef.set(running, true)
    try {
      await each(waiting(vscode.extensions.all, new Set(searched)))
    } finally {
      MutableRef.set(running, false)
    }
  }

  /** A run once things have settled, if the window has the focus by then: else its focus asks. */
  const soon = (): void => {
    clearTimeout(MutableRef.get(timer))
    const left = MutableRef.get(settled) - Date.now()
    MutableRef.set(
      timer,
      setTimeout(
        () => {
          if (vscode.window.state.focused) void run()
        },
        Math.max(0, left),
      ),
    )
  }

  /** Extensions were installed or removed: they settle anew. */
  const changed = (): void => {
    MutableRef.set(settled, Date.now() + SETTLE_MS)
    soon()
  }

  context.subscriptions.push(
    log,
    vscode.window.onDidChangeWindowState(({ focused }) => {
      if (focused) soon()
    }),
    vscode.extensions.onDidChange(changed),
    {
      dispose: () => {
        clearTimeout(MutableRef.get(timer))
      },
    },
  )
  soon()
}
