// The compositions' frames, and what their steps are (modules/compose/withComponentProviders.tsx's
// withComponentProviders and withRootProviders, each composition's steps): a service of the app's root runtime, Compositions, over its scope tree
// (modules/tree/scopes.ts' ComponentTree), apart from the components that read it, as a React component's
// file holds components alone (react-refresh), and the root layer both make.
//
// A frame is one instance of a composition: the outermost composed component drawn (its owner,
// the frame's id its token), the parts of the same composition drawn inside it (members: a part a
// higher-order component between the steps drew), one node of the scope tree for each of its
// steps, built once, and whether its view has read it. Any composition adds a single provider, at
// its top, and every service it adds is recoverable by the consumers below it, through the lookup
// table of the tree the root provider rebuilds. The owner alone provides its id; a member draws no
// provider.
//
// A part is known by its token alone: each composed component hands its view its instance's token
// in a prop, which a component between the steps hands on with the props it passes, and nothing
// else carries (React's context reaches every descendant, a nested module a view draws as much as a
// part, so it cannot tell them apart). A composed component drawn without one of the frame's tokens
// is a descendant, a frame of its own below, as it is in React's component tree: a nested module,
// and a part behind a component between the steps that does not pass its props on, which then is a
// composition of its own, as its type says when that component's type is honest. One drawn without
// a token never joins a frame its view has not read yet, which would make the first of two nested
// modules under a view reading nothing a part of its parent's composition (its services its
// parent's too) and two drawn before any read one instance. Once its view reads it (its hook), a
// frame takes no new part, so a view handing its props, token and all, to a module it draws after
// reading keeps that module a frame of its own. A part drawn twice (a higher-order component
// drawing its component twice) is one instance for both: a service is made once for a component
// instance, so providers a misordered higher-order component makes as a side effect share it. The
// steps' nodes are the frame's, and the second copy provides an id of its own only for the props
// its caller handed it.
//
// A part's caller's props are its frame's from its first draw, and from then on what it publishes
// as it commits (withProps and a subscription): a render React
// throws away (a transition, Suspense) leaves nothing in a frame, so its view, drawn with them,
// never shows props its caller did not commit, nor do its services (propsRef). A publish that
// changes them tells the frame's listeners: its composed component draws its view again with
// them, and a step following them (a class a prop picks, an includeIf) applies again.
import { Context, Effect, HashMap, Layer, MutableRef, Option, type ManagedRuntime } from "effect"
import { propsHandle, type PropsHandle } from "./props.ts"
import { missingOf, ServiceBuildError } from "./errors.ts"
import {
  bindingsTable,
  ComponentTree,
  type Bindings,
  type Declared,
  type NodeFailure,
  type Tree,
} from "./scopes.ts"

/** An instance a step made: its node, and the node it was made under. */
export interface Made {
  readonly id: string
  readonly parent: string
  /**
   * What it was made from: the service class, or the binding of a tag to the class its
   * component's props picked (configure's `layer`), which another pick makes again.
   */
  readonly from?: object
}

/** What a step made in a frame: its instances by their services' keys, and the nodes it entered and left. */
export interface StepMade {
  readonly instances: HashMap.HashMap<string, Made>
  readonly entered: string | undefined
  readonly left: string | undefined
  /**
   * The keys of the services it provided at its last application (withComponentProviders',
   * withRootProviders'), which the composition's typed hooks read (`X.useService`).
   */
  readonly provided: ReadonlyArray<string>
}

/** A service as the frames hand it on between steps: its key, which a lookup takes. */
export type Owned = Context.Key<unknown, unknown>

/**
 * Where a step's instances are kept in its frame: one for the frame, whatever copy reads it, by the
 * key of each service it made (one each of its withComponentProviders' services; none of those made at the
 * root).
 */
export interface Slot {
  /** The instance of the service keyed `key` the step has made, if it has. */
  readonly made: (key: string) => Option.Option<Made>
  /** `made` kept as the step's instance of the service keyed `key`; the one it replaces let go. */
  readonly remember: (key: string, made: Made) => void
  /** The step's instance of the service keyed `key` let go and forgotten (includeIf turned false). */
  readonly forget: (key: string) => void
  /**
   * The node the step was applied under, the one it left the steps after it under (its last
   * instance's, or the one it entered when it made none) and the keys of the component services
   * it provided: what a lookup and a typed hook read without applying it again.
   */
  readonly left: (entered: string, left: string, provided: ReadonlyArray<string>) => void
  /** Read for a copy of a part: an instance made stands, whatever props it was made from. */
  readonly shared: boolean
}

/** What a step is handed as its frame applies: where it is, and its parts' callers' props. */
export interface StepInput {
  /** The scope tree its service's instance is built in, and lookups walk. */
  readonly tree: Tree
  /** The composition it is a step of, as React's tools name it: what a failed build names. */
  readonly component: string
  /** The node it is drawn under: the frame's parent's, or the step's before it. */
  readonly node: string
  /**
   * Its frame's parts' callers' props, the outer under the inner: what withComponentProviders' function form
   * is handed, never what the steps before it provided (outer props only; a step's service
   * reaches an earlier step's with `yield*` instead).
   */
  readonly caller: object
  /** Where its instance is kept. */
  readonly slot: Slot
  /** Its frame's props handle (propsRef), made as first asked for: what its instances read. */
  readonly props: () => PropsHandle
  /**
   * The shared services its frame includes now, in all its steps and parts: all its instances see
   * of the services provided for the app (a component is self-sufficient).
   */
  readonly declared: () => ReadonlyArray<Declared>
  /** Those its frame declares and does not include now (includeIf). */
  readonly excluded: () => ReadonlyArray<Declared>
  /**
   * The facades its frame's instances read the tags its withRootProviders bind through (scopes.ts'
   * Bindings), made as first asked for: one object for the component instance.
   */
  readonly bindings: () => Bindings
  /**
   * The steps of the composition it is a step of, all of them: what a step says of
   * the others in its refusal (a mark the composition's own withOffTreeComponent names a provider
   * of, which only a story's standalone() draws).
   */
  readonly steps: ReadonlyArray<Step>
  /**
   * The composed components its frame is drawn inside, nearest first, those each extends with
   * them: what a withOffTreeComponent step finds a story's standalone() among.
   */
  readonly drawnIn: () => ReadonlyArray<object>
}

/**
 * What a step gives the steps after it: the node they are under, and the component services it
 * provided.
 */
export interface StepOutput {
  readonly node: string
  readonly owned: ReadonlyArray<Owned>
}

/** A step of a composition: what one withComponentProviders or withRootProviders adds, applied as its frame is read. */
export interface Step {
  readonly apply: (input: StepInput) => StepOutput
  /**
   * What it declares for the app, declared as its frame is placed, before anything reads it: each
   * built only when a service of its composition first reads it (on demand, never up front).
   */
  readonly roots?: (input: RootsInput) => ReadonlyArray<RootProvision>
  /**
   * Whether it makes something as its component mounts whether or not anything reads it
   * (withModuleProviders' and withRootProviders' `eager`; withComponentProviders'
   * component services unless configured otherwise): its frame applies its steps at its
   * mount, as a read would, and again at a mount finding them let go (renewed).
   */
  readonly eager?: (input: RootsInput) => boolean
  /**
   * Whether what it provides follows its component's props (a function form's: a class a prop
   * picks, an includeIf): its frame applies its steps again after a commit that changed them
   * (publish) only then; another step's instances no prop changes.
   */
  readonly followsProps?: boolean
}

/** What a step is handed as its frame is placed: its parts' callers' props. */
export interface RootsInput {
  readonly caller: object
}

/** A shared service a step declares for the app (withRootProviders), as its component's props have it. */
export interface RootProvision {
  readonly service: Declared
  /** Whether its component includes it now (withRootProviders' includeIf; true unset). */
  readonly included: boolean
}

/** A step that has made nothing in a frame yet. */
const NOTHING_MADE: StepMade = {
  instances: HashMap.empty(),
  entered: undefined,
  left: undefined,
  provided: [],
}

/** The nodes of every instance `frame`'s steps made. */
const madeIds = (frame: {
  readonly nodes: HashMap.HashMap<Step, StepMade>
}): ReadonlyArray<string> =>
  [...HashMap.values(frame.nodes)].flatMap((made) =>
    Array.from(HashMap.values(made.instances), (instance) => instance.id),
  )

/** Whether two props objects hold the same values under the same keys. */
export const sameProps = (a: object, b: object): boolean => {
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.is(Reflect.get(a, key), Reflect.get(b, key)))
  )
}

/**
 * Where a composed component instance stands: the owner of a frame (providing it), a member of the
 * frame it is drawn in (no provider), or a copy of a member (a provider for its own props alone).
 */
export type Role = "owner" | "member" | "copy"

/** A composed component instance as it places itself in a frame. */
export interface Placing {
  /** Its instance's token: a frame's id if it owns one, a copy's if it is one. */
  readonly token: string
  /** The id of the frame it is drawn in, as React's context carries it. */
  readonly above: string
  /** The token its caller handed it: the part's of its composition that drew it, if passed on. */
  readonly handed: string | undefined
  /** Its composed component: what its copies have in common, and its hook finds it by. */
  readonly composition: object
  readonly steps: ReadonlyArray<Step>
  readonly caller: object
  /**
   * The composed components its composition extends, nearest first (`pipe(Editor,
   * withRootProviders(Clock))` extends Editor's): it holds all their steps, so a read by any of them
   * (Editor.useService) reads its frame (a story's pipe on top of an enhanced component, which its
   * view reads by).
   */
  readonly extending?: ReadonlyArray<object>
}

/** A part of a frame's composition: a composed component instance drawn in it. */
interface Member {
  readonly token: string
  readonly composition: object
  /**
   * The composed components it was drawn as before Fast Refresh swapped them for an edited
   * module's (refreshed, below): a module not run again still holds one, and reads by it.
   */
  readonly earlier: ReadonlyArray<object>
  /** The composed components its composition extends (Placing's `extending`). */
  readonly extending: ReadonlyArray<object>
  readonly steps: ReadonlyArray<Step>
  readonly caller: object
  /** When it joined: the owner 0, a part drawn inside the one before it after it. */
  readonly joined: number
  /** Drawn, mounted, or gone: a gone one's place is taken by the next instance of its composition. */
  readonly state: "drawn" | "mounted" | "gone"
  /**
   * Whether its instance committed (its layout effects ran): one that never did, when a copy of
   * its composition commits, was drawn by a render React threw away (Frames' commit).
   */
  readonly committed: boolean
}

/** A member's composition as React's tools name it (its displayName), what a failed build names. */
const nameOf = (member: Member): string => {
  const name: unknown = Reflect.get(member.composition, "displayName")
  return typeof name === "string" && name !== "" ? name : "a composed component"
}

/** A frame: one instance of a composition. */
interface FrameEntry {
  readonly kind: "frame"
  /** The id of the frame its owner is drawn in. */
  readonly above: string
  /** Its parts in the order their steps apply, the order written: an inner part's before the outer's. */
  readonly members: ReadonlyArray<Member>
  /** Each step's instance, one for the frame. */
  readonly nodes: HashMap.HashMap<Step, StepMade>
  /** Whether its view has read it: it takes no new part since. */
  readonly read: boolean
  /** Raised by each publish that changes a part's caller's props: what its readers watch. */
  readonly version: number
  /**
   * Made as the frame is: a frame made again for a token (its first let go while its component
   * was hidden by React's Activity, keeping its state) reads to its readers as changed.
   */
  readonly generation: string
  /** Its caller's committed props as its instances read them (propsRef), once one asks. */
  readonly handle: PropsHandle | undefined
  /**
   * The facades its instances read the tags its withRootProviders bind through (scopes.ts'
   * Bindings), once one asks; anew when its
   * instances are made anew (a frame whose instances were let go while it was not mounted).
   */
  readonly bindings: Bindings | undefined
  /**
   * The keys of the shared services it included as its steps last applied (withRootProviders'
   * includeIf), each with the key of the class bound to it (its props may move a binding to
   * another): a change, after a commit's props, has its nodes' holds follow (Tree's redeclare).
   */
  readonly included: ReadonlyArray<string> | undefined
  /** Its place among the frames placed: one placed before it was drawn by a render before its. */
  readonly placed: number
  /**
   * Whether its owner has committed: a frame that never did, of a composition one committed under
   * the same frame and placed before that one, was made by a render React threw away (commit).
   */
  readonly committed: boolean
  readonly disposal: ReturnType<typeof setTimeout> | undefined
}

/**
 * A copy of a member, drawn a second time: its own caller's props, the frame's instances. One that
 * mounts once its member is gone takes the member's place (standIn), still drawn as a copy.
 */
interface CopyEntry {
  readonly kind: "copy"
  readonly above: string
  readonly frame: string
  readonly composition: object
  readonly caller: object
  /** Whether its component is mounted now: what may take a gone member's place. */
  readonly mounted: boolean
  readonly disposal: ReturnType<typeof setTimeout> | undefined
}

/** A test's Provide: its node, drawn in the frame above. */
interface FixedEntry {
  readonly kind: "fixed"
  readonly above: string
  readonly node: string
  readonly disposal: ReturnType<typeof setTimeout> | undefined
}

type Entry = FrameEntry | CopyEntry | FixedEntry

/** Where a frame's steps came to as they applied: the node the last left, the services in order. */
interface Steps {
  readonly node: string
  /** The component services the steps so far provided, in order. */
  readonly owned: ReadonlyArray<Owned>
}

/**
 * What a frame's steps came to: theirs, and the instances of the component services they
 * provided, by key: what tells a frame's readers its instances changed (Frames' publish).
 */
interface Applied extends Steps {
  readonly instances: Readonly<Record<string, unknown>>
}

/** How long a test's Provide's entry outlives it: React's StrictMode remounts within it. */
const LET_GO_AFTER = 1000

/**
 * The compositions' frames, by the id React's context carries: a frame's owner's token, a copy's,
 * or a Provide's node; ROOT, the tree's root, is none. A service of the app's root runtime,
 * Compositions, over its scope tree.
 */
export interface Frames {
  /**
   * The role of a composed component instance, placed as it draws (the same for its token every
   * time): a member of the frame it is drawn in, while that frame's view has not read it (its own
   * steps before those of the part whose token it was handed, else after the rest); a copy, when
   * an instance of its composition is a member already (that frame unread, or the token handed
   * one of its parts'); the owner of a new frame otherwise (a nested module).
   */
  readonly place: (placing: Placing) => Role
  /**
   * The props the caller of the instance with token `token` handed it as it committed: kept, and
   * its frame's version raised and its readers told, when they differ from those it had.
   */
  readonly publish: (token: string, caller: object) => void
  /**
   * The caller's props the instance with token `token` committed (publish; its first draw's
   * before), the same object until it publishes others: what it draws its view with.
   */
  readonly callerOf: (token: string) => object | undefined
  /** The frame the instance with token `token` is a part of, or a copy of one of its parts. */
  readonly partFrame: (token: string) => string | undefined
  /** The frame `props(id, component)` reads, and `read(id)` the frame of: what a reader watches. */
  readonly frameOf: (id: string, component?: object) => string | undefined
  /**
   * Frame `frameId`'s version and generation: a reader's snapshot, which moves when what it reads
   * changed or the frame was made again.
   */
  readonly version: (frameId: string) => string
  /**
   * `listener` told of every change in frame `frameId`, its version's and its parts' callers'
   * props, until the returned call.
   */
  readonly subscribe: (frameId: string, listener: () => void) => () => void
  /** A frame for node `node`, drawn in frame `above` (a test's Provide), unless kept already. */
  readonly registerFixed: (node: string, above: string) => void
  /** The node lookups from `id` start at: its frame's last step's, its steps applied if needed. */
  readonly node: (id: string) => string
  /**
   * The nodes the frame `id` is in holds its own instances between: its last step's node, applied
   * if needed, and the node it is drawn under; the frame read (useService), so it takes no new
   * part since. None outside any frame.
   */
  readonly read: (id: string) =>
    | {
        readonly from: string
        readonly to: string
        /** The keys of the component services its steps provided: what its hook reads. */
        readonly provided: ReadonlySet<string>
      }
    | undefined
  /** The instances the frame of the instance with token `token` has made: kept while it is drawn. */
  readonly nodesOf: (token: string) => ReadonlyArray<string>
  /**
   * Why one of the instances the frame of the instance with token `token` has made could not be
   * made again over what it read (Tree's failureOf), if one could not: what its composed component
   * throws as it draws, into its own error boundary. The same object while it stands.
   */
  readonly failed: (token: string) => NodeFailure | undefined
  /**
   * The instance with token `token` mounted: its frame, copy or Provide kept. False when its frame,
   * or an instance of it, was let go while it was not (hidden by React's Activity longer than
   * they outlive it): its component draws again, making them anew.
   */
  readonly mounted: (token: string) => boolean
  /**
   * The instance with token `token` committed, as its layout effects run: when it owns a frame
   * committing for the first time, the frames of its composition drawn in the same frame, placed
   * before it and never committed, are let go at once, whatever their services' disposeAfter, right
   * after the commit, synchronously. A component whose render React throws away before its first
   * commit (it,
   * or its view, suspended) keeps none of its state, its token included: React gives that render no
   * identity its retry could find again (useId counts on the client), so the retry places a frame of
   * its own and builds its services anew, and what the thrown-away renders built is closed as the
   * one that commits does, not a disposeAfter later (a page suspending as it opens can throw away
   * most of its renders). One placed after it is left: a sibling
   * committing with it, or a render begun after. A part's render thrown away alike leaves its
   * member drawn and never committed, so its retry is placed as a copy: the copy committing stands
   * in that member's place once the commit's layout effects have run (standIn), the frame's part
   * from then on, its props the instances' (drawn as a copy still, so its view is not remounted).
   */
  readonly commit: (token: string) => void
  /**
   * `placing` placed again after mounted found it let go, its frame's readers told: they read it,
   * and its steps make its instances anew.
   */
  readonly renewed: (placing: Placing) => void
  /**
   * It went: its frame's instances let go if it owned it (each after its disposeAfter, claimed
   * again if it mounts within it). Its entry stays while React keeps its component (instance),
   * a test's Provide's LET_GO_AFTER.
   */
  readonly unmounted: (token: string) => void
  /**
   * A new composed component instance's token, in the object its state holds: its frame's entry, or
   * its copy's, goes once React lets go of that state (the component gone for good, or a render that
   * never committed), never while React keeps it (hidden by Activity, however long), so shown again
   * it places its parts as they were, in their order, its instances claimed back or made anew (an
   * entry going on a timer after its owner unmounts would bring a component hidden longer back as
   * new, its instances made again while the old lived on, and a part between the steps placed
   * again first an owner of its own, its view remounted and its steps built in reverse; and a
   * render that never committed would leave its entry for good).
   */
  readonly instance: () => { readonly token: string }
}

/**
 * The callers' props of `frame`'s parts, the outer under the inner (a copy's own for its part):
 * what every step and the view are handed, so a prop a component between injects into an inner
 * part's reaches an outer step's function form, and one it drops reaches the inner steps.
 */
const callers = (frame: FrameEntry, copy: CopyEntry | undefined): object =>
  frame.members
    .toSorted((a, b) => a.joined - b.joined)
    .reduce<object>(
      (merged, member) => ({
        ...merged,
        ...(copy !== undefined && drawnAs(member, copy.composition) ? copy.caller : member.caller),
      }),
      {},
    )

/** Whether `member` is drawn as `composition`: its composed component, or one it was before a refresh. */
const drawnAs = (member: Member, composition: object): boolean =>
  member.composition === composition || member.earlier.includes(composition)

/** Whether a read by `composition` reads `member`'s frame: drawn as it, or extending it. */
const readsAs = (member: Member, composition: object): boolean =>
  drawnAs(member, composition) || member.extending.includes(composition)

/** The frames in `entries`, their parts' tokens in `parts`, their steps' instances built in `tree`. */
export const framesOf = (
  tree: Tree,
  entries: MutableRef.MutableRef<HashMap.HashMap<string, Entry>>,
  parts: MutableRef.MutableRef<HashMap.HashMap<string, string>>,
  listeners: MutableRef.MutableRef<HashMap.HashMap<string, ReadonlyArray<() => void>>>,
): Frames => {
  const entryOf = (id: string): Entry | undefined =>
    Option.getOrUndefined(HashMap.get(MutableRef.get(entries), id))
  /** How many frames have been placed: each frame's place among them (FrameEntry's placed). */
  const placings = MutableRef.make(0)
  const frameOf = (id: string): FrameEntry | undefined => {
    const entry = entryOf(id)
    return entry?.kind === "frame" ? entry : undefined
  }
  const set = (id: string, entry: Entry): void => {
    MutableRef.update(entries, HashMap.set(id, entry))
  }
  const changedFrame = (id: string, change: (frame: FrameEntry) => FrameEntry): void => {
    MutableRef.update(entries, (all) =>
      HashMap.modify(all, id, (entry) => (entry.kind === "frame" ? change(entry) : entry)),
    )
  }
  /** The frame the part with token `token` is a member of. */
  const partOf = (token: string): string | undefined =>
    Option.getOrUndefined(HashMap.get(MutableRef.get(parts), token))
  const indexed = (token: string, frame: string | undefined): void => {
    MutableRef.update(parts, (all) =>
      frame === undefined ? HashMap.remove(all, token) : HashMap.set(all, token, frame),
    )
  }
  /** The frame an entry belongs to: its own, or a copy's member's. */
  const frameIdOf = (id: string): string | undefined => {
    const entry = entryOf(id)
    if (entry?.kind === "frame") return id
    return entry?.kind === "copy" ? entry.frame : undefined
  }

  /** Step `step`'s instances in frame `frameId`, read for a copy when `shared`. */
  const slotOf = (frameId: string, step: Step, shared: boolean): Slot => {
    const stepMade = (frame: FrameEntry): StepMade =>
      Option.getOrElse(HashMap.get(frame.nodes, step), () => NOTHING_MADE)
    const changed = (change: (made: StepMade) => StepMade): void => {
      changedFrame(frameId, (frame) => ({
        ...frame,
        nodes: HashMap.set(frame.nodes, step, change(stepMade(frame))),
      }))
    }
    const made = (key: string): Option.Option<Made> =>
      Option.flatMap(Option.fromNullishOr(frameOf(frameId)), (frame) =>
        HashMap.get(stepMade(frame).instances, key),
      )
    return {
      made,
      remember: (key, next) => {
        const before = Option.getOrUndefined(made(key))
        changed((kept) => ({ ...kept, instances: HashMap.set(kept.instances, key, next) }))
        // Made while its frame is mounted, which no commit of its component may follow: kept from
        // now, not let go after its time.
        if (frameOf(frameId)?.members.some((member) => member.state === "mounted") === true)
          tree.claimNode(next.id)
        // One made in another's place (another class picked, an earlier step's made again): the
        // old let go after its disposeAfter, and every frame below read again, so what was built
        // over the old (`yield*` by its tag) is made again over the new before the old closes.
        if (before === undefined || before.id === next.id) return
        tree.releaseNode(before.id)
        readAgainFrom(frameId)
      },
      forget: (key) => {
        const before = Option.getOrUndefined(made(key))
        if (before === undefined) return
        changed((kept) => ({ ...kept, instances: HashMap.remove(kept.instances, key) }))
        tree.releaseNode(before.id)
      },
      left: (entered, left, provided) => {
        const kept = Option.getOrUndefined(
          Option.flatMap(Option.fromNullishOr(frameOf(frameId)), (frame) =>
            HashMap.get(frame.nodes, step),
          ),
        )
        const same =
          kept?.provided.length === provided.length &&
          kept.provided.every((key, at) => key === provided[at])
        // As its steps left it last time (a read applying them again): nothing written.
        if (same && kept.entered === entered && kept.left === left) return
        changed((before) => ({ ...before, entered, left, provided }))
        // A service its step provides listed or left out (its props, an includeIf): the frame's
        // readers read again (X.useService, X.useServiceOption), and the frames below.
        if (kept !== undefined && !same) readAgainFrom(frameId)
      },
      shared,
    }
  }

  /**
   * The composed components the frames from `id` up are of, nearest first, with those each
   * extends (Member's `extending`): what a frame drawn in `id` is drawn inside.
   */
  const drawnInside = (id: string): ReadonlyArray<object> => {
    const entry = entryOf(id)
    if (entry === undefined) return []
    const frame =
      entry.kind === "copy" ? frameOf(entry.frame) : entry.kind === "frame" ? entry : undefined
    const own = (frame?.members ?? []).flatMap((member) => [
      member.composition,
      ...member.earlier,
      ...member.extending,
    ])
    return [...own, ...drawnInside(entry.above)]
  }

  /** `frame`'s steps applied in order, under the node of the frame it is drawn in. */
  const applied = (frameId: string, frame: FrameEntry, copy: CopyEntry | undefined): Applied => {
    const caller = callers(frame, copy)
    const done = frame.members
      .flatMap((member) =>
        member.steps.map((step) => ({ step, component: nameOf(member), steps: member.steps })),
      )
      .reduce<Steps>(
        (so, { step, component, steps }) => {
          const { node, owned } = step.apply({
            tree,
            component,
            steps,
            drawnIn: () => drawnInside(frame.above),
            node: so.node,
            caller,
            slot: slotOf(frameId, step, copy !== undefined),
            props: () => handleOf(frameId),
            declared: () => includedIn(frameId),
            excluded: () => excludedIn(frameId),
            bindings: () => bindingsOf(frameId),
          })
          return { node, owned: [...so.owned, ...owned] }
        },
        { node: nodeAbove(frame), owned: [] },
      )
    if (copy === undefined) followIncluded(frameId)
    return { ...done, instances: instancesOf(done) }
  }

  /** The keys of the shared services frame `frameId` declares and does not include now. */
  const excludedIn = (frameId: string): ReadonlyArray<Declared> =>
    provisionsOf(frameId)
      .filter(({ included }) => !included)
      .map(({ service }) => service)

  /** The shared services frame `frameId` includes now: its declared ones whose includeIf holds. */
  const includedIn = (frameId: string): ReadonlyArray<Declared> =>
    provisionsOf(frameId)
      .filter(({ included }) => included)
      .map(({ service }) => service)

  /**
   * Frame `frameId`'s nodes holding what it includes now (withRootProviders' includeIf): when that
   * changed since its steps last applied (a commit's new props), every instance its steps made
   * holds the newly included and lets go of the rest, those that read one made again (Tree's
   * redeclare), and every frame below read again.
   */
  const followIncluded = (frameId: string): void => {
    const frame = frameOf(frameId)
    if (frame === undefined) return
    const now = includedIn(frameId)
    // Each by its key, the class bound to it and its configuration: a binding moved to another
    // class is a change, and so is a configuration turned (keepAlive).
    const keys = now.map(
      (service) =>
        `${service.key} ${service.service.key} ${String(service.config?.keepAlive ?? false)}`,
    )
    const before = frame.included
    changedFrame(frameId, (kept) => ({ ...kept, included: keys }))
    if (
      before === undefined ||
      (before.length === keys.length && before.every((key, at) => key === keys[at]))
    )
      return
    // A class its props bind now declared, so its reads are counted before anything reads it.
    now.forEach((service) => {
      tree.declare(service)
    })
    tree.redeclare(madeIds(frameOf(frameId) ?? frame), now, excludedIn(frameId))
    readAgainFrom(frameId)
  }

  /** The instances of the component services `done`'s steps provided, by key. */
  const instancesOf = (done: Steps): Readonly<Record<string, unknown>> =>
    Object.fromEntries(
      done.owned.map((key) => [
        key.key,
        Option.getOrThrowWith(
          tree.findFrom(done.node)(key),
          () => new Error(`${key.key} is provided by no component above this one.`),
        ),
      ]),
    )

  /** The node `frame`'s last step left, when every instance is made where its steps put it. */
  const madeNode = (frame: FrameEntry): string | undefined =>
    frame.members
      .flatMap((member) => member.steps)
      .reduce<string | undefined>((parent, step) => {
        if (parent === undefined) return parent
        const made = Option.getOrUndefined(HashMap.get(frame.nodes, step))
        return made?.entered === parent ? made.left : undefined
      }, nodeAbove(frame))

  /**
   * The node `frame` is drawn under, the frame above's (node): one whose view has not read it yet
   * built for it, so a build failing there for a service nothing provides says a part of that
   * composition drawn after `frame` may provide it (a component between its steps drawing `frame`
   * before the part, its outer steps built without the part's services, the error advises to mark
   * or declare what that part provides).
   */
  const nodeAbove = (frame: FrameEntry): string => {
    try {
      return node(frame.above)
    } catch (error) {
      if (!(error instanceof ServiceBuildError)) throw error
      const missing = missingOf(error)
      const aboveId = frameIdOf(frame.above)
      const above = aboveId === undefined ? undefined : frameOf(aboveId)
      const owner = above?.members.find((member) => member.token === aboveId)
      const drawn = frame.members.find((member) => member.joined === 0)
      if (
        missing === undefined ||
        owner === undefined ||
        drawn === undefined ||
        above === undefined ||
        above.read
      )
        throw error
      throw new ServiceBuildError(
        `${error.message} It was built early, for ${nameOf(drawn)}, drawn inside ${nameOf(owner)} before its view read its services: a part of ${nameOf(owner)}'s composition a component between its steps draws after ${nameOf(drawn)} joins it only once drawn, so what that part provides (${missing}) is not there yet. Draw that part before anything reading the composition, or keep components out from between its steps (react-runtime/composition-order).`,
        { cause: error },
      )
    }
  }

  const node = (id: string): string => {
    const entry = entryOf(id)
    if (entry === undefined) return id
    if (entry.kind === "fixed") return entry.node
    const frameId = entry.kind === "frame" ? id : entry.frame
    const frame = frameOf(frameId)
    if (frame === undefined) return id
    return (
      madeNode(frame) ?? applied(frameId, frame, entry.kind === "copy" ? entry : undefined).node
    )
  }

  /**
   * The nearest frame from `id` up holding `component` (the nearest at all for none), and the
   * copy `id` is, if it is one of that frame's.
   */
  const propsFrame = (
    id: string,
    component: object | undefined,
  ): { readonly frameId: string; readonly copy: CopyEntry | undefined } | undefined => {
    const entry = entryOf(id)
    if (entry === undefined) return undefined
    if (entry.kind === "fixed") return propsFrame(entry.above, component)
    const frameId = entry.kind === "frame" ? id : entry.frame
    const frame = frameOf(frameId)
    if (frame === undefined) return propsFrame(entry.above, component)
    if (component !== undefined && frame.members.every((member) => !readsAs(member, component)))
      return propsFrame(frame.above, component)
    return { frameId, copy: entry.kind === "copy" ? entry : undefined }
  }

  /** Frame `frameId`'s listeners told of a change: each reads again what it watches. */
  const told = (frameId: string): void => {
    const listening = Option.getOrElse(
      HashMap.get(MutableRef.get(listeners), frameId),
      (): ReadonlyArray<() => void> => [],
    )
    listening.forEach((listener) => {
      listener()
    })
  }

  /** Frame `frameId`'s Bindings (scopes.ts), made the first time. */
  const bindingsOf = (frameId: string): Bindings => {
    const frame = frameOf(frameId)
    if (frame?.bindings !== undefined) return frame.bindings
    const made = bindingsTable()
    changedFrame(frameId, (kept) => ({ ...kept, bindings: made }))
    return made
  }

  /** Frame `frameId`'s props handle, made from its parts' callers' props the first time. */
  const handleOf = (frameId: string): PropsHandle => {
    const frame = frameOf(frameId)
    if (frame?.handle !== undefined) return frame.handle
    const made = propsHandle(frame === undefined ? {} : callers(frame, undefined))
    changedFrame(frameId, (kept) => ({ ...kept, handle: made }))
    return made
  }

  /**
   * Frame `frameId`'s instances' props (propsRef) made its parts' committed callers'
   * props, merged, where they changed: written after a commit alone (publish).
   */
  const followProps = (frameId: string): void => {
    const frame = frameOf(frameId)
    const handle = frame?.handle
    if (frame === undefined || handle === undefined) return
    const merged = callers(frame, undefined)
    if (!sameProps(handle.current(), merged)) handle.publish(merged)
  }

  /**
   * Frame `frameId`'s parts' callers' props changed by `change`: its instances' props follow
   * them, a step following them (a class a prop picks, an includeIf) applied again, its readers'
   * version raised if what the steps provide changed, and its readers told.
   */
  const callersChanged = (frameId: string, change: () => void): void => {
    const frame = frameOf(frameId)
    if (frame === undefined) return
    const follows = frame.members.some((one) =>
      one.steps.some((step) => step.followsProps === true),
    )
    const before = follows ? applied(frameId, frame, undefined).instances : undefined
    change()
    followProps(frameId)
    const now = frameOf(frameId)
    if (
      follows &&
      (before === undefined ||
        now === undefined ||
        !sameProps(before, applied(frameId, now, undefined).instances))
    )
      raised(frameId)
    told(frameId)
  }

  /**
   * Copy `token` standing in the place of the member of its composition gone from its frame, if
   * one is: a part keyed by its props between the steps, a new key drawing a new instance while the
   * old is still mounted, would otherwise be a copy for good, the gone member's props winning over
   * its own in the instances' propsRef. Drawn as a copy still (its provider kept, so its view is
   * not remounted), it is the frame's part from then on: its props the member's, published as a
   * part's.
   */
  const standIn = (token: string, copy: CopyEntry): void => {
    const frame = frameOf(copy.frame)
    // A member gone, or one that never committed (drawn by a render React threw away): standIn runs
    // once a copy committed (commit) or mounted, after its commit's layout effects, so a member
    // committing with it is marked committed and keeps its place (a part drawn twice).
    const gone = frame?.members.find(
      (member) =>
        (member.state === "gone" || (member.state === "drawn" && !member.committed)) &&
        drawnAs(member, copy.composition),
    )
    if (gone === undefined || gone.token === copy.frame) return
    callersChanged(copy.frame, () => {
      changedFrame(copy.frame, (kept) => ({
        ...kept,
        members: kept.members.map((member) =>
          member.token === gone.token
            ? { ...member, token, caller: copy.caller, state: "mounted", committed: true }
            : member,
        ),
      }))
      indexed(gone.token, undefined)
      indexed(token, copy.frame)
    })
  }

  /** Frame `frameId`'s version raised: what its readers read changed. */
  const raised = (frameId: string): void => {
    changedFrame(frameId, (frame) => ({ ...frame, version: frame.version + 1 }))
  }

  /**
   * What frame `frameId`'s steps declare for the app (Step.roots) declared, as it is placed, a part
   * joins it, or it is placed again (renewed, refreshed): each built only when a service of its
   * composition first reads it, never up front (a root provider with keepAlive included). In any
   * order, resolved on demand: all declared before any is
   * built, so one reading another, in any of the frame's steps and parts, builds it as it reads it
   * (scopes.ts); a cycle among them fails, naming it.
   */
  const declareRoots = (frameId: string): void => {
    provisionsOf(frameId).forEach(({ service }) => {
      tree.declare(service)
    })
  }

  /** Whether one of frame `frameId`'s steps makes something as its component mounts (Step.eager). */
  const eagerIn = (frameId: string): boolean => {
    const frame = frameOf(frameId)
    if (frame === undefined) return false
    const caller = callers(frame, undefined)
    return frame.members.some((member) =>
      member.steps.some((step) => step.eager?.({ caller }) ?? false),
    )
  }

  /** What frame `frameId`'s steps and parts provide for the app (Step.roots), none for no frame. */
  const provisionsOf = (frameId: string): ReadonlyArray<RootProvision> => {
    const frame = frameOf(frameId)
    if (frame === undefined) return []
    const caller = callers(frame, undefined)
    return frame.members.flatMap((member) =>
      member.steps.flatMap((step) => step.roots?.({ caller }) ?? []),
    )
  }

  /**
   * `placing` as a member or a copy in the frame it is drawn in, if it is a part of it: handed one
   * of its parts' tokens (see above). Else none: a frame of its own.
   */
  const joined = (placing: Placing): Role | undefined => {
    const frameId = frameIdOf(placing.above)
    const frame = frameId === undefined ? undefined : frameOf(frameId)
    if (
      frameId === undefined ||
      frame === undefined ||
      frame.members.every((member) => member.token !== placing.handed)
    )
      return undefined
    const holder = frame.members.find((member) => drawnAs(member, placing.composition))
    if (holder?.state === "gone") {
      changedFrame(frameId, (kept) => ({
        ...kept,
        members: kept.members.map((member) =>
          member.token === holder.token
            ? {
                ...member,
                token: placing.token,
                caller: placing.caller,
                state: "drawn",
                committed: false,
              }
            : member,
        ),
      }))
      indexed(holder.token, undefined)
      indexed(placing.token, frameId)
      declareRoots(frameId)
      return "member"
    }
    if (holder !== undefined) {
      set(placing.token, {
        kind: "copy",
        above: placing.above,
        frame: frameId,
        composition: placing.composition,
        caller: placing.caller,
        mounted: false,
        disposal: undefined,
      })
      return "copy"
    }
    if (frame.read) return undefined
    const member: Member = {
      token: placing.token,
      composition: placing.composition,
      earlier: [],
      extending: placing.extending ?? [],
      steps: placing.steps,
      caller: placing.caller,
      joined: Math.max(...frame.members.map((one) => one.joined)) + 1,
      state: "drawn",
      committed: false,
    }
    // Its steps before those of the part that handed it its token, as it is drawn inside it.
    const at = frame.members.findIndex((one) => one.token === placing.handed)
    changedFrame(frameId, (kept) => ({
      ...kept,
      members: [...kept.members.slice(0, at), member, ...kept.members.slice(at)],
    }))
    indexed(placing.token, frameId)
    declareRoots(frameId)
    return "member"
  }

  /** Entry `id`'s letting go: `disposal` in place of the one it had. */
  const scheduled = (id: string, disposal: Entry["disposal"]): void => {
    MutableRef.update(entries, (all) =>
      HashMap.modify(all, id, (entry) => {
        if (entry.disposal !== undefined) clearTimeout(entry.disposal)
        return { ...entry, disposal }
      }),
    )
  }
  /** Frame `id`'s instances let go. */
  const released = (id: string): void => {
    const frame = frameOf(id)
    if (frame !== undefined) madeIds(frame).forEach(tree.releaseNode)
  }
  /** Entry `id` gone, a frame's parts' tokens with it. */
  const removed = (id: string): void => {
    released(id)
    frameOf(id)?.members.forEach((member) => {
      indexed(member.token, undefined)
    })
    MutableRef.update(entries, HashMap.remove(id))
  }
  /**
   * Frame `id`, drawn by a render React threw away, let go now (commit): its instances closed
   * whatever their disposeAfter (Tree's disposeNode; a frame drawn in it was built under them and
   * goes with them), its entry and its parts' tokens with it.
   */
  const discarded = (id: string): void => {
    const frame = frameOf(id)
    if (frame === undefined) return
    madeIds(frame).forEach(tree.disposeNode)
    frame.members.forEach((member) => {
      indexed(member.token, undefined)
    })
    MutableRef.update(entries, HashMap.remove(id))
  }
  /**
   * The frames drawn by renders React threw away before frame `frameId` committed: of its
   * composition (its owner's, or one it was before a refresh), drawn in the frame it is drawn in,
   * placed before it and never committed.
   */
  const thrownAway = (frameId: string): ReadonlyArray<string> => {
    const frame = frameOf(frameId)
    const owner = frame?.members.find((member) => member.token === frameId)
    return frame === undefined || owner === undefined
      ? []
      : [...HashMap.entries(MutableRef.get(entries))]
          .filter(
            ([id, entry]) =>
              id !== frameId &&
              entry.kind === "frame" &&
              !entry.committed &&
              entry.above === frame.above &&
              entry.placed < frame.placed &&
              entry.members.some(
                (member) =>
                  member.token === id &&
                  (drawnAs(member, owner.composition) || drawnAs(owner, member.composition)),
              ),
          )
          .map(([id]) => id)
  }
  /**
   * The entries whose component's state React let go of (instance): each removed. A member's its
   * frame keeps, gone: a copy mounted now stands in its place, else the next instance takes it. A
   * part whose render React threw away is stood in for as its retry commits (commit), not left to
   * this, which no runtime promises to run.
   */
  const collected = new FinalizationRegistry<string>((token) => {
    removed(token)
    const frameId = partOf(token)
    if (frameId === undefined || frameId === token) return
    stateOf(token, "gone")
    const copy = [...HashMap.values(MutableRef.get(entries))].find(
      (entry): entry is CopyEntry =>
        entry.kind === "copy" && entry.frame === frameId && entry.mounted,
    )
    const id =
      copy === undefined
        ? undefined
        : [...HashMap.entries(MutableRef.get(entries))].find(([, entry]) => entry === copy)?.[0]
    if (copy !== undefined && id !== undefined) standIn(id, copy)
  })
  const stateOf = (token: string, state: Member["state"]): void => {
    const frameId = partOf(token)
    if (frameId !== undefined)
      changedFrame(frameId, (frame) => ({
        ...frame,
        members: frame.members.map((member) =>
          member.token === token ? { ...member, state } : member,
        ),
      }))
  }

  /** Whether `id`, an entry's id or the id it is drawn in, is frame `frameId` or below it. */
  const within = (id: string, frameId: string): boolean => {
    if (id === frameId) return true
    const entry = entryOf(id)
    if (entry === undefined) return false
    if (entry.kind === "copy" && entry.frame === frameId) return true
    return within(entry.above, frameId)
  }

  /**
   * Frame `frameId` and every frame below it read again: their versions raised and their readers
   * told, after the render placing them (a store changed in render would tear it), so each reads
   * its instances anew and a step whose parent node changed makes its own over the new one.
   */
  const readAgainFrom = (frameId: string): void => {
    queueMicrotask(() => {
      const below = [...HashMap.entries(MutableRef.get(entries))]
        .filter(([id, entry]) => entry.kind === "frame" && within(id, frameId))
        .map(([id]) => id)
      below.forEach(raised)
      below.forEach(told)
    })
  }

  /**
   * `placing` drawn as a composed component other than the one its token was placed as: Fast
   * Refresh swapped its component for the one its edited module made, keeping its state, the
   * token with it. The part is drawn as the edited composition from then on, its steps the
   * edited ones, which take over the instances the old steps made, each step those of the step in
   * its place: Fast Refresh keeps state, so it keeps service instances too, and edited service
   * code reaches the instances made after it alone. A step the edit took away lets go of its
   * instances; one it added makes its own at the next read. The frame and every frame below read
   * again, finding what they read.
   * Its view's React state stays (withComponentProviders draws it with no wrapper of its own,
   * which a refresh would replace). A copy is drawn as the edited composition too. Development
   * alone: no composed component changes otherwise.
   */
  const refreshed = (placing: Placing): void => {
    const own = entryOf(placing.token)
    if (own?.kind === "copy") {
      if (own.composition !== placing.composition)
        set(placing.token, { ...own, composition: placing.composition })
      // One standing in a gone member's place (standIn) is swapped as that member, below.
      if (partOf(placing.token) === undefined) return
    }
    const frameId = partOf(placing.token)
    const frame = frameId === undefined ? undefined : frameOf(frameId)
    const member = frame?.members.find((one) => one.token === placing.token)
    if (
      frameId === undefined ||
      frame === undefined ||
      member === undefined ||
      member.composition === placing.composition
    )
      return
    const old = new Set<Step>(member.steps)
    // Each edited step over the instances of the old step in its place; the old steps' past the
    // edited ones' let go.
    const carried = placing.steps.flatMap((step, index) => {
      const before = member.steps[index]
      const made =
        before === undefined ? undefined : Option.getOrUndefined(HashMap.get(frame.nodes, before))
      return made === undefined ? [] : [[step, made] as const]
    })
    member.steps
      .slice(placing.steps.length)
      .flatMap((step) => Option.toArray(HashMap.get(frame.nodes, step)))
      .flatMap((made) => Array.from(HashMap.values(made.instances), (instance) => instance.id))
      .forEach(tree.releaseNode)
    changedFrame(frameId, (kept) => ({
      ...kept,
      members: kept.members.map((one) =>
        one.token === placing.token
          ? {
              ...one,
              composition: placing.composition,
              earlier: [...one.earlier, one.composition],
              extending: placing.extending ?? [],
              steps: placing.steps,
            }
          : one,
      ),
      nodes: HashMap.union(
        HashMap.filter(kept.nodes, (_, step) => !old.has(step)),
        HashMap.fromIterable(carried),
      ),
    }))
    declareRoots(frameId)
    readAgainFrom(frameId)
  }

  /** The member with token `token` of frame `frameId` committed (Frames' commit). */
  const committedPart = (frameId: string, token: string): void => {
    changedFrame(frameId, (kept) => ({
      ...kept,
      members: kept.members.map((member) =>
        member.token === token ? { ...member, committed: true } : member,
      ),
    }))
  }

  /** `placing` as the owner of a new frame, a member of the one it is drawn in, or a copy. */
  const place = (placing: Placing): Role => {
    refreshed(placing)
    // Drawn again: its place as it was, its caller's props what it published (publish).
    if (entryOf(placing.token)?.kind === "copy") return "copy"
    const frameId = partOf(placing.token)
    if (frameId !== undefined) return frameId === placing.token ? "owner" : "member"
    const role = joined(placing)
    if (role !== undefined) return role
    set(placing.token, {
      kind: "frame",
      above: placing.above,
      members: [
        {
          token: placing.token,
          composition: placing.composition,
          earlier: [],
          extending: placing.extending ?? [],
          steps: placing.steps,
          caller: placing.caller,
          joined: 0,
          state: "drawn",
          committed: false,
        },
      ],
      nodes: HashMap.empty(),
      read: false,
      version: 0,
      generation: crypto.randomUUID(),
      handle: undefined,
      bindings: undefined,
      included: undefined,
      placed: MutableRef.incrementAndGet(placings),
      committed: false,
      disposal: undefined,
    })
    indexed(placing.token, placing.token)
    declareRoots(placing.token)
    return "owner"
  }

  /**
   * The caller's props the instance with token `token` committed (Frames' publish): kept, its
   * frame's version raised and its readers told when they differ from those it had.
   */
  const committed = (token: string, caller: object): void => {
    const own = entryOf(token)
    const copy = own?.kind === "copy" ? own : undefined
    const frameId = copy?.frame ?? partOf(token)
    const frame = frameId === undefined ? undefined : frameOf(frameId)
    if (frameId === undefined || frame === undefined) return
    // A part, or a copy standing in a gone part's place (standIn).
    const member = frame.members.find((one) => one.token === token)
    const was = member?.caller ?? copy?.caller
    if (was === undefined) return
    if (sameProps(was, caller)) {
      // Its own unchanged, but a part taking a gone part's place records its caller's props as
      // it is drawn (place), which its instances' props have not taken yet.
      if (member !== undefined) followProps(frameId)
      return
    }
    const recorded = (): void => {
      if (copy !== undefined) set(token, { ...copy, caller })
    }
    // A copy's own props: its view's alone, drawn again with them by its composed component.
    if (member === undefined) {
      recorded()
      told(frameId)
      return
    }
    // What its readers read before: the services alone, which no prop changes (its view is
    // drawn again with the props by its composed component, told below) but a step's following
    // them (a class a prop picks, an includeIf), its frame's steps applied again for it alone, a
    // copy keeping its frame's. withProps' compositions alike, so an includeIf or a binding over a
    // withProps' prop follows it.
    callersChanged(frameId, () => {
      recorded()
      changedFrame(frameId, (kept) => ({
        ...kept,
        members: kept.members.map((one) => (one.token === token ? { ...one, caller } : one)),
      }))
    })
  }

  /** The caller's props the instance with token `token` committed (Frames' callerOf). */
  const callerOf = (token: string): object | undefined => {
    const own = entryOf(token)
    if (own?.kind === "copy") return own.caller
    const frameId = partOf(token)
    return frameId === undefined
      ? undefined
      : frameOf(frameId)?.members.find((member) => member.token === token)?.caller
  }

  return {
    place,
    renewed: (placing) => {
      place(placing)
      const frameId = partOf(placing.token) ?? frameIdOf(placing.token)
      if (frameId === undefined) return
      declareRoots(frameId)
      // What its steps make `eager` made again now, read or not, as its first mount made it.
      if (eagerIn(frameId)) node(frameId)
      raised(frameId)
      told(frameId)
    },
    publish: committed,
    callerOf,
    partFrame: (token) => {
      const own = entryOf(token)
      return own?.kind === "copy" ? own.frame : partOf(token)
    },
    frameOf: (id, component) =>
      component === undefined ? frameIdOf(id) : propsFrame(id, component)?.frameId,
    version: (frameId) => {
      const frame = frameOf(frameId)
      return frame === undefined ? "none" : `${frame.generation}:${String(frame.version)}`
    },
    subscribe: (frameId, listener) => {
      MutableRef.update(listeners, (all) =>
        HashMap.set(all, frameId, [
          ...Option.getOrElse(HashMap.get(all, frameId), (): ReadonlyArray<() => void> => []),
          listener,
        ]),
      )
      // A frame's entry goes with its last listener (no emptied list stays behind).
      return () => {
        MutableRef.update(listeners, (all) => {
          const left = Option.getOrElse(
            HashMap.get(all, frameId),
            (): ReadonlyArray<() => void> => [],
          ).filter((one) => one !== listener)
          return left.length === 0 ? HashMap.remove(all, frameId) : HashMap.set(all, frameId, left)
        })
      }
    },
    registerFixed: (fixed, above) => {
      if (entryOf(fixed) === undefined)
        set(fixed, { kind: "fixed", above, node: fixed, disposal: undefined })
    },
    node,
    read: (id) => {
      const frameId = frameIdOf(id)
      const frame = frameId === undefined ? undefined : frameOf(frameId)
      if (frameId === undefined || frame === undefined) return
      if (!frame.read) changedFrame(frameId, (kept) => ({ ...kept, read: true }))
      const from = node(id)
      const current = frameOf(frameId) ?? frame
      return {
        from,
        to: nodeAbove(frame),
        provided: new Set([...HashMap.values(current.nodes)].flatMap((made) => made.provided)),
      }
    },
    nodesOf: (token) => {
      const frameId = frameIdOf(token) ?? partOf(token)
      const frame = frameId === undefined ? undefined : frameOf(frameId)
      return frame === undefined ? [] : madeIds(frame)
    },
    failed: (token) => {
      if (!tree.anyFailed()) return
      const frameId = frameIdOf(token) ?? partOf(token)
      const frame = frameId === undefined ? undefined : frameOf(frameId)
      return frame === undefined
        ? undefined
        : madeIds(frame)
            .map(tree.failureOf)
            .find((one) => one !== undefined)
    },
    mounted: (token) => {
      const frameId = frameIdOf(token) ?? partOf(token)
      const frame = frameId === undefined ? undefined : frameOf(frameId)
      if (frame === undefined && entryOf(token) === undefined) return false
      stateOf(token, "mounted")
      const own = entryOf(token)
      if (own !== undefined) scheduled(token, undefined)
      if (own?.kind === "copy") {
        set(token, { ...own, mounted: true })
        standIn(token, { ...own, mounted: true })
      }
      if (frameId === undefined || frame === undefined) return true
      if (madeIds(frame).every(tree.alive)) {
        // What its steps make `eager` made now, read or not: its steps applied, as a read would.
        if (eagerIn(frameId)) node(frameId)
        return true
      }
      // An instance let go while its component was not mounted: the frame's made again as read.
      changedFrame(frameId, (kept) => ({
        ...kept,
        nodes: HashMap.empty(),
        read: false,
        bindings: undefined,
      }))
      raised(frameId)
      told(frameId)
      return false
    },
    commit: (token) => {
      const own = entryOf(token)
      // A copy: once every layout effect of its commit ran, it takes the place of a member of its
      // composition that never committed (drawn by a render React threw away).
      if (own?.kind === "copy") {
        queueMicrotask(() => {
          const copy = entryOf(token)
          if (copy?.kind === "copy") standIn(token, copy)
        })
        return
      }
      const part = partOf(token)
      if (part !== undefined && part !== token) committedPart(part, token)
      const frame = frameOf(token)
      if (frame === undefined || frame.committed) return
      changedFrame(token, (kept) => ({ ...kept, committed: true }))
      // Right after the commit, before the browser paints: every layout effect of it has run, so a
      // frame of its composition committing with it is marked committed, wherever it stands.
      queueMicrotask(() => {
        thrownAway(token).forEach(discarded)
      })
    },
    unmounted: (token) => {
      stateOf(token, "gone")
      const entry = entryOf(token)
      if (entry === undefined) return
      if (entry.kind === "copy") set(token, { ...entry, mounted: false })
      // An owner gone: its instances let go now, kept again if it mounts within their time.
      released(token)
      // Its entry goes with its component's state (instance); a test's Provide's a moment after.
      if (entry.kind === "fixed")
        scheduled(
          token,
          setTimeout(() => {
            removed(token)
          }, LET_GO_AFTER),
        )
    },
    instance: () => {
      const held = { token: crypto.randomUUID() }
      collected.register(held, held.token)
      return held
    },
  }
}

/** The compositions' frames (Frames), a service of the app's root runtime over its scope tree. */
export class Compositions extends Context.Service<Compositions, Frames>()(
  "@react-runtime/core/tree/compositions",
) {
  static readonly layer: Layer.Layer<Compositions, never, ComponentTree> = Layer.effect(
    Compositions,
    Effect.gen(function* () {
      const tree = yield* ComponentTree
      const entries = MutableRef.make(HashMap.empty<string, Entry>())
      const parts = MutableRef.make(HashMap.empty<string, string>())
      const listeners = MutableRef.make(HashMap.empty<string, ReadonlyArray<() => void>>())
      // The entries' timers cleared as the root closes: a test's Provide gone just before its root
      // would otherwise keep the frames reachable for their second.
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          ;[...HashMap.values(MutableRef.get(entries))].forEach((entry) => {
            if (entry.disposal !== undefined) clearTimeout(entry.disposal)
          })
          MutableRef.set(entries, HashMap.empty())
        }),
      )
      return framesOf(tree, entries, parts, listeners)
    }),
  )
}

/**
 * What the app's root runtime holds for its components: the scope tree and the compositions'
 * frames over it. The app adds its global layer (main.tsx), whose services any component's layer
 * may require.
 */
export const ROOT_LAYER: Layer.Layer<ComponentTree | Compositions> = Compositions.layer.pipe(
  Layer.provideMerge(ComponentTree.layer),
)

/** A runtime of the root layer, with whatever else the app gives it. */
export type RootRuntime = ManagedRuntime.ManagedRuntime<ComponentTree | Compositions, never>
