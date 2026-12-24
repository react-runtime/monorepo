// What a test of a composed component draws it with: a root of its own, a stand-in for an
// ancestor's service, a service's instance built for the test to seed, and the props a service
// reads of its component (propsLayer) where no component draws it.
export {
  buildServices,
  built,
  providersLayer,
  Provide,
  standalone,
  TestRoot,
  testRootWith,
  type BuiltServices,
  type ProvidersLayer,
  type StandaloneOptions,
} from "./testing.ts"
export {
  withOffTreeComponent,
  type OffTreeComponents,
  type OffTreeReady,
  type UpstreamClosure,
} from "#/modules/compose"
export { propsLayer } from "#/modules/tree"
