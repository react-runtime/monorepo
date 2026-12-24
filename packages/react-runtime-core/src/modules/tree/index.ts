// The scope tree of the instances composed components make, and the compositions' frames over it:
// what the app's root runtime builds (ROOT_LAYER) and the components reach through it.
export {
  bothLevels,
  closeInTree,
  ComponentTree,
  exitInTree,
  ROOT,
  type Get,
  type Declared,
  type NodeFailure,
  type ServiceOptions,
  type SharedService,
  type Tree,
} from "./scopes.ts"
export { ABSENT, cycleError, OptionalReader, subscribeOnRead, Subscriber } from "./reads.ts"
export { facadeOf, isClass, isFacade, isPlain, pointerAt, type Pointer } from "./facade.ts"
export { buildError, ServiceBuildError } from "./errors.ts"
export {
  ComponentPropsHandle,
  propsLayer,
  propsRef,
  refusedHandle,
  type ComponentProps,
  type PropsHandle,
} from "./props.ts"
export {
  Compositions,
  ROOT_LAYER,
  sameProps,
  type Frames,
  type RootsInput,
  type RootProvision,
  type Made,
  type Owned,
  type Placing,
  type Role,
  type RootRuntime,
  type Slot,
  type StepMade,
  type Step,
  type StepInput,
  type StepOutput,
} from "./compositions.ts"
