import { Cause } from "effect"

// What the tree says when a service it builds fails (a make that waits is refused rather than
// suspended on). A build
// runs synchronously, as its component is drawn: Effect's own errors there named only what went
// wrong ("An asynchronous Effect was executed with Effect.runSync", "Service not found: K"), never
// the service being built or the component it was built for. The tree now throws one error naming
// both, with what to do, Effect's own as its cause.

/**
 * An error about a service the tree builds, naming the service and its component. A build over
 * one that fails with it (a shared service read in another's build) throws it on as it is.
 */
export class ServiceBuildError extends Error {
  override readonly name = "ServiceBuildError"
}

/** What a build is for, named in the error it throws: the service, and the component providing it. */
export interface BuildOrigin {
  /** The service's key. */
  readonly service: string
  /** The component providing it, as React's tools name it. */
  readonly component: string
  /**
   * What to say of a service it reads from above that nothing above provides: the compositions
   * providing it, as they are noted (withComponentProviders' providerSaid).
   */
  readonly above?: (missing: string) => string
}

/** What Effect says of a service read that the build's context lacks, the service's key in it. */
const MISSING = /^Service not found: (?<key>.+)$/u

/**
 * The key of the service `error`'s build read that nothing it was built over provided, when that
 * failed it (buildError's, Effect's own words its cause).
 */
export const missingOf = (error: ServiceBuildError): string | undefined =>
  MISSING.exec(messageOf(error.cause))?.groups?.key

/** An error's own words, whatever was thrown. */
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

/**
 * What a read service is, as far as the reader knows: `bound`, one with no layer of its own (an
 * abstract service, a plain tag), which a component binds to a class; `declared`, a class with a
 * layer, which a component declares; `unknown`, only its key known (Effect's "Service not found").
 */
export type ReadKind = "bound" | "declared" | "unknown"

/**
 * The words of a service made for the app (`service`, provided by `component`) reading `missing`,
 * which nothing it is built over provides: a component's service, one from above, or one its
 * component does not declare (one factory makes every service). What to do follows what
 * `missing` is (`kind`): one with no layer of its own is
 * bound, `configure(X, { service: Concrete })`, which declaring it would refuse.
 */
export const sharedMissing = (
  service: string,
  component: string,
  missing: string,
  kind: ReadKind = "unknown",
): string =>
  `${service}, provided for the app by ${component}, reads ${missing}, which nothing it is built over provides: a service made for the app sees the root's services and the shared services its component declares, no component's service and nothing from above. ${sharedFix(component, missing, kind)}, or provide the reader for each instance (withComponentProviders).`

/** What a component does for a shared service reading `missing`, as sharedMissing says it. */
const sharedFix = (component: string, missing: string, kind: ReadKind): string => {
  const declare = `Declare ${missing} with withRootProviders in ${component} (or carry it, in the reader's providers)`
  if (kind === "declared") return declare
  const bind = `bind it to a concrete class in ${component}'s withRootProviders, configure(${missing}, { service: Concrete }) (or carry that binding, in the reader's providers)`
  return kind === "bound"
    ? `${missing} has no layer of its own (an abstract service, or a plain tag): ${bind}`
    : `${declare}; one with no layer of its own (an abstract service, or a plain tag): ${bind}`
}

/**
 * The error of `origin`'s build failing with `cause`: the service and its component named, a
 * shared one's (`shared`, provided for the app) apart from a component's own; one already naming
 * them (ServiceBuildError) as it is.
 */
export const buildError = (
  origin: BuildOrigin | undefined,
  shared: boolean,
  cause: Cause.Cause<unknown>,
): Error => {
  const error = Cause.squash(cause)
  if (error instanceof ServiceBuildError) return error
  const service = origin?.service ?? "A service"
  const component = origin?.component ?? "its component"
  const made = shared
    ? `${service}, provided for the app by ${component},`
    : `${service}, made for ${component},`
  if (Cause.isAsyncFiberError(error))
    return new ServiceBuildError(
      `${made} waits on something as it is built: a service's make runs synchronously, as its component is drawn. Do the waiting in an atom the make creates (runtime.atom or runtime.fn), and read it with useAtomSuspense under a Suspense boundary.`,
      { cause: error },
    )
  const missing = MISSING.exec(messageOf(error))?.groups?.key
  if (missing !== undefined)
    return new ServiceBuildError(
      shared
        ? sharedMissing(service, component, missing)
        : `${made} reads ${missing}, which nothing it is built over provides. A shared service: declare it with withRootProviders in ${component}. An ancestor's service: ${origin?.above?.(missing) ?? "draw it under a component that provides it"}.`,
      { cause: error },
    )
  return new ServiceBuildError(`${made} failed as it was built: ${messageOf(error)}`, {
    cause: error,
  })
}
