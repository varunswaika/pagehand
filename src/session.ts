// A session's state, shared by the server and the page commands: its tabs, what its last look at the page saw, the
// fields it wrote, and the dialogs it met.
import type { BrowserContext, Locator, Page } from "playwright"
import type { Pointer } from "./human.ts"
import type { WebAuthn } from "./passkey.ts"

/** What a ref named when it was seen, so a ref the page redrew can be found again. */
export interface RefInfo {
  role: string
  name: string
  /** No other ref had this role and name. */
  uniq: boolean
}

/** A field as it reads: a secret gives its length only. */
export interface Shown {
  secret: boolean
  value: string
  length: number
  checked: boolean | null
  box: boolean
}

export interface Dialog {
  type: string
  text: string
  how: string
  at: number
}

export interface Session extends Pointer {
  name: string
  cwd: string
  context: BrowserContext
  current: Page | null
  ids: Map<Page, string>
  nextId: number
  queue: Promise<unknown>
  last: number
  busy: boolean
  until: number
  /** The latest an add-on's kit.more may move until to. */
  cap?: number
  /** A command has had its turn on it. */
  used?: boolean
  /** Its tabs are being reopened: when that is done, and the seconds a command waits for it. */
  reopen?: { done: Promise<boolean>; secs: number }
  human: boolean
  /** Loads ads and trackers (--ads), where the fresh browser blocks them. */
  /** When a parked session was reopened, until its first picture. */
  restored?: number
  ads?: boolean
  /** What a site warned with. While set, only reading commands run, until close. */
  halted: string
  webauthn: WebAuthn | null
  /** Said before the next answer. */
  said: string
  /** Said on stderr before the next answer, so a script that reads the answer from stdout gets only the answer. */
  aside: string
  /** Said after this command's answer: a ref found again, a dialog answered. */
  notes: string[]
  /** The page the refs are from, and which document it showed. */
  refPage?: Page
  refDoc: string
  refInfo: Map<string, RefInfo>
  /** After a navigation the main frame's refs come as f<N>e<M>. They are shown as e<M>, and this is the f<N>. */
  prefix: string
  /** Refs this session has been shown, so new ones can be marked. */
  known: Set<string>
  /** The page's lines at the last snapshot, for snapshot --diff. */
  seen: string[] | null
  /** The page's lines at the last look, for the next action's receipt. */
  after: string[] | null
  /** The last fields written on this page, checked again after each action. */
  fills: { p: Page; doc: string; name: string; loc: Locator; v: Shown }[]
  /** How the next dialog is answered, set by dialog accept or dismiss. */
  arm: { accept: boolean; text: string | null } | null
  dialogs: Dialog[]
  /** Uncaught errors and console errors from this session's tabs. */
  errors: string[]
  /** The tab's id, t1, t2 and so on. It makes the tab this session's. */
  tab: (p: Page) => string
  /** This session's own tabs. On a profile other sessions share, theirs are not among them. */
  pages: () => Page[]
  /** On the shared profile: the context's view and scale, its media, and the scripts init added, kept for a new context. */
  view: { width: number; height: number; scale: number }
  media: { colorScheme?: "light" | "dark"; reducedMotion?: "reduce" }
  inits: string[]
  /** A command dropped at its deadline that has not ended yet. The next command waits a little for it. */
  inflight?: Promise<void>
  /** A command asked for --debug, so the session keeps its page errors. */
  debug: boolean
  /** Set while the session is parked: its context is closed to save memory, and this is what reopens it. */
  parked?: Parked
}

/** A parked session's tabs, cookies and storage, and what its last look saw, kept in memory only. */
export interface Parked {
  tabs: { id: string; url: string; y: number; store: string }[]
  current?: string
  state: any
  refs: Map<string, RefInfo>
  refTab?: string
  known: Set<string>
  seen: string[] | null
  after: string[] | null
  nextId: number
  at: number
}
