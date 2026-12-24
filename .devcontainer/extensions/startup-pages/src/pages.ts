/** A page of the startupPages.pages setting, read. */
export interface Page {
  readonly url: string
  readonly title: string
  readonly port: string
  readonly probe: string
  readonly forward: boolean
  readonly startup: boolean
  readonly theme: string
  readonly space: string
  readonly focus: string
}

/** Whether a setting's value is given: any value but false, 0, "", null or undefined. */
const given: (value: unknown) => boolean = Boolean

/** `key` of `value` when it is an object: a setting's field, read without trusting it. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

/**
 * The pages to open, read from the startupPages.pages setting. An entry without a usable
 * http(s) url is skipped and reported, so one typo does not stop the others.
 */
export function readPages(entries: unknown): { pages: Array<Page>; problems: Array<string> } {
  const list: ReadonlyArray<unknown> = Array.isArray(entries) ? entries : []
  const read = list.map(readPage)
  return {
    pages: read.map((entry) => entry.page).filter((page) => page !== undefined),
    problems: read.flatMap((entry) => entry.problems),
  }
}

/** One entry of the setting: its page, unless it is skipped, and what is reported of it. */
function readPage(entry: unknown): {
  readonly page?: Page
  readonly problems: ReadonlyArray<string>
} {
  const url = URL.parse(String(field(entry, "url")))
  if (url === null) return { problems: [`skipping ${JSON.stringify(entry)}: no valid url`] }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { problems: [`skipping ${url.href}: only http and https pages can be opened`] }
  }
  const title = field(entry, "title")
  const probe = field(entry, "probe")
  const theme = addressFor("theme", field(entry, "theme"), url)
  const space = addressFor("space", field(entry, "space"), url)
  const focus = addressFor("focus", field(entry, "focus"), url)
  return {
    page: {
      url: url.href,
      title: typeof title === "string" ? title : "",
      port: url.port,
      probe: given(probe) ? String(probe) : probeFor(url),
      // Off for a port that reaches the local machine without VS Code, such as one
      // published by Docker: the page is not waited on, nor its port forwarded, by VS Code.
      forward: field(entry, "forward") !== false,
      // Off for a page opened only by hand (Startup Pages: Open Page), not at startup.
      startup: field(entry, "startup") !== false,
      theme: theme.address,
      space: space.address,
      focus: focus.address,
    },
    problems: [...theme.problems, ...space.problems, ...focus.problems],
  }
}

/**
 * An address on the page's server, the `theme` it is told VS Code's color theme at, the
 * `space` it is told Space at or the `focus` it asks for the keyboard at, or "" for none. One
 * that is not an http(s) address is reported and dropped; the page still opens.
 */
function addressFor(
  name: string,
  value: unknown,
  url: URL,
): { readonly address: string; readonly problems: ReadonlyArray<string> } {
  const text = String(value)
  if (value == null || value === "") return { address: "", problems: [] }
  const address = URL.parse(text)
  if (address !== null && (address.protocol === "http:" || address.protocol === "https:")) {
    return { address: address.href, problems: [] }
  }
  return {
    address: "",
    problems: [`${url.href}: ignoring ${name} ${JSON.stringify(value)}: not an http(s) address`],
  }
}

/**
 * The extension runs on the workspace side, so it reaches the server directly. A server bound
 * to 127.0.0.1 alone refuses a connection that localhost resolves to ::1, so the probe asks
 * 127.0.0.1; the tab still opens `localhost`, the address VS Code forwards.
 */
export function probeFor(url: URL): string {
  const probe = new URL(url.href)
  if (probe.hostname === "localhost") probe.hostname = "127.0.0.1"
  return probe.href
}
