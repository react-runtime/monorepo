// What a rule on TypeScript 7 reports, and where: every rule set's
// findings as the host gives them, each rule named in full (`<rule set>/<rule>`, as ESLint names a
// plugin's), the host's own directive reports among them (`workspace-analyze/unused-directive`).

/** A finding: where it is and what it says; lines and characters from 0, as LSP's. */
export interface Finding {
  readonly rule: string
  readonly fileName: string
  readonly start: { readonly line: number; readonly character: number }
  readonly end: { readonly line: number; readonly character: number }
  readonly message: string
  /** Information alone, shown in the editor (atom-service-chain-info); an error unset. */
  readonly severity?: "information"
}

/** A file's path from a folder, with forward slashes; as it is when outside it. */
export const relativeTo = (folder: string, file: string): string => {
  const base = `${folder.replaceAll("\\", "/").replace(/\/$/u, "")}/`
  const slashed = file.replaceAll("\\", "/")
  return slashed.startsWith(base) ? slashed.slice(base.length) : slashed
}

/**
 * A rule's full name as a diagnostic's source and code: its rule set's name and its own
 * (`workspace/immutable-data`: `workspace`, `immutable-data`), as the
 * editor and Claude Code show a finding.
 */
export const ruleParts = (rule: string): { readonly source: string; readonly code: string } => {
  const slash = rule.lastIndexOf("/")
  return slash === -1
    ? { source: rule, code: rule }
    : { source: rule.slice(0, slash), code: rule.slice(slash + 1) }
}
