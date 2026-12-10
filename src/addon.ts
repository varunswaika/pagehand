// An add-on: one object that changes how pagehand runs, for a launcher of your own. The launcher calls use(addon) before
// it loads the rest of pagehand, and its servers do the same, so the client and the server share it. Every field is
// optional; with none, pagehand runs as itself.
import type { Browser, Page } from "playwright"
import type { Config } from "./config.ts"
import type { Hand } from "./human.ts"
import type { Measures } from "./runlog.ts"
import type { Reply, Request } from "./server.ts"
import type { Session } from "./session.ts"

/** A server's own parts, for the hooks that run in it. */
export interface Kit {
  /** The profile, and the name its socket and logs go by (the profile, unless the add-on runs a second server for it). */
  profile: string
  tag: string
  /** The profile is the shared one, whose sessions each get their own context. */
  shared: boolean
  /** One session drives this profile at a time (oneDriver); otherwise each has its own window on it. */
  solo: boolean
  /** The server started with a window. */
  show: boolean
  /** What the launcher passed to serve, for its own hooks. */
  extra: Record<string, any>
  sessions: Map<string, Session>
  browser: () => Browser | null
  log: (line: string) => void
  why: (e: unknown) => string
  go: (s: Session, p: Page, url: string) => Promise<string>
  /** The line open adds after a page loads: its HTTP status and h1, and a ⚠ line when it looks like an error page. */
  about: (p: Page) => Promise<string>
  page: (s: Session) => Promise<Page>
  tabId: (s: Session, p: Page) => string
  /** Leaves the profile on one empty tab. */
  blank: () => Promise<void>
  /** Ends the server. */
  quit: () => void
  /** Gives the session's running command ms more before its deadline, for a hook with long work. Ten minutes at most. */
  more: (s: Session, ms: number) => void
}

/** Starts, measures and stops a profile's browser in place of Playwright's own launch. */
export interface Backend {
  /** Starts or attaches to the browser; for a profile that is not shared, its first context is the profile's. */
  start(): Promise<Browser>
  /** Stops it. leave: the last session closed it, not the idle time. Returns words to add to the answer. */
  stop(leave: boolean): Promise<string | void>
  /** The memory its processes use, in MB. */
  memory?(): number
  /** The browser stopped answering: stop every process of it, so the next command starts afresh. */
  restart?(): Promise<void>
}

export interface Addon {
  /** The program's name, in the commands messages suggest. */
  name?: string
  /** Runs the command line in place of pagehand's own: flags, client-side commands, starting the server and printing. */
  cli?(argv: string[]): Promise<void>
  /** The profile whose sessions each get their own cookies and tabs ("fresh"), and the default profile. */
  shared?: string
  /** Settings over the config file's. */
  config?: Partial<Config>
  /** The server's start lock is the add-on's own (flock, say), so pagehand takes none. */
  locked?: boolean
  /** The Playwright-compatible module the server drives the browser with. */
  engine?(): Promise<{ chromium: any }>
  /** Starts the browser for a server, in place of Playwright's launch. pagehand's memory watch is then off. */
  backend?(kit: Kit, engine: { chromium: any }): Backend
  /** The add-on's own mouse, wheel and keys for --human, each in place of pagehand's of that name (human.ts). */
  human?: Partial<Hand>
  /** The options for each new context on the shared profile, over pagehand's own. */
  contextOptions?(kit: Kit, s: Session): Record<string, unknown>
  /** pagehand's own check for a site's warning (exit 5) is off: the add-on checks pages itself. */
  noWarnings?: boolean
  /** A session keeps its page errors only once a command asked for --debug. */
  debugErrors?: boolean
  /** How long the browser may sit unused before it stops, in minutes, in place of idleMinutes. */
  stopAfter?(kit: Kit): number
  /** Whether one session drives this profile at a time, in place of the oneDriver setting. */
  oneDriver?(kit: Kit): boolean
  /** Refuses a request before it waits its turn: a reply ends it there. holder: the first session on the profile now. */
  admit?(kit: Kit, req: Request, holder: Session | undefined): Reply | void
  /** Called for each tab a session sees, once. */
  tab?(kit: Kit, s: Session, p: Page): void
  /** Runs before a command, inside its turn and its deadline. A string goes before its answer. */
  before?(kit: Kit, s: Session, req: Request): Promise<string | void>
  /** Runs after a command that ran, inside its deadline: its answer, and the exit code. */
  after?(kit: Kit, s: Session, req: Request, out: string): Promise<Reply>
  /** Runs after a command that failed (not one past its deadline). A reply replaces pagehand's. */
  failed?(kit: Kit, s: Session, req: Request, e: unknown, said: string): Promise<Reply | void>
  /** Runs on the answer as it leaves, after secrets are masked. It has the deadline's length to answer. */
  answered?(kit: Kit, s: Session, req: Request, r: Reply): Promise<Reply>
  /** Server commands, by their first word. One that has pagehand's name takes its place. */
  commands?: Record<string, (kit: Kit, s: Session, p: Page, rest: string[], req: Request) => Promise<string>>
  /** A running browser's status line. who: the sessions on it. */
  status?(kit: Kit, who: string): string
  /** Writes the run log's line for a request, in place of pagehand's. more: its measures, for note's last argument. */
  runlog?(kit: Kit, session: string, verb: string, began: number, r: Reply, more: Measures): void
  /** Takes secrets out of an error before it is said. */
  scrub?(text: string): string
  /** Messages by id. Each gets the message's values and pagehand's own text, and returns the text to say. */
  say?: Record<string, (v: Record<string, any>, text: string) => string>
}

export const addon: Addon = {}

/** Sets the add-on. Call it before the rest of pagehand runs. */
export function use(a: Addon): void {
  Object.assign(addon, a)
}

/** A message by its id: the add-on's words for it, else pagehand's text. */
export function say(id: string, v: Record<string, any>, text: string): string {
  const f = addon.say?.[id]
  return f ? f(v, text) : text
}

/** The program's name, for the commands messages suggest. */
export const NAME = () => addon.name || "pagehand"
