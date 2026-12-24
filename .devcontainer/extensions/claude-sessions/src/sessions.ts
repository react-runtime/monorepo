/** A session `claude-sessions.sh claim` printed. */
export interface Session {
  readonly session: string
  readonly cwd: string
  readonly title: string
}

/**
 * The sessions `claude-sessions.sh claim` prints, a JSON object a line: {"session", "cwd",
 * "title"}. A line that is not one is an error, since the script has claimed every session it
 * printed and a session skipped here would stay claimed, unresumed, until its claim runs out.
 */
export function parseClaimed(stdout: string): Array<Session> {
  return stdout
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map(claimed)
}

/** One line `claude-sessions.sh claim` printed, as its session. */
function claimed(line: string): Session {
  const value = parsedLine(line)
  if (
    typeof value !== "object" ||
    value === null ||
    !("session" in value) ||
    typeof value.session !== "string" ||
    value.session === ""
  ) {
    throw new Error(`claude-sessions.sh claim printed a line without a session: ${line}`)
  }
  const cwd = "cwd" in value && typeof value.cwd === "string" ? value.cwd : ""
  const title =
    "title" in value && typeof value.title === "string" && value.title !== ""
      ? value.title
      : "untitled"
  return { session: value.session, cwd, title }
}

/** A line read as JSON; an error when it is not. */
function parsedLine(line: string): unknown {
  try {
    const value: unknown = JSON.parse(line)
    return value
  } catch {
    throw new Error(`claude-sessions.sh claim printed a line that is not JSON: ${line}`)
  }
}

/**
 * A terminal's name: the session's title (its /rename, else its generated title), or its id's
 * first eight characters when it has neither.
 */
export function terminalName(session: Pick<Session, "session" | "title">): string {
  return session.title === "untitled" ? `Claude ${session.session.slice(0, 8)}` : session.title
}
