// @react-runtime/core/vite: the Vite plugin writing each service class's key from its name
// (serviceKeys, README.md's "Keys"), its peer vite. Imported relatively, not through the package's
// `#/` aliases: a Vite config is loaded by Node, which resolves those without the workspace's
// condition, so in the workspace they would reach dist/ rather than these sources.
export {
  serviceKey,
  serviceKeys,
  MODULE_FOLDERS,
  serviceName,
  SKIP_LEADING_PATH,
  type KeyPlace,
  type NamePlace,
  type ServiceKeysOptions,
} from "./modules/keys/index.ts"
