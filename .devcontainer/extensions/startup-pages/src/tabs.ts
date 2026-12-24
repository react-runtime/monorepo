import type { Page } from "./pages.ts"

/** What is read of a tab: its label and its input (a vscode.Tab's, or a test's). */
export interface TabLike {
  readonly label: string
  readonly input?: unknown
}

/** What is read of a page to match its tabs. */
export type PageMatch = Pick<Page, "title" | "port">

/** Whether a value is given: any value but false, 0, "", null or undefined. */
const given: (value: unknown) => boolean = Boolean

/** `key` of `value` when it is an object: a tab input's field, read without trusting it. */
function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
}

/**
 * Whether a tab already shows `page`. VS Code's integrated browser, which simpleBrowser.show
 * hands off to where it exists, titles its tab with the page's <title>, or with the address
 * while it loads; the address is matched by its port. A Simple Browser tab is a webview whose
 * viewType names it, labelled "Simple Browser" whatever it shows, and there is only ever one,
 * so it counts as the page only when a single page is configured (`onlyPage`).
 */
export function showsPage(
  tab: TabLike,
  page: PageMatch,
  { onlyPage = true }: { readonly onlyPage?: boolean } = {},
): boolean {
  const { label } = tab
  if (page.title !== "" && label === page.title) return true
  const port = new RegExp(String.raw`:${page.port}(?!\d)`, "u")
  if (page.port !== "" && port.test(label)) return true
  if (!onlyPage) return false
  return isSimpleBrowser(tab)
}

/**
 * The plain Simple Browser's tab, a webview, which loads the page afresh whenever
 * simpleBrowser.show shows it the page again.
 */
export function isSimpleBrowser(tab: TabLike): boolean {
  const viewType = field(tab.input, "viewType")
  return typeof viewType === "string" && viewType.includes("simpleBrowser")
}

export function findPageTabs<T extends TabLike>(
  groups: ReadonlyArray<{ readonly tabs: ReadonlyArray<T> }>,
  page: PageMatch,
  options?: { readonly onlyPage?: boolean },
): Array<T> {
  return groups.flatMap((group) => group.tabs.filter((tab) => showsPage(tab, page, options)))
}

/**
 * What to do once the server answers and its port is forwarded. A tab labelled with the page's
 * <title> has loaded the page, and is kept. Any other tab showing it has not: VS Code restores
 * the tab labelled with its address, and the label stays the address when the load fails. It
 * fails when the tab loads before the port is forwarded, even with the server already up:
 * after a rebuild a tab came back as "127.0.0.1:8765" five seconds after the
 * server started, and no request from it reached the server. Such tabs are closed and the page
 * is opened afresh. The plain Simple Browser's tab never shows the title, so it is always
 * replaced, which reloads it.
 */
export function plan<T extends TabLike>(
  page: Pick<Page, "title">,
  pageTabs: ReadonlyArray<T>,
): { close: Array<T>; open: boolean } {
  const loaded = pageTabs.filter((tab) => page.title !== "" && tab.label === page.title)
  return { close: pageTabs.filter((tab) => !loaded.includes(tab)), open: loaded.length === 0 }
}

/** What the log records about a tab: enough to see how a page's tab presents itself. */
export function describeTab(tab: TabLike): {
  label: string
  input: string
  viewType: unknown
  uri: string | undefined
} {
  const input: unknown = given(tab.input) ? tab.input : {}
  const made = field(input, "constructor")
  const uri = field(input, "uri")
  return {
    label: tab.label,
    input: typeof made === "function" ? made.name : typeof input,
    viewType: field(input, "viewType"),
    uri: given(uri) ? String(uri) : undefined,
  }
}
