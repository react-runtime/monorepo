# ESLint Link

The editor's host for rules on TypeScript 7. It reports the rule sets each package's
`analyze.config.ts` names (react-runtime's framework rules, the lint config's generic ones), judged
by the host in `@react-runtime/common-eslint-config/analysis`, in the editor through the TypeScript 7 language
server VS Code already runs: the workspace's build, Effect's (`node_modules/.typescript7/tsc`,
started by the TypeScript 7 extension, `typescriptteam.native-preview`). It opens an API session on
that server each time the server starts and, as each TypeScript file's diagnostics come back, adds
the rules' findings in a diagnostics collection of their own (`workspace-analyze`; each finding's
source its rule set's name, its code the rule's). Should ESLint move to TypeScript 7, it will also
hand VS Code's ESLint server API sessions on the same server. Its log is the **ESLint Link** output
channel.
