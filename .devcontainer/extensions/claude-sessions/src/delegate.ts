// Sessions another window's Claude delegates work to (2026-12-24, user: "why can't you just
// delegate to a claude session in a normal terminal and communicate back over something you
// run over docker exec. then docker exec is only the communication and managing the session
// over the mcp calls"): an ordinary interactive Claude Code session in a terminal of this
// window, which edits in place and asks its permission prompts there, where the user answers
// them. A Claude in another dev container opens it, writes to it and reads how it is doing
// through this extension's MCP server, over `docker exec <container> curl`. What it reads comes
// from Claude Code's own records: its registry of running sessions (~/.claude/sessions/<pid>.json)
// and the session's transcript (~/.claude/projects/<folder>/<session>.jsonl).

/** A session as Claude Code registers it while it runs (~/.claude/sessions/<pid>.json). */
export interface Registered {
  readonly pid: number
  readonly sessionId: string
  readonly cwd: string
  readonly name: string
  /** busy, idle, or waiting (on a prompt the user answers): Claude Code's word for it. */
  readonly status: string
  readonly startedAt: number
  readonly updatedAt: number
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** A field of `value` as a string, "" where it has none. */
const textOf = (value: Readonly<Record<string, unknown>>, key: string): string => {
  const field = value[key]
  return typeof field === "string" ? field : ""
}

/** A field of `value` as a number, 0 where it has none. */
const numberOf = (value: Readonly<Record<string, unknown>>, key: string): number => {
  const field = value[key]
  return typeof field === "number" && Number.isFinite(field) ? field : 0
}

/** A value read as JSON, undefined where it is none (a file Claude Code was still writing). */
export const parsed = (text: string): unknown => {
  try {
    const value: unknown = JSON.parse(text)
    return value
  } catch {
    return undefined
  }
}

/** A registry file's text as its session; undefined where it is no session's. */
export function registered(text: string): Registered | undefined {
  const value = parsed(text)
  if (!isRecord(value)) return undefined
  const pid = numberOf(value, "pid"),
    sessionId = textOf(value, "sessionId")
  if (pid === 0 || sessionId === "") return undefined
  return {
    pid,
    sessionId,
    cwd: textOf(value, "cwd"),
    name: textOf(value, "name"),
    status: textOf(value, "status") || "unknown",
    startedAt: numberOf(value, "startedAt"),
    updatedAt: numberOf(value, "updatedAt"),
  }
}

/** The newest of `sessions` named `name` (started at `since` or later, when given). */
export function named(
  sessions: ReadonlyArray<Registered>,
  name: string,
  since = 0,
): Registered | undefined {
  return sessions
    .filter((session) => session.name === name && session.startedAt >= since)
    .toSorted((a, b) => b.startedAt - a.startedAt)[0]
}

/**
 * The folder Claude Code keeps a project's transcripts under, in ~/.claude/projects: its path,
 * every character but a letter or a digit a dash ("/workspaces/x/.devcontainer" is
 * "-workspaces-x--devcontainer").
 */
export const projectFolder = (cwd: string): string => cwd.replaceAll(/[^0-9A-Za-z]/gu, "-")

/** The text of one transcript line, where it is an assistant message saying something. */
const replyIn = (line: string): string | undefined => {
  const entry = parsed(line)
  if (!isRecord(entry) || entry.type !== "assistant" || !isRecord(entry.message)) return undefined
  const { content } = entry.message
  if (!Array.isArray(content)) return undefined
  const text = content
    .filter(
      (part): part is Readonly<Record<string, unknown>> => isRecord(part) && part.type === "text",
    )
    .map((part) => textOf(part, "text"))
    .join("\n")
    .trim()
  return text === "" ? undefined : text
}

/** The last thing a session said: its transcript's (JSONL) last assistant message with text. */
export function lastReply(transcript: string): string | undefined {
  return transcript
    .split("\n")
    .toReversed()
    .map(replyIn)
    .find((text) => text !== undefined)
}

/**
 * Why a session started here would spend API credits rather than the user's plan, if it would
 * (user, 2026-12-24: "we are not going to use api credits for this"): a key or token in the
 * environment the session gets, or a key helper in one of its settings.
 */
export function creditRisk(
  env: Readonly<Record<string, string | undefined>>,
  settings: ReadonlyArray<unknown>,
): string | undefined {
  const variable = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"].find(
    (key) => (env[key] ?? "") !== "",
  )
  if (variable !== undefined)
    return `${variable} is set here, so the session would spend API credits rather than the plan it is signed in with: not starting it.`
  if (settings.some((one) => isRecord(one) && one.apiKeyHelper !== undefined))
    return "An apiKeyHelper is set in this window's Claude settings, so the session would spend API credits rather than the plan it is signed in with: not starting it."
  return undefined
}

/** Whether `name` may name a session and its terminal: letters, digits, `.`, `_` and `-`, 1 to 64. */
export const validName = (name: string): boolean => /^[\w\-.]{1,64}$/u.test(name)

/**
 * `text` as a terminal paste (bracketed), as a person pasting it would type it, so its newlines
 * stay in Claude's prompt rather than each sending what came before it.
 */
export const pasted = (text: string): string => `\u{1B}[200~${text}\u{1B}[201~`
