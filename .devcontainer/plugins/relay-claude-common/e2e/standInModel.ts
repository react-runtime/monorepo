// A stand-in for the Anthropic Messages API, the model end of the end-to-end check (claude.ts):
// headless Claude Code, pointed at it by ANTHROPIC_BASE_URL with any key, runs the tool calls it
// answers with as it would a model's, so the check needs no account and spends nothing. It plays
// one script, read off each request alone, as it keeps no state: read the file, edit it to plant an
// error, then read it again a second apart until Claude Code attaches the diagnostics it was handed
// (`<new-diagnostics>`), at most WAITS times, then end. Every request is appended to a log: what
// Claude Code handed the model.
import fs from "node:fs"
import http from "node:http"
import { json } from "node:stream/consumers"
import { setTimeout as sleep } from "node:timers/promises"
import { Predicate } from "effect"

/** What opens the block of diagnostics Claude Code hands the model after an edit. */
export const DIAGNOSTICS = "<new-diagnostics>"
/** How many times the stand-in reads the file again, a second apart, waiting for diagnostics. */
export const WAITS = 8
const WAIT_MS = 1000

/** The edit that plants the error: `from` replaced by `to` in `file`. */
export interface Plant {
  readonly file: string
  readonly from: string
  readonly to: string
}

type Block =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "tool_use"
      readonly id: string
      readonly name: string
      readonly input: Readonly<Record<string, string>>
    }

/** One answer: what the model says or calls, why it stops, and how long it takes. */
export interface Turn {
  readonly blocks: ReadonlyArray<Block>
  readonly stop: "end_turn" | "tool_use"
  readonly delayMs: number
}

const said = (text: string): Turn => ({
  blocks: [{ type: "text", text }],
  stop: "end_turn",
  delayMs: 0,
})

const called = (
  n: number,
  name: string,
  input: Readonly<Record<string, string>>,
  delayMs = 0,
): Turn => ({
  blocks: [{ type: "tool_use", id: `toolu_${String(n)}`, name, input }],
  stop: "tool_use",
  delayMs,
})

/** The answer to a request: its place in the script, read off the conversation it carries. */
export const turnFor = (body: unknown, plant: Plant): Turn => {
  const tools = Predicate.isObject(body) ? body.tools : undefined
  // Claude Code's own side requests (a title, a summary) carry no tools.
  if (!Array.isArray(tools) || tools.length === 0) return said("ok")
  const messages = JSON.stringify(Predicate.isObject(body) ? body.messages : null)
  if (messages.includes(DIAGNOSTICS)) return said("done")
  const calls = messages.split('"type":"tool_use"').length - 1
  if (calls === 0) return called(1, "Read", { file_path: plant.file })
  if (calls === 1) {
    return called(2, "Edit", {
      file_path: plant.file,
      old_string: plant.from,
      new_string: plant.to,
    })
  }
  if (calls < 2 + WAITS) return called(calls + 1, "Read", { file_path: plant.file }, WAIT_MS)
  return said("no diagnostics came")
}

/** One server-sent event of the Messages API's stream. */
interface Event {
  readonly type: string
  readonly [field: string]: unknown
}

const blockEvents = (block: Block, index: number): ReadonlyArray<Event> => [
  block.type === "text"
    ? { type: "content_block_start", index, content_block: { type: "text", text: "" } }
    : {
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
      },
  block.type === "text"
    ? { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }
    : {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
      },
  { type: "content_block_stop", index },
]

/** A turn as the Messages API streams it (server-sent events). */
export const events = (turn: Turn): string =>
  [
    {
      type: "message_start",
      message: {
        id: "msg_stand_in",
        type: "message",
        role: "assistant",
        model: "stand-in",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
    },
    ...turn.blocks.flatMap(blockEvents),
    {
      type: "message_delta",
      delta: { stop_reason: turn.stop, stop_sequence: null },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("")

/** A request's JSON body, or null when it has none that parses. */
const bodyOf = async (request: http.IncomingMessage): Promise<unknown> => {
  try {
    return await json(request)
  } catch {
    return null
  }
}

const answer = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
  plant: Plant,
  log: string,
): Promise<void> => {
  const route = request.url ?? ""
  const body: unknown = request.method === "POST" ? await bodyOf(request) : null
  fs.appendFileSync(log, `${JSON.stringify({ method: request.method, route, body })}\n`)
  if (request.method !== "POST") {
    response.writeHead(404).end()
    return
  }
  if (!route.startsWith("/v1/messages") || route.includes("count_tokens")) {
    response.writeHead(200, { "content-type": "application/json" }).end('{"input_tokens":1}')
    return
  }
  const turn = turnFor(body, plant)
  await sleep(turn.delayMs)
  response.writeHead(200, { "content-type": "text/event-stream" }).end(events(turn))
}

/** The stand-in, listening on a free port of the loopback. */
export interface StandIn {
  readonly url: string
  readonly close: () => Promise<void>
}

/** Starts the stand-in, playing `plant`'s script and appending each request to `log`. */
export const serve = async (plant: Plant, log: string): Promise<StandIn> => {
  const server = http.createServer((request, response) => {
    void answer(request, response, plant, log)
  })
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address()
  const port = typeof address === "object" && address !== null ? address.port : 0
  return {
    url: `http://127.0.0.1:${String(port)}`,
    close: async () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          resolve()
        })
      }),
  }
}
