import { Context, Effect, Layer, SubscriptionRef } from "effect"

// A component's props as its services read them: one instance a component, its state updated in
// place on new props rather than rebuilt, every prop alike (none taken to stay as it was) and
// available synchronously, with a subscription, inside the layer. A service reads its component's
// props through `propsRef<P>()`, one SubscriptionRef of
// them, as useProps reads them: holding the props its component is first drawn with from that
// first render on (synchronously, as its instance is made), then written after each commit where
// they changed (the frames' publish). An atom of their current value is `Atom.subscriptionRef(ref)`,
// a stream `SubscriptionRef.changes(ref)`. No prop is taken to stay as it was, an id included.
// Unlike the 1.x prop streams, written after the commit (a render React throws away writes
// nothing), and typed through the service's requirements, so withComponentProviders makes its component's
// caller hand them.

/** Where a component's committed props are kept for its services. */
export interface PropsHandle {
  /** The props as last committed. */
  readonly current: () => object
  /** The props as committed, as a SubscriptionRef: what propsRef hands. */
  readonly ref: SubscriptionRef.SubscriptionRef<object>
  /** The props committed: the ref written with them (its caller writes changed props alone). */
  readonly publish: (props: object) => void
  /** Why the services built over it read no props, when they read none (refusedHandle). */
  readonly refusal?: string
}

/** A component's props handle, from the props it is first drawn with. */
export const propsHandle = (initial: object): PropsHandle => {
  const ref = Effect.runSync(SubscriptionRef.make(initial))
  return {
    current: () => Effect.runSync(SubscriptionRef.get(ref)),
    ref,
    publish: (props) => {
      Effect.runSync(SubscriptionRef.set(ref, props))
    },
  }
}

/**
 * A props handle refusing `refusal` to propsRef: what a service made at the root (withComponentProviders'
 * `root: true`) is built over, as it belongs to no component.
 */
export const refusedHandle = (refusal: string): PropsHandle => ({
  ...propsHandle({}),
  refusal,
})

/**
 * The service a component's instances read its props through: its frame's handle, provided to
 * each instance its providers make (withComponentProviders), so a service reads its own component's props.
 */
export class ComponentPropsHandle extends Context.Service<ComponentPropsHandle, PropsHandle>()(
  "@react-runtime/core/tree/props/ComponentPropsHandle",
) {}

/** Where ComponentProps keeps its props: a type, no value. */
declare const PROPS: unique symbol

/**
 * A service's requirement of its component's props `P` (propsRef), on its layer's
 * requirements: what withComponentProviders makes its component's caller hand. Contravariant in `P`: props
 * handed met it when they hold every prop it reads, of a type it takes (narrower values and more
 * props included; a test's `propsLayer({ id: crypto.randomUUID() })` meeting
 * `{ readonly id: string }`), as Effect removes a requirement a layer provides by assignability.
 */
export interface ComponentProps<P> {
  readonly [PROPS]: (props: P) => void
}

/**
 * The props `P` of the component a service's instance is made for, as a SubscriptionRef: the props
 * it is first drawn with, then written after each commit where they changed (as useProps reads
 * them). `Atom.subscriptionRef(ref)` is an atom of their current value, which atoms read
 * (`get(props).id`); `SubscriptionRef.changes(ref)` a stream; `SubscriptionRef.get(ref)` their value
 * now. A service reads them, never writes them: its component's caller does, through its props.
 */
export const propsRef = <P extends object>(): Effect.Effect<
  SubscriptionRef.SubscriptionRef<P>,
  never,
  ComponentProps<P>
> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the requirement named by the props it reads (ComponentProps<P>, a type alone), met at run time by the frame's handle (ComponentPropsHandle), which withComponentProviders provides each instance it makes, holding the props P the service declares
  Effect.gen(function* () {
    const handle = yield* ComponentPropsHandle
    return handle.refusal === undefined ? handle.ref : yield* Effect.die(new Error(handle.refusal))
  }) as unknown as Effect.Effect<SubscriptionRef.SubscriptionRef<P>, never, ComponentProps<P>>

/**
 * A layer handing `props` to the services built over it as their component's (propsRef):
 * what a test builds a service with, as no component draws it.
 */
export const propsLayer = <P extends object>(props: P): Layer.Layer<ComponentProps<P>> =>
  // oxlint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the handle meets the requirement ComponentProps<P> names, as withComponentProviders' does
  Layer.succeed(ComponentPropsHandle, propsHandle(props)) as unknown as Layer.Layer<
    ComponentProps<P>
  >
