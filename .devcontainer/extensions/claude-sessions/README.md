# Claude Sessions

This small VS Code extension reopens the Claude Code sessions a dev container left open
when it stopped, one terminal each. Run **Claude: Resume Sessions Left Open** from the
command palette.

A container stop kills every process, so no Claude session gets to end itself, and the
sessions you had open are lost from view at the next start. The project's
`.devcontainer/scripts/claude-sessions.sh` keeps track of them from Claude Code's
SessionStart and SessionEnd hooks (`.claude/settings.json`), in
`~/.claude/resume-sessions.json`. A session stays on that list, through any number of
restarts, until it is resumed or closed (`/exit`, or its terminal closed).

The command runs `claude-sessions.sh claim`, which claims every session on the list that
is not open and not claimed already, and opens a terminal per session running
`claude --resume <session>` in the folder the session ran in. Each terminal is named by
the session's name (`/rename`) or generated title, and closes when its Claude exits. A
claim holds for two minutes while the resumed Claude starts and registers, so running
the command twice, or in a second window, does not open a session twice.
`claude-sessions.sh list` prints the list in a terminal.

Claude Code can do the same over MCP: the extension serves `list_sessions` (the script's
`list`) and `resume_sessions` (the command's claim and terminals, for every session left
open or the ids named; `claude-sessions.sh claim ID ...` claims those alone) on
`http://127.0.0.1:8892/mcp`, registered in the project's `.mcp.json` as `claude-sessions`,
with the protocol code every local extension shares (common-mcp's `src/mcp.ts`,
bundled into the extension).

It also lets a Claude in another dev container hand work to a session here, one you watch:
`open_session` opens an interactive Claude Code session in a new terminal of this window
(`claude -n <name> <prompt>`, in the workspace folder or the `cwd` given), `send_to_session`
pastes a message into its prompt and sends it, and `session_status` says whether it is busy,
idle or waiting on a prompt, with the last thing it said, read from Claude Code's registry of
running sessions (`~/.claude/sessions/`) and the session's transcript. The other Claude calls
them over `docker exec <this container> curl http://127.0.0.1:8892/mcp`. The session is an
ordinary one: it edits in place and asks its permission prompts in the terminal, where you answer
them. `open_session` refuses where the session would spend API credits rather than the plan it is
signed in with: an `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN` in VS Code's environment, or an
`apiKeyHelper` in the user's or the folder's Claude settings.

The extension runs in the dev container (`extensionKind: workspace`) and finds the
script in the workspace folder that holds it; `claude` must be on the PATH of VS Code's
server there.

## Building

The sources are TypeScript, in `src/`, checked against the Node VS Code's extension host runs, its
own Node 24 (`engines.node`), and the `vscode` module's types. Its MCP protocol is common-mcp's
`src/mcp.ts`, imported by the package's name and bundled with them, so the protocol code stays one
copy. Rolldown bundles them into one CommonJS file, `dist/extension.cjs`, the extension's `main`,
with the options in `rolldown.config.ts` (`rolldown -c`): unminified, every comment but a legal one
left out. The `.vsix` holds that file, `package.json`, this README and the licence alone
(`package.json`'s `files`).

```sh
pnpm run check     # tsc, ESLint, Prettier and node --test
pnpm run package   # builds dist/extension.cjs and writes claude-sessions-<version>.vsix
```

No `.vsix` is committed: the dev container's `Dockerfile` builds every local extension from source. A change to the sources reaches a running container by `pnpm run package`, then `code --install-extension` of the `.vsix` in a VS Code terminal and **Developer: Restart Extension Host**; a rebuilt container has it anyway.
