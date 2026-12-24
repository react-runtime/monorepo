// @vitest-environment node
import { describe, expect, it } from "vitest"
import { fileNamesByPath } from "./finding.ts"

describe(fileNamesByPath, () => {
  it("gives a lowercased path its file's name, as on a file system ignoring case", () => {
    const fileNameOf = fileNamesByPath(["/Users/me/App/src/services/User.ts"])
    expect(fileNameOf("/users/me/app/src/services/user.ts")).toBe(
      "/Users/me/App/src/services/User.ts",
    )
  })

  it("keeps two files apart that differ in case alone", () => {
    const fileNameOf = fileNamesByPath(["/app/user.ts", "/app/User.ts"])
    expect(["/app/user.ts", "/app/User.ts"].map(fileNameOf)).toStrictEqual([
      "/app/user.ts",
      "/app/User.ts",
    ])
  })

  it("leaves a path of no file of the program as it is", () => {
    expect(fileNamesByPath([])("/app/Other.ts")).toBe("/app/Other.ts")
  })
})
