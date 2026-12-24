// What eslintLink.test.ts and eslintLinkFallback.test.ts share: a project with a
// finding only types reveal, ESLint on the lint config's TypeScript 7 backend, and whether the
// process started a TypeScript 7 server of its own.
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ESLint } from "eslint"
import { parser, plugin } from "typescript-eslint"
import { PROJECT_SERVICE } from "./index.ts"

/** A project with an assertion TypeScript's types make unnecessary. */
export const fixture = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "workspace-eslint-link-"))
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, target: "es2024", module: "nodenext" },
      include: ["*.ts"],
    }),
  )
  fs.writeFileSync(
    path.join(root, "index.ts"),
    "const size: number = 15\nexport const doubled = (size as number) * 2\n",
  )
  return root
}

/** The rules ESLint runs on `root`: one reading types, on the lint config's backend. */
export const lint = async (root: string): Promise<ReadonlyArray<string | null>> => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        languageOptions: {
          parser,
          parserOptions: { projectService: PROJECT_SERVICE, tsconfigRootDir: root },
        },
        plugins: { "@typescript-eslint": plugin },
        rules: { "@typescript-eslint/no-unnecessary-type-assertion": "error" },
      },
    ],
  })
  const [result] = await eslint.lintFiles(["index.ts"])
  return (result?.messages ?? []).map((message) => message.ruleId)
}

/** Whether this process has started a TypeScript 7 API server of its own (`tsc --api`). */
export const ownServerStarted = (): boolean =>
  execFileSync("ps", ["-A", "-o", "ppid=,args="], {
    encoding: "utf8",
    timeout: 10_000,
  })
    .split("\n")
    .some((line) => line.trim().startsWith(`${String(process.pid)} `) && line.includes("--api"))
