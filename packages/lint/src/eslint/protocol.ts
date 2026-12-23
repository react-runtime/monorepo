// What ESLint's thread (bridge.ts) and the worker (worker.ts) say to each other, and the bridge's
// settings. Every message crosses a thread as structured data, so each side reads what it receives
// as unknown and checks its shape.
import path from "node:path"
import url from "node:url"

/** The backend the worker connects to, as the main thread read it from the settings. */
export interface Backend {
  /** A running TypeScript 7 server's address; a fresh server unset. */
  readonly server?: string | undefined
  readonly serverRequired: boolean
  /** The URL of a module whose default export answers an API connected to a server. */
  readonly connect?: string | undefined
}

/** What the main thread asks: the file ESLint lints, as ESLint holds it. */
export interface Asked {
  readonly fileName: string
  readonly text: string
  /** Whether the information rule (atom-service-chain-info) judges too. */
  readonly info: boolean
  readonly backend: Backend
}

/** A finding as ESLint reports it: lines from 1, columns from 0. */
export interface Reported {
  readonly rule: string
  readonly line: number
  readonly column: number
  readonly endLine: number
  readonly endColumn: number
  readonly message: string
}

/** What the worker answers. */
export type Answer =
  | {
      readonly findings: ReadonlyArray<Reported>
      /** Whether ESLint's text differed from every snapshot's (an unsaved buffer): none judged. */
      readonly stale?: boolean
    }
  | { readonly error: string }

/** The worker's start: the flag it raises on each answer, its port, and how ESLint runs. */
export interface Started {
  readonly shared: SharedArrayBuffer
  readonly port: MessagePortLike
  /** Whether the main thread is ESLint's command line, which lints a package at once. */
  readonly batch: boolean
}

/** The part of a worker's port the worker uses. */
export interface MessagePortLike {
  readonly postMessage: (message: unknown) => void
  readonly on: (event: "message", listener: (message: unknown) => void) => unknown
}

/** `value`'s fields, none when it is no object. */
export const fieldsOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value)) : {}

/** A string, else none. */
const stringOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined

/** A whole number not below zero, else none. */
const placeOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/** `value` as a backend, none when it is not one. */
const backendOf = (value: unknown): Backend | undefined => {
  const fields = fieldsOf(value)
  const server = stringOf(fields.server)
  const connect = stringOf(fields.connect)
  if (typeof fields.serverRequired !== "boolean") return undefined
  if (
    (fields.server !== undefined && server === undefined) ||
    (fields.connect !== undefined && connect === undefined)
  )
    return undefined
  return { server, serverRequired: fields.serverRequired, connect }
}

/** A message the main thread sent, none when it is no request. */
export const askedOf = (value: unknown): Asked | undefined => {
  const fields = fieldsOf(value)
  const fileName = stringOf(fields.fileName)
  const text = stringOf(fields.text)
  const backend = backendOf(fields.backend)
  if (fileName === undefined || text === undefined || backend === undefined) return undefined
  if (typeof fields.info !== "boolean") return undefined
  return { fileName, text, info: fields.info, backend }
}

/** A finding the worker sent, none when it is no finding. */
const reportedOf = (value: unknown): Reported | undefined => {
  const fields = fieldsOf(value)
  const rule = stringOf(fields.rule)
  const message = stringOf(fields.message)
  const line = placeOf(fields.line)
  const column = placeOf(fields.column)
  const endLine = placeOf(fields.endLine)
  const endColumn = placeOf(fields.endColumn)
  return rule === undefined ||
    message === undefined ||
    line === undefined ||
    column === undefined ||
    endLine === undefined ||
    endColumn === undefined
    ? undefined
    : { rule, line, column, endLine, endColumn, message }
}

/** A message the worker sent, an error when it is no answer. */
export const answerOf = (value: unknown): Answer => {
  const fields = fieldsOf(value)
  const error = stringOf(fields.error)
  if (error !== undefined) return { error }
  if (!Array.isArray(fields.findings)) return { error: "the worker answered no findings" }
  const findings = fields.findings.map(reportedOf)
  const valid = findings.filter((one): one is Reported => one !== undefined)
  if (valid.length !== findings.length) return { error: "the worker answered a malformed finding" }
  return fields.stale === true ? { findings: valid, stale: true } : { findings: valid }
}

/** Whether `value` is a port the worker can answer on. */
const isPort = (value: unknown): value is MessagePortLike =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "postMessage") === "function" &&
  typeof Reflect.get(value, "on") === "function"

/** The worker's start, as the main thread sent it; an error when it is none. */
export const startedOf = (value: unknown): Started => {
  const fields = fieldsOf(value)
  const { shared, port, batch } = fields
  if (!(shared instanceof SharedArrayBuffer) || !isPort(port) || typeof batch !== "boolean")
    throw new TypeError("the ESLint bridge's worker was started without its flag, port or mode")
  return { shared, port, batch }
}

/** The bridge's settings, `settings["react-runtime"]`. */
export interface Settings {
  /** Whether the information rule reports (an editor's). */
  readonly info: boolean
  readonly server?: string | undefined
  readonly serverRequired: boolean
  /** A module's path or URL, whose default export answers an API connected to a server. */
  readonly connect?: string | undefined
  /** Why the settings cannot be read, none when they can. */
  readonly invalid?: string | undefined
}

/** The settings key the bridge reads. */
export const SETTINGS = "react-runtime"

/** The bridge's settings read off a config's `settings`. */
export const settingsOf = (settings: Readonly<Record<string, unknown>>): Settings => {
  const own = fieldsOf(settings[SETTINGS])
  const server = stringOf(own.server)
  const connect = stringOf(own.connect)
  const invalid =
    own.connect !== undefined && connect === undefined
      ? `settings["${SETTINGS}"].connect names a module (a path or URL) whose default export answers the connection: ESLint's rules run in another thread than TypeScript 7, and a function cannot cross to it`
      : own.server !== undefined && server === undefined
        ? `settings["${SETTINGS}"].server is a server's address, a string`
        : undefined
  return {
    info: own.info === true,
    server,
    serverRequired: own.serverRequired === true,
    connect,
    invalid,
  }
}

/** The URL a `connect` module is imported by: a path from the working folder, or a URL. */
export const connectURL = (given: string): string =>
  /^[a-z][\d+.a-z-]*:/iu.test(given) && !/^[a-z]:[/\\]/iu.test(given)
    ? given
    : url.pathToFileURL(path.resolve(given)).href
