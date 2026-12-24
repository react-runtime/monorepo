// The relay's entry point, which the relay-claude plugins beside this package run bundled into
// dist/relay.mjs: relays between Claude Code and the server named by its arguments (relay.ts), then
// exits with what it reports. With --link=<port>, a VS Code window whose claude-link answers on
// that port for this folder is the server instead (link.ts): its TypeScript 7 answers, and the
// named server is started only if the window goes away. With --link and no server named, the
// window's language servers answer alone, whether it answers yet or not: each request is asked of
// it, refused while it is gone.
//
//   node main.ts [--link=<port>] <the server's executable> [its arguments...]   (--lsp --stdio unless given)
//   node main.ts --link=<port>
import { Effect } from "effect"
import { answersFor, linked } from "#/link"
import { relay, relayTo } from "#/relay"

/** The option naming the port a VS Code window's claude-link answers on. */
const LINK = /^--link=(?<port>\d+)$/u

const main = async (): Promise<void> => {
  const [first, ...rest] = process.argv.slice(2)
  const port = first === undefined ? undefined : LINK.exec(first)?.groups?.port
  const [executable, ...given] = port === undefined ? process.argv.slice(2) : rest
  const folder = process.cwd()
  if (executable === undefined && port !== undefined) {
    const window = await answersFor(Number(port), folder, false)
    process.stderr.write(
      window
        ? `relay-claude-common: the VS Code window answers for ${folder} (claude-link, port ${port})\n`
        : `relay-claude-common: no VS Code window answers for ${folder} on port ${port} yet: each request asks it again\n`,
    )
    process.exit(await Effect.runPromise(relayTo(linked(Number(port), undefined, []))))
  }
  if (executable === undefined) {
    process.stderr.write("relay-claude-common: the server's executable is missing\n")
    process.exitCode = 2
    return
  }
  const args = given.length > 0 ? given : ["--lsp", "--stdio"]
  const window = port !== undefined && (await answersFor(Number(port), folder))
  if (port !== undefined) {
    process.stderr.write(
      window
        ? `relay-claude-common: the VS Code window answers for ${folder} (claude-link, port ${port})\n`
        : `relay-claude-common: no VS Code window answers for ${folder} on port ${port}: starting TypeScript 7\n`,
    )
  }
  const status = await Effect.runPromise(
    window ? relayTo(linked(Number(port), executable, args)) : relay(executable, args),
  )
  // Exits here, as the client's input, which the relay still reads, would keep it alive.
  process.exit(status)
}

await main()
