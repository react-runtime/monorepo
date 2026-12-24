// The extension's side of claude-link's ESLint and Oxlint: its worker forked on the first file
// asked about, with VS Code's Node and none of the extension host's flags, and forked again if it
// ended; each file asked by an id of its own, answered as the worker answers it, or as failed after
// LINT_MS (a package's first lint loads its config: 2.75 s from the command line). Ended
// once IDLE_MS passed with no file asked about and none waiting, and forked again by the next file,
// which loads its package's config anew.
import { fork, type ChildProcess } from "node:child_process"
import type * as vscode from "vscode"
import { MutableHashMap, MutableRef, Option } from "effect"
import { answerOf, type LintAnswer, type LintMessage } from "./lint.ts"

/** How long a file's lint may take before it counts as failed. */
const LINT_MS = 30_000

/** How long the worker is kept with no file asked about before it is ended. */
const IDLE_MS = 60_000

/** eslint-link's port, where the worker's lint config takes TypeScript 7 sessions (eslintLink.ts). */
const ESLINT_LINK_PORT = "8893"

/** claude-link's ESLint: a file's messages, none when no config lints it or linting failed. */
export interface Linter {
  readonly lint: (file: string, text: string) => Promise<ReadonlyArray<LintMessage> | undefined>
  readonly dispose: () => void
}

/** The linter over the worker at `worker`, `log` hearing what failed. */
export function linter(log: vscode.LogOutputChannel, worker: string): Linter {
  const running = MutableRef.make<ChildProcess | undefined>(undefined)
  /** Who waits for an answer, by the id it was asked under. */
  const waiting = MutableHashMap.empty<number, (answer: LintAnswer) => void>()
  const asked = MutableRef.make(0)
  /** What stops the worker as the extension stops. */
  const stopping = new AbortController()
  /** What ends the worker once it has been idle for IDLE_MS. */
  const idle = MutableRef.make<ReturnType<typeof setTimeout> | undefined>(undefined)

  /** The idle timer started again: the worker ended IDLE_MS from now, unless asked meanwhile. */
  const rest = (): void => {
    clearTimeout(MutableRef.get(idle))
    MutableRef.set(
      idle,
      setTimeout(() => {
        const current = MutableRef.get(running)
        if (current === undefined || MutableHashMap.size(waiting) > 0) return
        log.info(`Lint worker idle for ${String(IDLE_MS / 1000)} s: ended`)
        MutableRef.set(running, undefined)
        current.disconnect()
      }, IDLE_MS),
    )
  }

  /** The worker, forked unless it runs. */
  const started = (): ChildProcess => {
    const current = MutableRef.get(running)
    if (current?.connected === true) return current
    const child = fork(worker, [], {
      execArgv: [],
      env: { ...process.env, ESLINT_LINK_PORT },
      signal: stopping.signal,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      log.warn(`Lint worker: ${chunk.toString().trim()}`)
    })
    // Heard, so it is not thrown: the abort as the extension stops, and a fork that failed (its
    // exit follows).
    child.on("error", (error) => {
      if (error.name !== "AbortError") log.warn(`Lint worker: ${error.message}`)
    })
    child.on("message", (value: unknown) => {
      const answer = answerOf(value)
      const answered =
        answer === undefined
          ? undefined
          : Option.getOrUndefined(MutableHashMap.get(waiting, answer.id))
      if (answer !== undefined && answered !== undefined) answered(answer)
    })
    child.on("exit", (code, signal) => {
      log.info(`Lint worker ended (${String(code ?? signal)})`)
      if (MutableRef.get(running) === child) MutableRef.set(running, undefined)
      // A copy: each answer takes its id off what waits.
      const ids = [...MutableHashMap.keys(waiting)]
      ids.forEach((id) => {
        Option.getOrUndefined(MutableHashMap.get(waiting, id))?.({
          id,
          kind: "failed",
          error: "the lint worker ended",
        })
      })
    })
    MutableRef.set(running, child)
    return child
  }

  const lint = async (
    file: string,
    text: string,
  ): Promise<ReadonlyArray<LintMessage> | undefined> => {
    const id = MutableRef.incrementAndGet(asked)
    const answer = await new Promise<LintAnswer>((resolve) => {
      const timer = setTimeout(() => {
        finish({ id, kind: "failed", error: `no answer within ${String(LINT_MS / 1000)} s` })
      }, LINT_MS)
      function finish(answered: LintAnswer): void {
        clearTimeout(timer)
        MutableHashMap.remove(waiting, id)
        rest()
        resolve(answered)
      }
      MutableHashMap.set(waiting, id, finish)
      clearTimeout(MutableRef.get(idle))
      started().send({ id, file, text })
    })
    switch (answer.kind) {
      case "linted": {
        return answer.messages
      }
      case "skipped": {
        return undefined
      }
      case "failed": {
        log.warn(`ESLint on ${file} failed: ${answer.error}`)
        return undefined
      }
    }
  }

  return {
    lint,
    dispose: () => {
      clearTimeout(MutableRef.get(idle))
      stopping.abort()
    },
  }
}
