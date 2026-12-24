# common-mcp

What the local VS Code extensions beside it in `extensions/` share to serve their tools to
Claude Code over MCP. Each extension imports it by name, bundles it into its `.vsix`, and serves
its own tools on a port of its own (8890-8892), each listed in the dev-container plugin's `.mcp.json`.

```
src/mcp.ts        the MCP server: JSON-RPC dispatch over Streamable HTTP (serve, handler), one
                  POST a message answered in JSON with no session first, and the types of a tool
                  and its answers. Nothing here knows VS Code; an extension hands in its tools.
```

It knows nothing of any other server.

TypeScript that Node runs as it is written (Node 26 strips the types; no build), checked with the
workspace's shared settings (@react-runtime/common-tsconfig's node.json) and lint layers
(@react-runtime/common-eslint-config).

- **Errors:** a tool's error that is a `ToolError`, or carries `expected: true`, is the caller's
  to read (`isError`). Any other error is a fault and is logged with its stack.
- **Answers:** a tool's `run` answers text, or `{content: [...]}` for anything else, such as an
  image.

`pnpm run check` (which turbo's check and CI run) type-checks, lints, checks the formatting and
runs the tests.
