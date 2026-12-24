# @react-runtime/common-tsconfig

The compiler options this workspace's TypeScript projects extend. Private: not published.

- `base.json`: the checks every project takes.
- `node.json`: code Node runs as it is written, its types stripped.
- `browser.json`: code a bundler serves to browsers.
- `effect.json`: beside one of those, the Effect language service's diagnostics.

`bin/editor.mts` (the root's postinstall) writes `node_modules/.typescript7/tsc`, the TypeScript 7
that the linters and the editor run.
