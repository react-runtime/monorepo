import * as vscode from "vscode"
import { Effect, Exit, Ref, Scope } from "effect"
import { ToolError, serve, type Tool } from "common-mcp"

import { readPages, type Page } from "./pages.ts"
import { describeTab, findPageTabs, isSimpleBrowser, plan, showsPage } from "./tabs.ts"
import { followTold, postJson, themeKind } from "./theme.ts"
import { answers, getJson, waitForServer } from "./wait.ts"

/** What the extension logs to: its Output channel. */
type Log = vscode.LogOutputChannel

/** An error's message, or the error itself as text when it has none. */
function messageOf(error: unknown): string {
  const message: unknown =
    typeof error === "object" && error !== null && "message" in error ? error.message : undefined
  return typeof message === "string" ? message : String(error)
}

/**
 * Open each page in startupPages.pages once per window, like README.md at startup, unless a
 * tab already shows it. No VS Code setting can open a URL at startup, and portsAttributes'
 * "openPreview" opened a new tab on every port forward, so this runs the Simple Browser's own
 * command, after checking the open tabs.
 */
async function open(url: string): Promise<unknown> {
  return vscode.commands.executeCommand("simpleBrowser.show", url)
}

function configuredPages(log: Log): Array<Page> {
  const setting = vscode.workspace.getConfiguration("startupPages").get<unknown>("pages", [])
  const { pages, problems } = readPages(setting)
  problems.forEach((problem) => {
    log.warn(problem)
  })
  return pages
}

/**
 * Whether `page` is the only page opened at startup, which lets the plain Simple Browser's one
 * tab, labelled "Simple Browser" whatever it shows, count as it (findPageTabs). Pages opened
 * only by hand (`startup` off) are left out of the count: listing them changes nothing about
 * how the startup page's tab is found.
 */
function onlyPageOf(page: Page, pages: ReadonlyArray<Page>): boolean {
  return page.startup && pages.filter((other) => other.startup).length === 1
}

/** A page a command acts on, and whether it is the only page opened at startup. */
interface Picked {
  readonly page: Page
  readonly onlyPage: boolean
}

/**
 * The page a command acts on: the only one, or the one picked from a list when there are
 * several. Undefined when none is configured or the list is dismissed.
 */
async function pickPage(log: Log, placeholder: string): Promise<Picked | undefined> {
  const pages = configuredPages(log)
  const [first] = pages
  if (first === undefined) {
    void vscode.window.showInformationMessage("No pages are configured in startupPages.pages.")
    return undefined
  }
  if (pages.length === 1) return { page: first, onlyPage: onlyPageOf(first, pages) }
  const items = pages.map((page) => ({
    label: page.title === "" ? page.url : page.title,
    description: page.title === "" ? "" : page.url,
    page,
  }))
  const item = await vscode.window.showQuickPick(items, { placeHolder: placeholder })
  return item === undefined
    ? undefined
    : { page: item.page, onlyPage: onlyPageOf(item.page, pages) }
}

/**
 * Startup Pages: Open Page. A tab that has loaded the page is brought to the front, never joined by
 * a fresh one.
 */
async function openByHand(log: Log): Promise<void> {
  const picked = await pickPage(log, "Page to open")
  if (picked === undefined) return
  const { page, onlyPage } = picked
  const done = await openOnce(page, onlyPage, log, { reveal: true })
  if (done === "down") {
    void vscode.window.showErrorMessage(
      `${page.title === "" ? page.url : page.title}: its server does not answer at ${page.probe}; nothing opened.`,
    )
  }
}

async function reloadByHand(log: Log, browser: BrowserLogged): Promise<void> {
  const picked = await pickPage(log, "Page to reload")
  if (picked !== undefined) await reloadPage(picked.page, picked.onlyPage, log, browser)
}

/**
 * Open the page unless a tab has already loaded it, once its server answers and its port is
 * forwarded: the one way a page is opened, at startup, by hand (Open Page) and as the
 * open_page tool. `wait`: wait up to 20 minutes for the server (startup); without it, a server
 * that does not answer opens nothing. `reveal`: bring a tab that has loaded the page to the
 * front (by hand; the tool leaves the keyboard where it is). Answers "opened", "loaded" (a tab
 * had loaded it) or "down" (no server).
 */
async function openOnce(
  page: Page,
  onlyPage: boolean,
  log: Log,
  { wait = false, reveal = false }: { readonly wait?: boolean; readonly reveal?: boolean } = {},
): Promise<"opened" | "loaded" | "down"> {
  // Asked once by hand or by the tool, the server gets 3 s, as a busy one may need; waited on
  // at startup, each try 1 s.
  if (!(await answers(page.probe, wait ? 1000 : 3000))) {
    if (!wait) {
      log.info(`${page.url}: ${page.probe} does not answer; not opening`)
      return "down"
    }
    log.info(`${page.url}: ${page.probe} is not answering yet; waiting for it`)
    if (!(await waitForServer(page.probe, { attempts: 1200, intervalMs: 1000 }))) {
      log.warn(`${page.url}: no answer from ${page.probe} after 20 minutes; not opening`)
      return "down"
    }
  }
  // The server answering here is not the tab reaching it: the tab loads the page on the local
  // machine, through a port forward that may not exist yet when the window restores the tab.
  // asExternalUri resolves once the forward does. It also creates the forward, so a page whose
  // port reaches the local machine some other way (`forward` off, as when Docker publishes it)
  // skips it.
  if (page.forward) {
    const forwarded = await vscode.env.asExternalUri(vscode.Uri.parse(page.url))
    log.info(`${page.url}: server answers; forwarded to ${forwarded.toString()}`)
  } else {
    log.info(`${page.url}: server answers; its port is not forwarded by VS Code`)
  }
  const pageTabs = findPageTabs(vscode.window.tabGroups.all, page, { onlyPage })
  const todo = plan(page, pageTabs)
  if (todo.close.length > 0) {
    log.info(`${page.url}: replacing ${todo.close.length} tab(s) that have not loaded the page`)
    await vscode.window.tabGroups.close(todo.close)
  }
  if (!todo.open) {
    const loaded = pageTabs.filter((tab) => !todo.close.includes(tab))
    const tab = loaded.find((candidate) => candidate.isActive) ?? loaded[0]
    const shown = reveal && tab !== undefined && (await showTab(tab))
    const done = shown ? "brought it to the front" : "not opening another"
    log.info(`${page.url}: already loaded in tab "${page.title}"; ${done}`)
    return "loaded"
  }
  log.info(`${page.url}: opening`)
  await open(page.url)
  return "opened"
}

/**
 * Tell a page's server VS Code's color theme, at the page's `theme` address, so the page can
 * follow it: VS Code's browser tab reports the system's color scheme to the page, not VS
 * Code's theme. False when the server did not take it.
 */
async function tellTheme(page: Page, log: Log): Promise<boolean> {
  const kind = themeKind(vscode.window.activeColorTheme.kind)
  if (kind === null) return true
  try {
    const status = await postJson(page.theme, { kind })
    if (status >= 200 && status < 300) {
      log.info(`${page.theme}: told the theme is ${kind}`)
      return true
    }
    log.warn(`${page.theme}: told the theme is ${kind}; answered ${status}`)
  } catch (error) {
    log.warn(`${page.theme}: could not tell the theme is ${kind}: ${messageOf(error)}`)
  }
  return false
}

/**
 * Runs `poll` in its own fiber until `polls` closes (as the window does), its failure logged
 * under `where`: for work nothing awaits.
 */
function startPoll(poll: Effect.Effect<never>, where: string, polls: Scope.Scope, log: Log): void {
  const logged = Effect.catchDefect(poll, (defect) =>
    Effect.sync(() => {
      log.warn(`${where}: ${messageOf(defect)}`)
    }),
  )
  Effect.runFork(Effect.forkIn(logged, polls))
}

/**
 * Once the server answers, again on every theme change, and again whenever the server answers
 * that it holds no theme, as after a restart (followTold). Not awaited: each waits on its
 * server, in a fiber of `polls`, for as long as the window is open.
 */
function followTheme(
  pages: ReadonlyArray<Page>,
  context: vscode.ExtensionContext,
  polls: Scope.Scope,
  log: Log,
): void {
  const themed = pages.filter((page) => page.theme !== "")
  if (themed.length === 0) return
  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme(() => {
      themed.forEach((page) => {
        void tellTheme(page, log)
      })
    }),
  )
  themed.forEach((page) => {
    startPoll(
      followTold(page.theme, async () => tellTheme(page, log)),
      page.theme,
      polls,
      log,
    )
  })
}

/**
 * Space pressed in a page's tab while VS Code, not the page, has the keyboard. After a click
 * on the integrated browser's own toolbar, such as its reload button, the browser does not
 * hand the page the keyboard back, so keys typed then never reach it. The keybinding in
 * package.json fires only then (`browserFocused`, outside the address bar), and the press goes
 * to the page's `space` address for its server to pass on. Keys typed in the page itself stay
 * with the page: the integrated browser hands VS Code no plain key.
 */
async function relaySpace(log: Log): Promise<void> {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab
  const { pages } = readPages(
    vscode.workspace.getConfiguration("startupPages").get<unknown>("pages", []),
  )
  const page =
    tab === undefined
      ? undefined
      : pages.find(
          (candidate) =>
            candidate.space !== "" && showsPage(tab, candidate, { onlyPage: pages.length === 1 }),
        )
  if (page === undefined) return
  try {
    const status = await postJson(page.space, { key: " " })
    if (status < 200 || status >= 300) log.warn(`${page.space}: told Space; answered ${status}`)
  } catch (error) {
    log.warn(`${page.space}: could not tell Space: ${messageOf(error)}`)
  }
}

const NTH = Object.freeze([
  "First",
  "Second",
  "Third",
  "Fourth",
  "Fifth",
  "Sixth",
  "Seventh",
  "Eighth",
])

/** The command that focuses editor group `column` (1-based), if there is one. */
function focusGroupCommand(column: number): string | undefined {
  const nth = NTH[column - 1]
  return nth === undefined ? undefined : `workbench.action.focus${nth}EditorGroup`
}

/**
 * The requests a page's server counts at `address` (its `focus`), each handled by onRequest
 * as the count moves on: each GET, `?since=N`, answers once the count passes N, or unchanged
 * after a while. The first answer, and one after the server restarts, only sets the count. A
 * request that fails is logged, and the next one waited on. It never ends of itself: its
 * fiber is interrupted to stop it.
 */
function followCount(
  address: string,
  log: Log,
  onRequest: () => Promise<void>,
): Effect.Effect<never> {
  /** One ask, and the request handled if the count passed `seen`: the count seen then. */
  const step = (seen: number | null): Effect.Effect<number | null> =>
    Effect.gen(function* () {
      const asked = seen === null ? address : `${address}?since=${seen}`
      const answer = yield* Effect.promise(async () => getJson(asked, 60_000))
      const version: unknown =
        typeof answer === "object" && answer !== null && "version" in answer
          ? answer.version
          : undefined
      if (typeof version !== "number") {
        yield* Effect.sleep(5000)
        return seen
      }
      if (seen !== null && version > seen) {
        yield* Effect.promise(async () => {
          try {
            await onRequest()
          } catch (error) {
            log.warn(`${address}: ${messageOf(error)}`)
          }
        })
      }
      return version
    })
  // Each step's continuation is the next: the fiber's stack does not grow with the asks.
  const follow = (seen: number | null): Effect.Effect<never> => Effect.flatMap(step(seen), follow)
  return follow(null)
}

/**
 * The page's tab takes the keyboard when the page asks, after a reload made in it: VS Code's
 * toolbar buttons never take focus, so the keyboard stays in the terminal or editor it was in,
 * and only VS Code can hand it to the page. Focusing the tab's editor group focuses its
 * browser editor, which gives the page the keyboard.
 */
function followFocus(page: Page, onlyPage: boolean, log: Log): Effect.Effect<never> {
  return followCount(page.focus, log, async () => focusPage(page, onlyPage, log))
}

/** Whether the integrated browser's commands have been logged, which they are once. */
type BrowserLogged = Ref.Ref<boolean>

/** The integrated browser's commands, read anew each time and logged the first time. */
async function browserCommands(log: Log, logged: BrowserLogged): Promise<Array<string>> {
  const commands = await vscode.commands.getCommands(true)
  const found = commands.filter((name) => name.startsWith("workbench.action.browser."))
  if (!Effect.runSync(Ref.getAndSet(logged, true))) {
    log.info(`integrated browser commands: ${found.join(", ") || "none"}`)
  }
  return found
}

/**
 * A page's tab reloaded, by hand (Startup Pages: Reload Page) or by Claude (reload_page). A page
 * whose script never ran, as one served while its file was still being written, cannot reload
 * itself, nor can its server reach it to ask. The integrated browser's own reload runs on the tab,
 * made the active editor of its group. The browser's commands cannot be listed ahead of the window
 * that has them, so the command is looked up each time, and the browser's commands are logged once.
 * Without it the tab is replaced by a fresh one, which opens on the page's url, not the view it
 * showed. A Simple Browser tab loads the page afresh when shown it again. With no tab, the page is
 * opened.
 */
const BROWSER_RELOAD = "workbench.action.browser.reload"

async function reloadPage(
  page: Page,
  onlyPage: boolean,
  log: Log,
  browser: BrowserLogged,
): Promise<void> {
  const tabs = findPageTabs(vscode.window.tabGroups.all, page, { onlyPage })
  const tab = tabs.find((candidate) => candidate.isActive) ?? tabs[0]
  if (tab === undefined) {
    log.info(`${page.url}: no tab shows it to reload; opening it`)
    await open(page.url)
    return
  }
  if (isSimpleBrowser(tab)) {
    log.info(`${page.url}: reloading its Simple Browser tab`)
    await open(page.url)
    return
  }
  const commands = await browserCommands(log, browser)
  if (commands.includes(BROWSER_RELOAD) && (await showTab(tab))) {
    await vscode.commands.executeCommand(BROWSER_RELOAD)
    log.info(`${page.url}: reloaded its tab in editor group ${tab.group.viewColumn}`)
    return
  }
  log.info(`${page.url}: could not run ${BROWSER_RELOAD} on its tab; replacing the tab`)
  await vscode.window.tabGroups.close(tabs)
  await open(page.url)
}

/**
 * Makes `tab` the active editor: its group focused, then the group's editor at its place.
 * False when it could not be.
 */
async function showTab(tab: vscode.Tab): Promise<boolean> {
  const column = tab.group.viewColumn
  const index = tab.group.tabs.indexOf(tab)
  const focus = focusGroupCommand(column)
  if (focus === undefined || index === -1) return false
  await vscode.commands.executeCommand(focus)
  if (!tab.isActive)
    await vscode.commands.executeCommand("workbench.action.openEditorAtIndex", index)
  const group = vscode.window.tabGroups.activeTabGroup
  return group.viewColumn === column && group.activeTab?.label === tab.label
}

async function focusPage(page: Page, onlyPage: boolean, log: Log): Promise<void> {
  const tab = findPageTabs(vscode.window.tabGroups.all, page, { onlyPage }).find(
    (candidate) => candidate.isActive,
  )
  const column = tab?.group.viewColumn
  const focus = column === undefined ? undefined : focusGroupCommand(column)
  if (focus === undefined) {
    log.info(`${page.url}: asked for the keyboard, but no editor group shows its tab`)
    return
  }
  await vscode.commands.executeCommand(focus)
  log.info(`${page.url}: reloaded; focused its tab in editor group ${column}`)
}

// ------------------------------------------------------------------ MCP tools
// The pages as tools for Claude Code: an MCP server on 127.0.0.1:8891, .mcp.json's startup-pages,
// over the functions the commands and startup use.
const PORT = 8891

/** A page's name in a message: its title, else its address. */
const nameOf = (page: Page): string => (page.title === "" ? page.url : page.title)

/** A configured page by its title or address; the only one when none is named. */
function namedPage(log: Log, name: unknown): Picked {
  const pages = configuredPages(log)
  const [first] = pages
  if (first === undefined) throw new ToolError("No pages are configured in startupPages.pages.")
  const wanted = typeof name === "string" ? name.trim() : ""
  if (wanted === "") {
    if (pages.length > 1) throw new ToolError(`Name a page: ${pages.map(nameOf).join(", ")}`)
    return { page: first, onlyPage: onlyPageOf(first, pages) }
  }
  const found =
    pages.find((candidate) => candidate.title.toLowerCase() === wanted.toLowerCase()) ??
    pages.find((candidate) => candidate.url === wanted || candidate.url === `${wanted}/`)
  if (found === undefined) {
    throw new ToolError(`No page "${wanted}". The pages: ${pages.map(nameOf).join(", ")}`)
  }
  return { page: found, onlyPage: onlyPageOf(found, pages) }
}

/**
 * Where a page stands: whether its server answers and what its tabs show.
 */
async function pageState(page: Page, onlyPage: boolean): Promise<string> {
  const serving = await answers(page.probe, 3000)
  const pageTabs = findPageTabs(vscode.window.tabGroups.all, page, { onlyPage })
  return `${serving ? "its server answers" : "its server does not answer"}; ${tabsState(page, pageTabs)}`
}

/** What a page's tabs show of it. */
function tabsState(page: Page, pageTabs: ReadonlyArray<vscode.Tab>): string {
  if (pageTabs.length === 0) return "no tab shows it"
  return plan(page, pageTabs).open
    ? `${pageTabs.length} tab(s) show it, none has loaded it`
    : `loaded in a tab${pageTabs.some((tab) => tab.isActive) ? " (in front in its group)" : ""}`
}

async function listPages(log: Log): Promise<string> {
  const pages = configuredPages(log)
  if (pages.length === 0) return "No pages are configured in startupPages.pages."
  // One page at a time, as the list reads.
  const lines = await inSequence(pages, async (page) => {
    const when = page.startup ? "opened at startup" : "opened by hand"
    const state = await pageState(page, onlyPageOf(page, pages))
    return `${page.title === "" ? "(untitled)" : page.title}: ${page.url}, ${when}; ${state}`
  })
  return lines.join("\n")
}

/** `step` over `items`, one after another: each begun once the one before it is done. */
async function inSequence<T extends object, R>(
  items: ReadonlyArray<T>,
  step: (item: T) => Promise<R>,
): Promise<Array<R>> {
  const [first, ...rest] = items
  if (first === undefined) return []
  const done = await step(first)
  return [done, ...(await inSequence(rest, step))]
}

async function openPage(log: Log, args: Readonly<Record<string, unknown>>): Promise<string> {
  const { page, onlyPage } = namedPage(log, args.page)
  const done = await openOnce(page, onlyPage, log)
  if (done === "down") {
    throw new ToolError(`${page.url}: its server does not answer at ${page.probe}; nothing opened`)
  }
  const state = await pageState(page, onlyPage)
  return `${nameOf(page)}: ${done === "opened" ? "opened" : "a tab had loaded it already; none opened"}; ${state}`
}

async function reloadPageTool(
  log: Log,
  browser: BrowserLogged,
  args: Readonly<Record<string, unknown>>,
): Promise<string> {
  const { page, onlyPage } = namedPage(log, args.page)
  await reloadPage(page, onlyPage, log, browser)
  return `${nameOf(page)}: reloaded; ${await pageState(page, onlyPage)}`
}

const PAGE = Object.freeze({
  type: "string",
  description:
    "The page's title or address, as list_pages shows it. May be left out when only one page is configured.",
})

function tools(log: Log, browser: BrowserLogged): Array<Tool> {
  return [
    {
      name: "list_pages",
      description:
        "List the web pages this VS Code window shows in its browser tabs (startupPages.pages: the runs page, its API and socket docs), with whether each one's server answers and whether a tab has loaded it.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: { title: "List pages", readOnlyHint: true, openWorldHint: false },
      run: async () => listPages(log),
    },
    {
      name: "open_page",
      description:
        "Open a configured page in a VS Code browser tab, unless a tab has already loaded it (a tab that has not is replaced). Refused while the page's server does not answer.",
      inputSchema: { type: "object", properties: { page: PAGE }, additionalProperties: false },
      annotations: {
        title: "Open page",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      run: async (args) => openPage(log, args),
    },
    {
      name: "reload_page",
      description:
        "Reload a configured page's VS Code tab with the browser's own reload, as Startup Pages: Reload Page does; also for a tab whose script never ran, which the page cannot reload itself. With no tab, the page is opened.",
      inputSchema: { type: "object", properties: { page: PAGE }, additionalProperties: false },
      annotations: {
        title: "Reload page",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      run: async (args) => reloadPageTool(log, browser, args),
    },
  ]
}

const INSTRUCTIONS =
  "The web pages this VS Code window shows in its browser tabs (the runs page and its API docs): list them, open one, or reload its tab. They need the VS Code window connected."

/** The extension's version, as the package.json VS Code loaded it from names it. */
function versionOf(context: vscode.ExtensionContext): string {
  const manifest: unknown = context.extension.packageJSON
  return typeof manifest === "object" && manifest !== null && "version" in manifest
    ? String(manifest.version)
    : ""
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const log = vscode.window.createOutputChannel("Startup Pages", { log: true })
  const browser: BrowserLogged = Ref.makeUnsafe(false)
  context.subscriptions.push(
    log,
    serve({
      name: "startup-pages",
      version: versionOf(context),
      instructions: INSTRUCTIONS,
      tools: tools(log, browser),
      port: PORT,
      log,
    }),
    vscode.commands.registerCommand("startupPages.open", async () => openByHand(log)),
    vscode.commands.registerCommand("startupPages.space", async () => relaySpace(log)),
    vscode.commands.registerCommand("startupPages.reload", async () => reloadByHand(log, browser)),
  )

  const pages = configuredPages(log)
  if (pages.length === 0) return
  // Not awaited: each waits on its server, a fiber of `polls`, for as long as the window is
  // open, and is interrupted as it closes.
  const polls = Scope.makeUnsafe()
  context.subscriptions.push({
    dispose: () => {
      Effect.runFork(Scope.close(polls, Exit.void))
    },
  })
  pages
    .filter((page) => page.focus !== "")
    .forEach((page) => {
      startPoll(followFocus(page, onlyPageOf(page, pages), log), page.focus, polls, log)
    })
  followTheme(pages, context, polls, log)
  if (!vscode.workspace.getConfiguration("startupPages").get<boolean>("openOnStartup", true)) {
    log.info("openOnStartup is off")
    return
  }
  const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs.map(describeTab))
  log.info(`tabs at startup: ${JSON.stringify(tabs)}`)
  pages
    .filter((page) => !page.startup)
    .forEach((page) => {
      log.info(`${page.url}: opened only by hand (startup is off)`)
    })
  const atStartup = pages.filter((page) => page.startup)
  await Promise.all(
    atStartup.map(async (page) => openOnce(page, onlyPageOf(page, pages), log, { wait: true })),
  )
}
