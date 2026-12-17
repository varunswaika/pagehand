// One server per browser. It holds the browser, each session's tabs and refs, the waiting line for a profile, and
// stops the browser when it is idle or past its memory limit. Clients talk to it over a Unix socket that only this
// user can open, one JSON line each way.
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import type { Browser, BrowserContext, Page } from "playwright"
import { addon, NAME, say, type Backend, type Kit } from "./addon.ts"
import { annotate } from "./annotate.ts"
import { loadConfig, lockOf, noteOf, profileDir, RUN, shared as sharedName, socketOf, type Config } from "./config.ts"
import { choose, fillForm, tick } from "./forms.ts"
import { keys, pause, press, pressAt, reach, rnd, settle, wheel, type Turn } from "./human.ts"
import {
  docOf,
  find,
  label,
  quiet as settled,
  receipt,
  secrets,
  shoot,
  snap,
  steady,
  snapshot,
  steps,
  stuckOn,
} from "./look.ts"
import { isRef } from "./snapshot.ts"
import { mask } from "./mask.ts"
import { treeMB } from "./memory.ts"
import { detach, type WebAuthn } from "./passkey.ts"
import { get } from "./read.ts"
import { nearVerb, note, prune } from "./runlog.ts"
import type { Session } from "./session.ts"
import { passkey, signin } from "./signin.ts"
import { vaultOf } from "./vault.ts"
import { broken, look, siteOf, warning } from "./warn.ts"
import { bare, listen, network } from "./watch.ts"
import { block, unblock } from "./block.ts"

export interface Request {
  /** How long the client waited for the server to start before it sent this, in ms. */
  started?: number
  session: string
  args: string[]
  cwd: string
  human?: boolean
  show?: boolean
  vault?: "rbw" | "bw"
  /** BW_SESSION, when the client has one, so bw unlocked after the server started still works. */
  bwSession?: string
  /** Keep this session's page errors from now on. */
  debug?: boolean
  /** Let this session load ads, trackers and video, from now on. */
  ads?: boolean
  /** An add-on's own fields. */
  [more: string]: unknown
}

export interface Reply {
  /** The server was stopping, so the command did not run: the client asks the next server. */
  again?: boolean
  code: number
  out: string
  /** The server ends after this reply. */
  last?: boolean
  /** The run log's class, where the words can't tell it. */
  cls?: string
  /** Said on stderr, before the answer: a reopened session, or what eval and get met on the way. */
  aside?: string
}

/** Exit codes: 0 done, 1 failed, 3 the profile or a seat stayed busy, 5 a site warned. */
export const BUSY = 3,
  WARNED = 5
const READS = /^(get|snapshot|screenshot|tab|status|close|url|title|network|errors|dialog)$/
/** After these the page is as the last receipt or snapshot saw it, so the next receipt compares with that. */
const KEEPS =
  /^(snapshot|get|url|title|screenshot|network|errors|dialog|click|hover|fill|type|select|upload|press|key|check|uncheck|status)$/
const CLOSE = /^(close|done|stop)$/
// Verbs that write into a page: a page one wrote into is not parked while it shows that document, as a reopen loses it.
const WRITES = /^(fill|type|select|check|uncheck|fill-form|upload|press|key|signin|passkey|captcha|dialog)$/

const ms = (name: string, fallback: number) => Number(process.env[name]) || fallback

// A temporary viewport for --widths that leaves no emulation behind. Playwright's setViewportSize makes the page's
// screen the viewport size and cannot be undone, so a real-window browser would keep screen 1440x900 for the session.
const viewSessions = new WeakMap<Page, any>()
async function viewSession(p: Page) {
  let c = viewSessions.get(p)
  if (!c) {
    c = await p.context().newCDPSession(p)
    viewSessions.set(p, c)
  }
  return c
}
async function setView(p: Page, width: number, height: number, scale = 1) {
  await (
    await viewSession(p)
  ).send("Emulation.setDeviceMetricsOverride", {
    mobile: false,
    width,
    height,
    screenWidth: width,
    screenHeight: height,
    deviceScaleFactor: scale || 1,
    screenOrientation: { angle: 0, type: "landscapePrimary" },
    dontSetVisibleSize: false,
  })
}
async function clearView(p: Page) {
  await (await viewSession(p)).send("Emulation.clearDeviceMetricsOverride")
}

/** What a launcher passes to serve: the socket's name when it is not the profile's, and values for its add-on. */
export interface ServeOptions {
  tag?: string
  extra?: Record<string, any>
}

const answering = (sock: string) =>
  new Promise<boolean>((ok) => {
    const c = net.connect(sock)
    c.on("connect", () => {
      c.destroy()
      ok(true)
    })
    c.on("error", () => ok(false))
  })

export async function serve(profile: string, show: boolean, o: ServeOptions = {}): Promise<void> {
  const config: Config = loadConfig()
  const fresh = profile === sharedName()
  const tag = o.tag || profile
  const sock = socketOf(tag),
    lock = lockOf(tag)
  const IDLE = config.idleMinutes * 60000,
    PARK = fresh ? ms("PAGEHAND_PARK_MS", config.parkMinutes * 60000) : 0,
    NAP = fresh && config.nap ? 1 : 0,
    WAIT = config.waitSeconds * 1000,
    ABANDON = config.abandonMinutes * 60000,
    BEAT = ms("PAGEHAND_BEAT_MS", 5000),
    REOPEN = ms("PAGEHAND_REOPEN_MS", 45000)
  const log = (line: string) => console.error(new Date().toTimeString().slice(0, 8), line)
  // Whose turn ended, and for whom, kept in a file so the holder is told even if the browser stopped in between. And
  // each session's address and view, kept when the browser had to start again, for the session's next command.
  const RELEASED = path.join(RUN, `${tag}.released.json`),
    RESUME = path.join(RUN, `${tag}.resume.json`)
  const readJSON = (f: string) => {
    try {
      return JSON.parse(fs.readFileSync(f, "utf8"))
    } catch {
      return {}
    }
  }

  // The start lock: one server per profile, however many clients start one at once. The file holds the server's pid;
  // a file whose server is gone is stale and taken over. An add-on may hold a lock of its own (flock, say): then a
  // server that finds another already answering on the socket leaves at once.
  if (addon.locked) {
    if (await answering(sock)) process.exit(0)
  } else if (!takeLock(lock)) process.exit(0)
  // The socket this server made, by its inode, so an ending server never removes another's.
  let ino = 0
  const mine = () => {
    try {
      return !!ino && fs.statSync(sock).ino === ino
    } catch {
      return false
    }
  }
  const quit = (code = 0) => {
    try {
      if (!addon.locked && fs.readFileSync(lock, "utf8") === String(process.pid)) fs.rmSync(lock, { force: true })
    } catch {
      /* gone already */
    }
    try {
      if (mine()) fs.rmSync(sock, { force: true })
    } catch {
      /* gone already */
    }
    process.exit(code)
  }
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => stop("signal").then(() => quit()))

  let browser: Browser | null = null
  // The fresh browser while every session is parked: its Chromium is stopped, and the next command starts it again.
  let asleep = false
  let waking: Promise<void> | null = null
  let shared: BrowserContext | null = null
  let backend: Backend | null = null
  const sessions = new Map<string, Session>()
  const line: string[] = []
  // Sessions whose turn ended because another waited, so each is told once. Kept a day; one-driver profiles only.
  const released = new Map<string, { by: string; at: number }>(
    Object.entries(readJSON(RELEASED) as Record<string, { by: string; at: number }>).filter(
      ([, v]) => Date.now() - (v?.at || 0) < 86400000,
    ),
  )
  const keepReleased = () => fs.writeFileSync(RELEASED, JSON.stringify(Object.fromEntries(released)), { mode: 0o600 })
  const resume: Record<string, any> = Object.fromEntries(
    Object.entries(readJSON(RESUME)).filter(([, v]: [string, any]) => !v?.at || Date.now() - v.at < 86400000),
  )
  fs.rmSync(RESUME, { force: true })
  // The parked sessions' cookies and storage, kept while the browser is stopped for idling. They hold sign-ins, so the
  // file is the user's alone and goes in the runtime folder, which is memory and is gone at a reboot.
  const HELD = path.join(
    process.env.XDG_RUNTIME_DIR || RUN,
    `pagehand-${tag}-${createHash("sha1").update(RUN).digest("hex").slice(0, 8)}.parked.json`,
  )
  const held: Record<string, any> = Object.fromEntries(
    Object.entries(readJSON(HELD)).filter(([, v]: [string, any]) => Date.now() - (v?.at || 0) < 86400000),
  )
  fs.rmSync(HELD, { force: true })
  let last = Date.now(),
    ending = false
  // A promise's value, or other when it has not come in ms.
  const within = <T>(work: Promise<T>, ms: number, other: T): Promise<T> => {
    let t: NodeJS.Timeout
    return Promise.race([work, new Promise<T>((ok) => (t = setTimeout(ok, ms, other)))]).finally(() => clearTimeout(t))
  }
  const kit: Kit = {
    profile,
    tag,
    shared: fresh,
    solo: false,
    show,
    extra: o.extra || {},
    sessions,
    browser: () => browser,
    log,
    why,
    go: (s, p, url) => go(s, p, url),
    about: async (p) => (await about(p)).line,
    page: (s) => page(s),
    tabId: (s, p) => tabId(s, p),
    blank: () => blank(),
    quit: () => quit(),
    more: (s, ms) => {
      if (s.busy && s.until) s.until = Math.min(s.until + ms, s.cap || s.until)
    },
  }
  // A profile has one set of cookies. With oneDriver one session drives it at a time and the rest wait in line;
  // otherwise each session has its own window on it, and only a sign-in to the same site waits for another's.
  const solo = (kit.solo = !fresh && (addon.oneDriver ? addon.oneDriver(kit) : !!config.oneDriver))
  const signing = new Map<string, string>()

  // The browser starts while the socket already listens, so the first command waits for it rather than for a socket.
  // One that will not start answers that command with why, and the server ends.
  const started = (async () => {
    const engine = addon.engine ? await addon.engine() : await import("playwright")
    if (addon.backend) {
      backend = addon.backend(kit, engine)
      browser = await backend.start()
      if (!fresh) shared = browser.contexts()[0]
      browser.on("disconnected", () => ending || asleep || quit())
      return
    }
    const launch = { headless: !show, ...(config.executablePath ? { executablePath: config.executablePath } : {}) }
    if (fresh) browser = await engine.chromium.launch(launch)
    else {
      fs.mkdirSync(profileDir(profile), { recursive: true, mode: 0o700 })
      shared = await engine.chromium.launchPersistentContext(profileDir(profile), {
        ...launch,
        viewport: { width: 1440, height: 900 },
      })
    }
    if (browser) browser.on("disconnected", () => ending || asleep || quit())
    else shared!.on("close", () => ending || quit())
  })()
  started.catch((e: any) => {
    log(`the browser would not start: ${addon.scrub ? addon.scrub(e?.stack || e) : e?.message}`)
    fs.writeFileSync(noteOf(tag), `✗ The browser would not start: ${why(e)}`, { mode: 0o600 })
    setTimeout(() => quit(1), 1000)
  })

  fs.rmSync(sock, { force: true })
  net
    .createServer((c) => {
      let data = "",
        left = false
      c.on("close", () => {
        left = true
      })
      c.on("error", () => {})
      c.on("data", (d) => {
        data += d
        if (!data.includes("\n")) return
        // A space every few seconds shows a waiting client the server is alive. JSON skips it.
        const beat = setInterval(() => left || c.write(" "), BEAT)
        c.on("close", () => clearInterval(beat))
        const reply = (r: Reply) => {
          clearInterval(beat)
          c.end(JSON.stringify(r), () => r.last && quit())
        }
        let req: Request
        try {
          req = JSON.parse(data)
        } catch {
          return reply({ code: 1, out: "✗ A request is one line of JSON." })
        }
        // A request that waited on a start that failed is told why here, so the note for the next command goes.
        const arrived = Date.now()
        started.then(
          () =>
            receive(req, () => left, startup(req, arrived)).then(reply, (e) => reply({ code: 1, out: "✗ " + why(e) })),
          (e) => {
            fs.rmSync(noteOf(tag), { force: true })
            reply({ code: 1, out: "✗ " + why(e) })
          },
        )
      })
    })
    .listen(sock, () => {
      fs.chmodSync(sock, 0o600)
      ino = fs.statSync(sock).ino
    })
  log(`started ${profile}${show ? " with a window" : ""}`)
  prune()

  setInterval(sweep, ms("PAGEHAND_SWEEP_MS", 10000)).unref()
  // The memory watch starts once the browser has: a browser still starting must not be stopped under its first command.
  started.then(
    () => {
      if (!addon.backend) setInterval(watch, ms("PAGEHAND_WATCH_MS", 15000)).unref()
    },
    () => {},
  )

  function why(e: any): string {
    const [first, ...more] = String(e?.message || e)
      .replace(new RegExp(String.fromCharCode(27) + "\\[\\d+m", "g"), "")
      .split("\n")
    // Fonts that did load are not what it was waiting for.
    const waiting = more.find(
      (l) =>
        l.includes("waiting for") && !(l.includes("fonts to load") && more.some((m) => m.includes("fonts loaded"))),
    )
    if (/crashed/i.test(first))
      return say("crashed", {}, "The tab crashed, most likely for want of memory. The next command opens a fresh one.")
    // A wait for an element says what kept it: nothing matched, or the element was disabled, hidden or covered.
    const kept =
      /^\s*- waiting for locator\(/.test(waiting || "") && /Timeout \d+ms exceeded/.test(first) && stuckOn(more)
    const out = (
      first +
      (waiting ? " It was " + waiting.replace(/^[\s-]+/, "") : "") +
      (kept ? `, and ${kept}.` : "")
    ).replace(/^\w+\.\w+: /, "")
    return addon.scrub ? addon.scrub(out) : out
  }
  const mins = (t: number) => Math.round((Date.now() - t) / 60000)
  // How long ago, in words: seconds under two minutes, else minutes.
  const idleFor = (t: number) => {
    const secs = Math.round((Date.now() - t) / 1000)
    return secs < 120 ? `${secs} s` : `${Math.round(secs / 60)} min`
  }
  const memory = () => (backend?.memory ? backend.memory() : treeMB())

  // leave: the last session closed it. Returns words for the closing answer.
  async function stop(how: string, leave = false): Promise<string> {
    if (ending) return ""
    ending = true
    logRun("-", "stop", Date.now(), { code: 0, out: "", cls: "stop-" + how })
    for (const s of sessions.values()) await detach(s.webauthn)
    if (backend) {
      // A server whose socket is gone or another's holds no browser of its own: it leaves without touching one.
      if (!mine() && ino) {
        log("stop: not this server's socket, so it leaves the browser be")
        quit()
      }
      return (await backend.stop(leave)) || ""
    }
    await Promise.race([(shared || browser)?.close().catch(() => {}), pause(10000)])
    log(`stop: ${how}`)
    return ""
  }

  // Whether the browser itself still answers: a fresh tab of its own runs a line of script within five seconds.
  async function answers(): Promise<boolean> {
    if (!browser) return true
    let c: BrowserContext | undefined
    const probe = (async () => {
      c = await browser!.newContext()
      await (await c.newPage()).evaluate("1")
      return true
    })()
    const ok = await Promise.race([probe.catch(() => false), pause(5000).then(() => false)])
    c?.close().catch(() => {})
    return ok
  }
  // A browser that can't run a blank tab is wedged, and every session waits on it. Each shared session's address and
  // view are kept, the browser is stopped, and the server ends: the next command starts a fresh browser that reopens them.
  async function restart() {
    if (ending) return
    ending = true
    logRun("-", "restart", Date.now(), { code: 0, out: "", cls: "restart" })
    if (fresh) keepResume("restart")
    if (backend?.restart) await backend.restart()
    else await Promise.race([(shared || browser)?.close().catch(() => {}), pause(10000)])
    log("restart: no blank tab answered in 5 seconds")
    quit()
  }

  // A fresh session idle for the idle time loses its tabs. A browser no one has used for that long stops.
  // A fresh session idle for the park time is parked; one parked a day goes. On a profile others drive, a session
  // idle for the idle time loses its tabs. A browser no one has used for its idle time stops, and keeps where each
  // session was for its next command.
  // With every session parked nothing needs Chromium, so it stops, and starts again for the next command. That is
  // some 300 MB back for the cost of a start (about 0.7 s). The server stays, with the parked sessions' state.
  async function nap() {
    if (!fresh || !backend || !NAP || asleep || ending || !browser || !sessions.size) return
    for (const s of sessions.values()) if (!s.parked || s.busy || s.inflight) return
    asleep = true
    browser = null
    await backend.stop(true).catch(() => {})
    log("nap: every session is parked, so the browser stopped")
  }
  async function wake() {
    if (!asleep) return
    waking ||= (async () => {
      const b = await backend!.start()
      b.on("disconnected", () => ending || asleep || quit())
      browser = b
      asleep = false
      log("nap over: the browser started again")
    })().finally(() => (waking = null))
    await waking
  }

  async function sweep() {
    for (const s of [...sessions.values()])
      if (PARK && !s.parked && quiet(s) > PARK) await parkOnQueue(s)
      else if (s.parked ? quiet(s) > 86400000 : (fresh || (!solo && sessions.size > 1)) && quiet(s) > IDLE) {
        log(`${s.name}: idle, closed`)
        logRun(s.name, "close", Date.now(), { code: 0, out: "", cls: "idle-close" })
        await end(s)
      }
    await nap()
    const after = addon.stopAfter ? addon.stopAfter(kit) * 60000 : IDLE
    if (Date.now() - Math.max(last, ...[...sessions.values()].map((s) => s.until || 0)) > after) {
      keepResume("idle")
      await stop("idle")
      quit()
    }
  }
  const quiet = (s: Session) => Date.now() - Math.max(s.last, s.until || 0)
  const active = () => [...sessions.values()].filter((s) => !s.parked).length

  // Each session's address and view, for its next command once the browser has started again. Cookies are not kept
  // in the file: a profile has its own on disk, and a fresh session's go with the browser.
  // What an earlier stop kept for a session that has not come back yet is kept again, so it outlasts any number of stops.
  function keepResume(why: string) {
    const kept: Record<string, unknown> = { ...resume }
    for (const s of sessions.values()) {
      const t = s.parked?.tabs.find((x) => x.id === s.parked!.current)
      const url = s.parked ? t?.url || "" : s.current && !s.current.isClosed() ? s.current.url() : ""
      if (!fresh && !url) continue
      kept[s.name] = { url, view: s.view, media: s.media, inits: s.inits, why, at: Date.now() }
    }
    if (Object.keys(kept).length) fs.writeFileSync(RESUME, JSON.stringify(kept), { mode: 0o600 })
    const parked: Record<string, unknown> = { ...held }
    if (fresh)
      for (const s of sessions.values())
        if (s.parked) {
          const { tabs, current, state, nextId, at } = s.parked
          parked[s.name] = { tabs, current, state, nextId, at }
        }
    if (Object.keys(parked).length) fs.writeFileSync(HELD, JSON.stringify(parked), { mode: 0o600 })
  }

  // Parking: a session that has sat idle gives back its tabs' memory. Its cookies, storage, tabs and scroll are kept
  // in memory, and its next command reopens them as they were. A page that holds what a reopen would lose is left
  // open: a field typed into, a page a form posted, a dialog, a passkey, or a command still running.
  // A person's next field or button commits the field they typed in: its change runs as they leave it. A page that
  // redraws its form on change then redraws before the next thing is found, not under the click or fill. A click
  // commits only for a button, link or box named by a ref: a pick from a field's own suggestions keeps its focus.
  async function commit(s: Session, p: Page, sel: string, click = false) {
    const role = isRef(sel) ? s.refInfo.get(sel.replace(/^@/, ""))?.role || "" : ""
    if (click && !/^(button|link|checkbox|radio|switch|tab)$/.test(role)) return
    const since = Date.now()
    const left = await p
      .evaluate(() => {
        const a = document.activeElement as HTMLElement | null
        if (!a || !(/^(INPUT|TEXTAREA)$/.test(a.tagName) || a.isContentEditable)) return false
        a.blur()
        return true
      })
      .catch(() => false)
    if (left) await settled(p, since)
  }

  const posted = new WeakSet<Page>()
  function parkOnQueue(s: Session): Promise<boolean> {
    const done = s.queue.then(() => park(s)).catch(() => false)
    s.queue = done
    return done
  }
  async function park(s: Session): Promise<boolean> {
    if (!fresh || s.parked || ending || s.busy || s.inflight || s.until > Date.now() || s.webauthn || s.arm || s.halted)
      return false
    const pages = own(s)
    for (const p of pages) if (posted.has(p) || (await unsaved(s, p))) return false
    const tabs: NonNullable<Session["parked"]>["tabs"] = []
    for (const p of pages) {
      const at = await Promise.race([
        p.url() === "about:blank"
          ? Promise.resolve([0, "[]"] as const)
          : p.evaluate(() => [scrollY, JSON.stringify(Object.entries(sessionStorage))] as const).catch(() => null),
        pause(3000).then(() => null),
      ])
      if (!at) return false
      tabs.push({ id: tabId(s, p), url: p.url(), y: at[0], store: at[1] === "[]" ? "" : at[1] })
    }
    const state = await Promise.race([
      s.context.storageState({ indexedDB: true } as any).catch(() => null),
      pause(10000).then(() => null),
    ])
    if (!state || s.busy || quiet(s) < 1000) return false
    s.parked = {
      tabs,
      current: s.current && !s.current.isClosed() ? tabId(s, s.current) : undefined,
      state,
      refs: s.refInfo,
      refTab: s.refPage && !s.refPage.isClosed() ? s.ids.get(s.refPage) : undefined,
      known: s.known,
      seen: s.seen,
      after: s.after,
      nextId: s.nextId,
      // Idle from its last command, not from the park, so the reopen line says how long the agent was away.
      at: s.last || Date.now(),
    }
    await shut(s, pages)
    s.current = null
    log(`${s.name}: idle, parked`)
    logRun(s.name, "park", Date.now(), { code: 0, out: "", cls: "park" })
    return true
  }
  // Whether this session wrote into the document a tab still shows. A page's own script setting a field doesn't count,
  // as a reopen sets it again. A tab that will not answer counts as written into.
  const wrote = new WeakMap<Page, string>()
  async function unsaved(s: Session, p: Page): Promise<boolean> {
    if (p.url() === "about:blank") return false
    const doc = await docOf(p)
    return !doc || wrote.get(p) === doc || s.fills.some((f) => f.p === p && f.doc === doc)
  }
  // Reopens a parked session's tabs in a new context with its cookies and storage, each at its address and scroll.
  // Its refs stay good only where the reopened page gives each the same role and name; the rest go, and if the page
  // reads differently the answer says so. open goes to its new address rather than reopening the old one first.
  async function unpark(s: Session, verb: string) {
    const k = s.parked!
    s.parked = undefined
    await context(s, k.state)
    const away = /^(open|goto|navigate|close)$/.test(verb)
    let cur: Page | null = null
    const lost: string[] = []
    for (const t of k.tabs) {
      const p = await s.context.newPage()
      tabId(s, p)
      s.ids.set(p, t.id)
      const now = t.id === k.current
      if (now) cur = p
      if (t.url === "about:blank" || (now && away)) continue
      try {
        if (t.store) await refill(p, t.url, t.store)
        await go(s, p, t.url)
        if (t.y) await p.evaluate((y) => scrollTo(0, y), t.y).catch(() => {})
      } catch {
        lost.push(t.url)
      }
    }
    s.nextId = k.nextId
    s.current = cur
    s.seen = k.seen
    s.restored = Date.now()
    log(`${s.name}: unparked after ${mins(k.at)} min`)
    // One line, always, so an agent knows its tabs were reopened, and whether a sign-in held.
    const cookies = (k.state?.cookies || []).length,
      was = k.tabs.find((t) => t.id === k.current)?.url || "",
      SIGNIN = /\/(log-?in|sign-?in|auth|sso)\b/i,
      out = !!cur && !away && SIGNIN.test(cur.url()) && !SIGNIN.test(was)
    let changed = false
    if (cur && !away && k.refTab === k.current && k.refs.size && cur.url() !== "about:blank") {
      const look = await snap(s, cur).catch(() => null)
      if (look) {
        for (const [r, i] of [...s.refInfo]) {
          const o = k.refs.get(r)
          if (!o || o.role !== i.role || o.name !== i.name) s.refInfo.delete(r)
        }
        s.known = k.known
        s.after = look.lines
        changed = !!k.after && k.after.join("\n") !== look.lines.join("\n")
      }
    }
    const where = away ? "" : cur ? ` at ${cur.url()}` : ""
    const many = `${cookies} cookie${cookies === 1 ? "" : "s"}`
    const held = !cookies
      ? "It had no cookies."
      : out
        ? `Its ${many} came back, but the page now asks to sign in: sign in again.`
        : `Its ${many} came back, so a sign-in it had holds.`
    s.aside += say(
      "unpark",
      { minutes: mins(k.at), url: where, cookies, signedOut: out, lost: lost.join(", "), changed },
      `↻ Reopened${where}: this session sat idle ${idleFor(k.at)}, so its tabs were closed to save memory. ${held}` +
        (lost.length ? ` ${lost.join(", ")} did not load again.` : "") +
        (changed ? " The page reads differently now: take a snapshot before using old refs." : "") +
        "\n",
    )
  }
  // sessionStorage lives with a tab, so a reopened tab gets it back before the page loads: the address is first
  // answered with an empty page here, the storage set, and then the page loaded for real.
  async function refill(p: Page, url: string, store: string) {
    const only = (u: URL) => u.href === url
    await p.route(only, (r) => r.fulfill({ status: 200, contentType: "text/html", body: "" }), { times: 1 })
    try {
      await p.goto(url, { timeout: 5000 })
      await p.evaluate((e) => {
        for (const [key, v] of JSON.parse(e)) sessionStorage.setItem(key, v)
      }, store)
    } catch {
      /* the page loads without it */
    } finally {
      await p.unroute(only).catch(() => {})
    }
  }

  // Past its memory limit the browser stops, and the next command says why.
  async function watch() {
    if (ending) return
    const mb = memory()
    if (mb <= config.memoryMB) return
    const note = `(The ${profile} browser was stopped at ${new Date().toTimeString().slice(0, 5)}: it used ${mb} MB, over its limit of ${config.memoryMB} MB. This is a fresh start; set memoryMB in the config to change the limit.)`
    fs.writeFileSync(noteOf(tag), note, { mode: 0o600 })
    log(`stop: ${mb} MB, over ${config.memoryMB} MB`)
    await stop("memory")
    quit()
  }

  // The browser closes each tab itself, by its target, since a stuck page can't answer a close of its own.
  const targets = new WeakMap<Page, string>()
  async function end(s: Session) {
    sessions.delete(s.name)
    await detach(s.webauthn)
    s.webauthn = null
    if (!s.context || solo || s.parked) return
    // On a profile others drive, the session's tabs close, but never the browser's last one.
    const mine = fresh ? s.context.pages() : s.context.pages().filter((p) => owner.get(p) === s)
    if (!fresh && mine.length === s.context.pages().length) {
      const [keep, ...rest] = mine
      for (const p of rest) await p.close().catch(() => {})
      owner.delete(keep)
      await keep?.goto("about:blank", { timeout: 5000 }).catch(() => {})
      return
    }
    await shut(s, mine)
  }
  async function shut(s: Session, mine: Page[]) {
    const cdp = await (browser || shared?.browser())?.newBrowserCDPSession().catch(() => null)
    for (const p of mine) {
      const id = targets.get(p)
      if (cdp && id) await cdp.send("Target.closeTarget", { targetId: id }).catch(() => {})
    }
    if (fresh) await Promise.race([s.context.close().catch(() => {}), pause(3000)])
    else for (const p of mine) await Promise.race([p.close().catch(() => {}), pause(3000)])
    if (cdp) cdp.detach().catch(() => {})
  }

  // The next holder of a profile starts on one empty tab, with the cookies as they are.
  async function blank() {
    if (fresh) return
    shared ||= browser?.contexts()[0] || null
    if (!shared) return
    try {
      const [first, ...others] = shared.pages()
      for (const p of others) await p.close()
      if (first && first.url() !== "about:blank") await first.goto("about:blank", { timeout: 5000 })
    } catch {
      /* a stuck tab is replaced at the next command */
    }
  }

  // The run log's line for a request, or the add-on's own.
  // The browser's memory is read at most every 15 s, as reading it takes a moment.
  let memMB = 0,
    memAt = 0
  const logRun = (name: string, verb: string, began: number, r: Reply, start = 0) => {
    if (browser && Date.now() - memAt > 15000) {
      memAt = Date.now()
      try {
        memMB = memory()
      } catch {
        /* the log goes without it */
      }
    }
    const more = { ...(start ? { start } : {}), ...(memMB ? { mem: memMB } : {}) }
    return addon.runlog
      ? addon.runlog(kit, name, verb, began, r, more)
      : note(profile, name, verb, r.code, began, r.out, r.cls, more)
  }

  // What a request waited for the browser to start: the client's wait for the server, and the server's for Chromium.
  const startup = (req: Request, arrived: number) => {
    const ms = (Number(req.started) || 0) + (Date.now() - arrived)
    return ms > 20 ? ms : 0
  }
  // What each session was made from, kept in case it never gets to run a command.
  const starts = new WeakMap<Session, { back?: (typeof resume)[string]; was?: (typeof held)[string] }>()
  // waited: how long the request waited for the browser to start, for the run log.
  async function receive(req: Request, gone: () => boolean, waited = 0): Promise<Reply> {
    const { session: name, args } = req
    if (args[0] === "status") {
      const who =
        [...sessions.values()]
          .map((s) => `${s.name} (${s.parked ? "parked, " : ""}idle ${mins(s.last)} min)`)
          .join(", ") || "no one"
      if (addon.status) return { code: 0, out: addon.status(kit, who) }
      const waiting = line.length ? `, waiting: ${line.join(", ")}` : ""
      return { code: 0, out: `${profile}: ${memory()} MB, ${solo ? "driven by" : "sessions"} ${who}${waiting}` }
    }
    // A server that is stopping runs nothing more: the client asks the next one.
    if (ending) return { code: 1, out: "✗ The browser was stopping. Run the command again.", again: true }
    log(`${name} ${args[0]}`)
    const began = Date.now() - waited
    // One waiting time for the line and a seat together. The session's own set-up and earlier commands have their own.
    const waitEnd = Date.now() + WAIT
    // A refusal still goes in the run log.
    const noted = (r: Reply) => (logRun(name, args[0], began, r), r)
    // With oneDriver, one session drives the profile until it runs close. The rest wait in line.
    let queued = ""
    const holder = [...sessions.values()][0]
    const refused = addon.admit?.(kit, req, holder)
    if (refused) return noted(refused)
    if (solo && holder && holder.name !== name) {
      if (CLOSE.test(args[0]))
        return noted({ code: 0, out: `✓ ${name} held nothing. ${holder.name} is driving ${profile}.` })
      const from = Date.now(),
        first = holder.name
      line.push(name)
      log(`${name}: waiting for ${first}`)
      while (Date.now() < waitEnd && !gone() && !ending && (sessions.size || line[0] !== name)) {
        // A holder with no command for a while, while someone waits, has walked away. Its turn ends.
        const h = [...sessions.values()][0]
        if (h && !h.busy && line[0] === name && Date.now() - Math.max(h.last, h.until || 0) > ABANDON) {
          log(`${h.name}: no command for ${mins(h.last)} min while ${name} waited, so its turn ended`)
          released.set(h.name, { by: name, at: Date.now() })
          keepReleased()
          await end(h)
          await blank()
        }
        await pause(250)
      }
      line.splice(line.indexOf(name), 1)
      if (gone()) {
        log(`${name}: left the line`)
        return { code: BUSY, out: "" }
      }
      const now = [...sessions.values()][0]
      if (now && now.name !== name) {
        const v = {
          holder: now.name,
          idle: mins(now.last),
          profile,
          name,
          waited: Math.round((Date.now() - from) / 1000),
        }
        return noted({
          code: BUSY,
          out: say(
            "waited",
            v,
            `✗ ${now.name} is driving ${profile}, and ${name} waited ${v.waited} s in line. Try again, or ask it to close.`,
          ),
        })
      }
      queued = `(Waited ${Math.round((Date.now() - from) / 1000)} s for ${first} to close ${profile}.)\n`
    }
    // Only a request that runs counts as use: a refused one must not keep the browser awake.
    last = Date.now()
    if (CLOSE.test(args[0])) {
      const s = sessions.get(name)
      // The next in line starts on an empty tab, so the tab is emptied before the turn passes.
      if (s && solo && line.length) await blank()
      if (s) await end(s)
      // Another close may have started shutdown while this tab was closing.
      // Only its reply can quit the server, after the backend has finished.
      if (ending) return noted({ code: 0, out: `✓ Closed ${name}` })
      if (sessions.size)
        return noted({ code: 0, out: `✓ Closed ${name}. Still on ${profile}: ${[...sessions.keys()].join(", ")}` })
      if (line.length) return noted({ code: 0, out: `✓ Closed ${name}. Next on ${profile}: ${line[0]}` })
      noted({ code: 0, out: "" })
      if (Object.keys(resume).length || Object.keys(held).length) keepResume("idle")
      const told = await stop("closed", true)
      return { code: 0, out: `✓ Closed ${name} and stopped the ${profile} browser` + told, last: true }
    }
    // The fresh browser holds a set number of sessions open. Past that the one idle longest is parked to make room,
    // and only when none can be does a new one wait for a seat.
    const opening = !sessions.has(name) || !!sessions.get(name)!.parked
    if (fresh && opening && active() >= config.sessions) {
      const idle = [...sessions.values()].filter((o) => !o.parked && !o.busy && quiet(o) > 10000)
      for (const o of idle.sort((a, b) => a.last - b.last))
        if (active() < config.sessions || (await parkOnQueue(o))) break
    }
    if (fresh && opening && active() >= config.sessions) {
      log(`${name}: waiting for a seat`)
      while (Date.now() < waitEnd && active() >= config.sessions && !gone()) await pause(250)
      if (gone()) return { code: BUSY, out: "" }
      if (active() >= config.sessions) {
        const who = [...sessions.values()]
          .filter((o) => !o.parked)
          .map((o) => `${o.name} (idle ${mins(o.last)} min)`)
          .join(", ")
        return noted({
          code: BUSY,
          out: say(
            "seats",
            { seats: config.sessions, wait: config.waitSeconds, who },
            `✗ ${config.sessions} sessions are on the fresh browser, and none closed in ${config.waitSeconds} s: ${who}`,
          ),
        })
      }
    }
    let s = sessions.get(name)
    // What a session this request makes is to start from.
    const from = s ? undefined : { back: resume[name], was: held[name] }
    if (!s && solo && released.has(name)) {
      queued += say(
        "released",
        { profile, by: released.get(name)!.by },
        `(Your turn on ${profile} ended after ${config.abandonMinutes} idle minutes, because ${released.get(name)!.by} was waiting. This is a fresh tab.)\n`,
      )
      released.delete(name)
      keepReleased()
    }
    if (!s) {
      const back = resume[name]
      delete resume[name]
      s = {
        name,
        cwd: req.cwd,
        context: null as unknown as BrowserContext,
        current: null,
        ids: new Map(),
        nextId: 1,
        queue: Promise.resolve(),
        last,
        busy: false,
        until: 0,
        human: false,
        halted: "",
        webauthn: null,
        said: "",
        aside: "",
        notes: [],
        refDoc: "",
        refInfo: new Map(),
        prefix: "",
        known: new Set(),
        seen: null,
        after: null,
        fills: [],
        arm: null,
        dialogs: [],
        errors: [],
        tab: (p: Page): string => tabId(made, p),
        pages: () => own(made),
        view: back?.view || { width: 1440, height: 900, scale: 1 },
        media: back?.media || {},
        inits: back?.inits || [],
        debug: false,
        ads: !!req.ads,
      }
      const made: Session = s
      sessions.set(name, s)
      const was = held[name]
      delete held[name]
      if (was)
        // Parked by the browser's idle stop: the next command reopens its tabs as a park does.
        s.parked = { ...was, refs: new Map(), known: new Set(), seen: null, after: null }
      else s.queue = context(s)
      if (!was && back?.url && back.url !== "about:blank")
        s.queue = s.queue.then(async () => {
          // A profile may have reopened its own tabs at its start: one at the address is taken rather than doubled.
          made.current = own(made).find((p) => p.url() === back.url) || (await made.context.newPage())
          tabId(made, made.current)
          if (made.current.url() !== back.url) await go(made, made.current, back.url).catch(() => {})
          made.said =
            back.why === "idle"
              ? say(
                  "resumed-idle",
                  { url: back.url },
                  `(The browser stopped while idle and started again. This is a fresh tab at ${back.url}${fresh ? ", without the session's cookies" : ""}.)\n`,
                )
              : say(
                  "resumed",
                  { url: back.url },
                  `(The browser stopped answering and started again. This is a fresh tab at ${back.url}.)\n`,
                )
        })
    }
    const ses = s
    if (from) starts.set(ses, from)
    ses.cwd = req.cwd
    ses.human = !!req.human
    // --debug keeps the session's page errors from here on. It stays on until the session closes.
    if (req.debug && !ses.debug) {
      ses.debug = true
      ses.queue = ses.queue.then(() => own(ses).forEach((q) => debugOn(ses, q)))
    }
    // --ads loads ads and trackers from here on, until the session closes.
    if (req.ads && !ses.ads) {
      ses.ads = true
      if (fresh) ses.queue = ses.queue.then(() => (ses.parked ? undefined : unblock(ses.context)))
    }
    const shown =
      req.show && !show
        ? say("window", { profile }, `\n  (${profile} is open without a window. Run close, then --show.)`)
        : ""
    // A command waits for the session's set-up and its earlier commands only as long as it would wait in line, counted
    // from here: time spent in line or waiting for a seat is not taken from it. One that gave up, or whose client has
    // gone, does not run when its turn comes.
    let turn: "waiting" | "running" | "left" = "waiting"
    const joined = Date.now()
    // What the session's next command waits for after this one: an add-on's last look that was cut short.
    let hold: Promise<unknown> = Promise.resolve()
    const job = ses.queue
      .then(
        async (): Promise<Reply | null> => {
          if (turn === "left" || gone()) {
            turn = "left"
            log(`${name} ${args[0]}: not run, its client had left`)
            return null
          }
          turn = "running"
          ses.used = true
          // Tabs are reopened once. A reopen past its time goes on alone, and the next command waits for it again:
          // nothing runs beside it, so what it sets when it ends (the current tab, the tab numbers) is not undone.
          if (ses.parked && !ses.reopen) {
            // Each tab may take its own load time to reopen, and no longer.
            const secs = Math.round(config.deadlineSeconds + (REOPEN / 1000) * ses.parked.tabs.length)
            const mine = (ses.reopen = { done: unpark(ses, args[0]).then(() => true), secs })
            const over = mine.done.then(
              () => {},
              () => {},
            )
            ses.inflight = over
            void over.then(() => {
              if (ses.reopen === mine) ses.reopen = undefined
              if (ses.inflight === over) ses.inflight = undefined
            })
          }
          if (ses.reopen) {
            const { done, secs } = ses.reopen
            if (!(await within(done, secs * 1000, false)))
              return {
                code: 1,
                out: `✗ Not run: the session's tabs did not reopen in ${secs} seconds. Run it again.`,
              }
          }
          return run(ses, req)
        },
        (e) => ({ code: 1, out: "✗ " + why(e) }),
      )
      .then((r) => (r && addon.answered ? lastLook(ses, req, r, (rest) => (hold = rest)) : r))
    const tail = (ses.queue = job.catch(() => {}).then(() => hold))
    const WAITED = Symbol("waited")
    const first = await within<Reply | null | typeof WAITED>(job, WAIT, WAITED)
    if (first === WAITED && turn === "waiting") {
      turn = "left"
      const secs = Math.round((Date.now() - joined) / 1000)
      if (ses.used)
        return noted({
          code: BUSY,
          out: `✗ Not run: ${name}'s earlier command was still running after ${secs} s. Try again.`,
        })
      // A session that never got to run a command holds nothing: once its set-up ends it is closed, unless a later
      // command has come for it, and what it was to start from is kept for the next try.
      void tail.then(async () => {
        if (ses.queue !== tail || ses.used || sessions.get(name) !== ses) return
        log(`${name}: closed, as its set-up outlasted its first command's wait`)
        if (solo && line.length) await blank()
        await end(ses)
        const { back, was } = starts.get(ses) || {}
        if (back && !resume[name]) resume[name] = back
        if (was && !held[name]) held[name] = was
      })
      return noted({
        code: BUSY,
        out: `✗ Not run: ${name}'s tab was still being set up after ${secs} s. Try again.`,
      })
    }
    const r = first === WAITED ? await job : first
    if (!r) return { code: BUSY, out: "" }
    logRun(name, args[0], began, r, waited)
    return { ...r, out: queued + r.out + shown }
  }

  // An add-on's last look at an answer has the command's time over again, and more when it asks (kit.more). Cut short,
  // the answer goes without it, and the session's next command waits for it to end, so the two never run together.
  async function lastLook(s: Session, req: Request, r: Reply, hold: (rest: Promise<unknown>) => void): Promise<Reply> {
    let timer: NodeJS.Timeout | undefined
    s.busy = true
    s.until = Date.now() + config.deadlineSeconds * 1000
    s.cap = s.until + MORE
    try {
      const work = addon.answered!(kit, s, req, r).then(
        (mine) => ({ mine }),
        (e) => (log(`${s.name} ${req.args[0]}: the add-on's last look at the answer failed: ${why(e)}`), { mine: r }),
      )
      const late = new Promise<null>((ok) => {
        const tick = () => {
          const left = s.until - Date.now()
          if (left <= 0) ok(null)
          else timer = setTimeout(tick, left)
        }
        tick()
      })
      const got = await Promise.race([work, late])
      if (got) return got.mine || r
      log(`${s.name} ${req.args[0]}: the add-on's last look at the answer gave none in time`)
      const rest = Promise.race([work, pause(Math.max(0, (s.cap || 0) - Date.now()))]).then(() => {})
      s.inflight = rest
      void rest.then(() => s.inflight === rest && (s.inflight = undefined))
      hold(rest)
      return r
    } finally {
      clearTimeout(timer)
      s.busy = false
      s.until = 0
      s.last = last = Date.now()
    }
  }

  // On the shared profile a session is a context of its own: its own cookies, storage and tabs. A profile has the one
  // it was started with. state: the cookies and storage a new context takes over, when set viewport changes the scale.
  async function context(s: Session, storageState?: any) {
    s.ids = new Map()
    s.current = null
    s.refInfo = new Map()
    s.refPage = undefined
    s.after = s.seen = null
    s.fills = []
    if (fresh) await wake()
    if (!fresh) {
      s.context = shared || browser!.contexts()[0]
      claim(s)
      return
    }
    s.context = await browser!.newContext({
      viewport: { width: s.view.width, height: s.view.height },
      deviceScaleFactor: s.view.scale,
      colorScheme: s.media.colorScheme || null,
      reducedMotion: s.media.reducedMotion || null,
      storageState,
      ...addon.contextOptions?.(kit, s),
    })
    for (const source of s.inits) await s.context.addInitScript(source)
    if (config.blockAds && !s.ads) await block(s.context)
  }

  // --debug: the tab's uncaught errors, console errors and browser log errors, heard over CDP.
  const debugged = new WeakSet<Page>()
  function debugOn(s: Session, p: Page) {
    if (!addon.debugErrors || !s.debug || debugged.has(p)) return
    debugged.add(p)
    s.context
      .newCDPSession(p)
      .then(async (c) => {
        const add = (t: string) => {
          s.errors.push(
            `${new Date().toTimeString().slice(0, 8)} ${tabId(s, p)} ${String(t).replace(/\s+/g, " ").slice(0, 400)}`,
          )
          if (s.errors.length > 100) s.errors.shift()
        }
        c.on("Runtime.exceptionThrown", (e: any) =>
          add(
            "uncaught " + (e.exceptionDetails.exception?.description || e.exceptionDetails.text || "").split("\n")[0],
          ),
        )
        c.on("Runtime.consoleAPICalled", (e: any) => {
          if (/^(error|assert)$/.test(e.type))
            add("console.error " + e.args.map((a: any) => a.value ?? a.description ?? "").join(" "))
        })
        c.on("Log.entryAdded", (e: any) => {
          if (e.entry.level === "error")
            add(`${e.entry.source} ${e.entry.text}${e.entry.url ? " " + bare(e.entry.url) : ""}`)
        })
        await c.send("Runtime.enable")
        await c.send("Log.enable")
      })
      .catch(() => {})
  }

  // The session that holds each tab now, for what the tab does between commands: a dialog, an error.
  const owner = new WeakMap<Page, Session>()
  function tabId(s: Session, p: Page): string {
    owner.set(p, s)
    debugOn(s, p)
    if (!s.ids.has(p)) {
      s.ids.set(p, "t" + s.nextId++)
      s.context
        .newCDPSession(p)
        .then(async (c) => {
          targets.set(p, (await c.send("Target.getTargetInfo")).targetInfo.targetId)
          await c.detach()
        })
        .catch(() => {})
      // Playwright forces a light colour scheme on pages it attaches to. Give the browser's own back, or the session's.
      p.emulateMedia({
        colorScheme: s.media?.colorScheme || null,
        reducedMotion: s.media?.reducedMotion || null,
        forcedColors: null,
      }).catch(() => {})
      if (!watched.has(p)) addon.tab?.(kit, s, p)
      watchPage(p)
    }
    return s.ids.get(p)!
  }
  const dead = new WeakMap<Page, string>()
  const status = new WeakMap<Page, { code: number; url: string }>()
  const watched = new WeakSet<Page>()
  function watchPage(p: Page) {
    if (watched.has(p)) return
    watched.add(p)
    p.on("crash", () => dead.set(p, "crashed, most likely for want of memory"))
    // A tab a session's page opens is that session's.
    p.on("popup", (q) => {
      const o = owner.get(p)
      if (o && !fresh && !holds(q)) tabId(o, q)
    })
    listen(p, () => owner.get(p))
    p.on("request", (r) => {
      try {
        if (r.isNavigationRequest() && r.frame() === p.mainFrame())
          if (r.method() === "GET") posted.delete(p)
          else posted.add(p)
      } catch {
        /* a frame that went */
      }
    })
    p.on("response", (r) => {
      try {
        if (r.frame() === p.mainFrame() && r.request().isNavigationRequest())
          status.set(p, { code: r.status(), url: r.url() })
      } catch {
        /* a frame that went */
      }
    })
  }

  // What a page is: its HTTP status, while the tab is still at that address, and its title and first heading on show,
  // as a line for an answer, with a ⚠ line when it looks like the app's error or not-found state rather than the page.
  async function about(p: Page): Promise<{ title: string; line: string }> {
    const nav = status.get(p),
      code = nav && nav.url.split("#")[0] === p.url().split("#")[0] ? nav.code : undefined
    const [title, h1] = (await Promise.race([
      p
        .evaluate(() => {
          const h = [...document.querySelectorAll("h1")].find((e) => e.checkVisibility()) as HTMLElement | undefined
          return [document.title, (h?.innerText || "").replace(/\s+/g, " ").trim()]
        })
        .catch(() => null),
      pause(3000).then(() => null),
    ])) || ["", ""]
    const cut = (t: string) => (t.length > 80 ? t.slice(0, 80) + "…" : t)
    const bad = broken({ code, title, h1 })
    return {
      title,
      line:
        `\n  ${code ? `HTTP ${code} · ` : ""}${h1 ? `h1 "${cut(h1)}"` : "no h1"}` +
        (bad
          ? `\n⚠ This looks like an error page, not the page itself: ${cut(bad)}. Check the address and the login before you use or report it.`
          : ""),
    }
  }

  // A tab whose page crashed or stopped answering is no more use, so the next command gets a fresh one at its address.
  async function page(s: Session): Promise<Page> {
    if (s.current && dead.has(s.current)) {
      const url = s.current.url(),
        how = dead.get(s.current)
      s.current.close().catch(() => {})
      s.current = await window(s)
      tabId(s, s.current)
      if (url !== "about:blank") await go(s, s.current, url).catch(() => {})
      s.said += `(The tab had ${how}. This is a fresh one at ${url}.)\n`
    }
    claim(s)
    const pages = own(s)
    if (s.current && pages.includes(s.current)) return s.current
    s.current = pages[0] || (await window(s))
    tabId(s, s.current)
    return s.current
  }

  // Whose tabs are whose. On the fresh browser a session's context is its own. On a profile with oneDriver the driver
  // takes every tab; otherwise a session takes the tabs no live session holds only while no other session holds any.
  const holds = (p: Page) => {
    const o = owner.get(p)
    return !!o && sessions.get(o.name) === o
  }
  function own(s: Session): Page[] {
    const pages = s.context?.pages() || []
    return fresh ? pages : pages.filter((p) => owner.get(p) === s)
  }
  function claim(s: Session) {
    if (fresh || !s.context) return
    const pages = s.context.pages()
    if (solo) pages.forEach((p) => tabId(s, p))
    else if (!pages.some((p) => holds(p) && owner.get(p) !== s))
      pages.filter((p) => !holds(p)).forEach((p) => tabId(s, p))
  }
  // A session's first tab on a profile others drive opens in a window of its own: a tab behind another session's is
  // hidden, and a hidden tab takes no screenshot. A browser that can't open a window gives a tab.
  async function window(s: Session): Promise<Page> {
    if (fresh || solo || !s.context.pages().some((p) => holds(p) && owner.get(p) !== s)) return s.context.newPage()
    const mark = `about:blank#${encodeURIComponent(s.name)}-${Date.now()}`
    const cdp = await (browser || shared?.browser())?.newBrowserCDPSession().catch(() => null)
    if (cdp) {
      try {
        await cdp.send("Target.createTarget", { url: mark, newWindow: true, background: true })
        for (const end = Date.now() + 5000; Date.now() < end; await pause(50)) {
          const p = s.context.pages().find((q) => q.url() === mark && !holds(q))
          if (p) {
            tabId(s, p)
            await p.goto("about:blank").catch(() => {})
            return p
          }
        }
      } catch {
        /* a tab, then */
      } finally {
        cdp.detach().catch(() => {})
      }
    }
    return s.context.newPage()
  }

  // A sign-in to a site waits while another session signs in to the same site on this profile, since both would write
  // its cookies. Returns the release.
  async function signinTurn(s: Session, site: string): Promise<() => void> {
    if (fresh || solo || !site) return () => {}
    const from = Date.now()
    const o0 = signing.get(site)
    if (o0 && o0 !== s.name && sessions.has(o0)) log(`${s.name}: waiting for ${o0}'s sign-in to ${site}`)
    for (let o = o0; o && o !== s.name && sessions.has(o); o = signing.get(site)) {
      if (Date.now() - from > WAIT)
        throw new Error(
          say(
            "signing",
            { other: o, site, profile, waited: Math.round((Date.now() - from) / 1000) },
            `${o} is signing in to ${site} on ${profile}, and ${s.name} waited ${config.waitSeconds} s. Try again.`,
          ),
        )
      await pause(250)
    }
    signing.set(site, s.name)
    return () => signing.get(site) === s.name && signing.delete(site)
  }

  // A bare address gets https, or http for this machine.
  const address = (u: string) =>
    /^(about|data|file|blob|javascript):|^[a-z][a-z0-9+.-]*:\/\//i.test(u)
      ? u
      : (/^(localhost|127\.|\[::1\])/.test(u) ? "http://" : "https://") + u
  async function go(s: Session, p: Page, url: string) {
    if (!url) throw new Error("open <url>")
    const since = Date.now()
    await p.goto(address(url), { waitUntil: "domcontentloaded", timeout: 30000 })
    await p.waitForLoadState("load", { timeout: 10000 }).catch(() => {})
    // What the page fetches and draws as it loads is waited for too, 3 s at most, so the next command finds it.
    await settled(p, since).catch(() => {})
    if (s.human) await settle(s, p)
    return `✓ ${await p.title()}\n  ${p.url()}`
  }

  // The answer never carries a password or one-time code that is in the page's fields.
  async function masked(s: Session, r: Reply): Promise<Reply> {
    const p = s.current
    if (!(r.out || r.aside) || r.out === "✓ Done" || !p || p.isClosed()) return r
    const found = await secrets(p).catch((e) => e as Error)
    if (found instanceof Error) return r.code ? r : { code: 1, out: "✗ " + found.message, aside: r.aside }
    return { ...r, out: mask(r.out, found), ...(r.aside ? { aside: mask(r.aside, found) } : {}) }
  }

  // Each command has one deadline for its whole turn: the add-on's check before it, the command, the add-on's check
  // after it and the masking of its answer. So nothing that never answers can hold the session's later commands. An
  // add-on that has real work to do (a captcha to solve) asks for more time with kit.more, up to MORE in all.
  const STUCK = Symbol("stuck")
  const MORE = 600000
  // The time a wait may take over the deadline: its milliseconds, or its --timeout (30 s).
  const waitCap = (rest: string[]) => {
    const i = rest.indexOf("--timeout")
    return (i >= 0 && Number(rest[i + 1])) || 30000
  }
  const waitMs = (a: string[]) => (a[0] !== "wait" ? 0 : /^\d+$/.test(a[1] || "") ? Number(a[1]) : waitCap(a))
  async function run(s: Session, req: Request): Promise<Reply> {
    const a = req.args
    s.busy = true
    let timer: NodeJS.Timeout | undefined
    const typing = s.human && /^(type|fill)$/.test(a[0]) ? a.slice(2).join(" ").length * 300 : 0
    const limit =
      config.deadlineSeconds * 1000 +
      waitMs(a) +
      typing +
      (/^(signin|passkey|fill-form)$/.test(a[0]) || (a[0] === "get" && a.includes("--all")) ? 60000 : 0) +
      (a[0] === "screenshot" && a.some((x) => /^(--full|-f)$/.test(x)) ? 60000 : 0) +
      (a[0] === "screenshot" && a.includes("--widths")
        ? 30000 * (a[a.indexOf("--widths") + 1] || "").split(",").length
        : 0)
    s.notes = []
    // What a command meets on its way, said after its answer: a ref found again after a redraw, a dialog answered.
    const told = () => s.notes.map((l) => "\n" + l).join("")
    // A command dropped at its deadline stops at its next step on the page. This one waits up to 5 s for it to end, so
    // the two never act on the page at once.
    if (s.inflight) await Promise.race([s.inflight, pause(5000)])
    s.inflight = undefined
    const turn: Turn = (s.turn = { dropped: false })
    const began = Date.now()
    s.until = began + limit
    s.cap = s.until + MORE
    // The timer reads the deadline each time it fires, so more time asked for moves it.
    const late = new Promise<never>((_, no) => {
      const tick = () => {
        const left = s.until - Date.now()
        if (left <= 0) no(STUCK)
        else timer = setTimeout(tick, left)
      }
      tick()
    })
    late.catch(() => {})
    // How far the turn got, and the command's own answer once it has one.
    const at = { stage: "before" as "before" | "command" | "after", ran: undefined as Reply | undefined }
    const whole = (async (): Promise<Reply> => {
      try {
        if (s.halted && (!READS.test(a[0]) || (a[0] === "get" && a.includes("--all"))))
          return {
            code: WARNED,
            out: `⚠ Stopped: ${s.halted}. Only get, snapshot, screenshot and tab list run now. Run close to end the session.`,
          }
        // An add-on's own check comes first. One that ends past the deadline runs nothing.
        if (addon.before) s.said += (await addon.before(kit, s, req)) || ""
        if (turn.dropped) throw STUCK
        at.stage = "command"
        let r: Reply = { code: 0, out: await command(s, req) }
        if (turn.dropped) throw STUCK
        r.out += told()
        if (/\(it went in; /.test(r.out)) log(`${s.name} ${a[0]}: went in, then the page held it past its time`)
        r.code = answered(a[0], r.out)
        at.ran = r
        at.stage = "after"
        if (addon.after) {
          const mine = await addon.after(kit, s, req, r.out)
          r = { ...mine, code: mine.code || r.code }
        }
        if (!addon.noWarnings && !s.halted && s.current && !s.current.isClosed()) {
          // The last navigation's status counts only while the tab is still at that address.
          const nav = status.get(s.current)
          const here = nav && nav.url.split("#")[0] === s.current.url().split("#")[0] ? nav : undefined
          const seen = warning(await look(s.current, here))
          if (seen && !turn.dropped) {
            s.halted = `${siteOf(s.current.url())} showed "${seen}"`
            log(`${s.name} ${a[0]}: ${s.halted}`)
            r = {
              code: WARNED,
              out:
                r.out +
                `\n⚠ ${s.halted}. Stopped: pagehand does not try to get past this. Report it to a person, then close.`,
            }
          }
        }
        // eval and get answer with a value a script may parse, so what they met on the way goes on stderr.
        const value = /^(eval|get)$/.test(a[0])
        return await masked(s, { ...r, out: (value ? "" : s.said) + r.out, aside: s.aside + (value ? s.said : "") })
      } catch (e) {
        if (e === STUCK || turn.dropped) throw STUCK
        if (addon.failed) {
          const r = await addon.failed(kit, s, req, e, s.said)
          if (r) {
            s.after = null
            return await masked(s, { ...r, aside: s.aside + (r.aside || "") })
          }
        }
        s.after = null
        // What a click was doing when its time ran out, so a click reported failed can be checked later.
        if (/^(click|check|uncheck)$/.test(a[0]) && /Timeout \d+ms/.test(String((e as Error)?.message)))
          log(`${s.name} ${a[0]}: timed out at: ${steps(e) || "finding it"}`)
        return await masked(s, { code: 1, out: s.said + "✗ " + why(e) + told(), aside: s.aside })
      }
    })()
    try {
      return await Promise.race([whole, late])
    } catch (e) {
      if (e !== STUCK) throw e
      s.after = null
      turn.dropped = true
      // The dropped work is remembered until it ends, so the next command gives it a moment and a park waits for it.
      const rest = whole.then(
        () => {},
        () => {},
      )
      s.inflight = rest
      void rest.then(() => s.inflight === rest && (s.inflight = undefined))
      const alive =
        s.current &&
        (await Promise.race([
          s.current.evaluate("1").then(
            () => true,
            () => false,
          ),
          pause(3000).then(() => false),
        ]))
      if (s.current && !alive) dead.set(s.current, "stopped answering")
      log(
        `${s.name} ${a[0]}: no answer${at.stage === "command" ? "" : ` from the add-on's check ${at.stage} it`}${alive ? "" : ", tab stuck"}`,
      )
      const secs = Math.round((Date.now() - began) / 1000)
      if (!alive && !(await answers())) {
        setTimeout(restart, 100)
        return {
          code: 1,
          out: say(
            "restarting",
            { secs },
            `✗ No answer in ${secs} seconds, and the browser could not run a blank tab either, so it is starting again. The next command reopens this session at its last address.`,
          ),
        }
      }
      const tab = alive
        ? "The page still answers."
        : say("stuck", {}, "The tab is stuck: the next command opens a fresh one at the same address.")
      if (at.stage === "before")
        return {
          code: 1,
          out: `✗ Not run: the check before the command gave no answer in ${secs} seconds. ${tab}`,
        }
      // The command ran and has its answer: only the check after it is dropped. The answer keeps its exit code.
      const ran = at.ran
      if (at.stage === "after" && ran) {
        const value = /^(eval|get)$/.test(a[0])
        const note = `(The check after the command gave no answer in ${secs} seconds, so it was dropped. ${tab})`
        const r = await within(
          masked(s, { ...ran, out: (value ? "" : s.said) + ran.out, aside: s.aside + (value ? s.said : "") }).catch(
            () => null,
          ),
          3000,
          null,
        )
        // An answer that could not be checked for secrets is not given.
        return r
          ? { ...r, ...(value ? { aside: (r.aside || "") + note + "\n" } : { out: r.out + "\n" + note }) }
          : { code: ran.code, out: "✓ Done\n" + note }
      }
      return {
        code: 1,
        out: `✗ No answer in ${secs} seconds, so the command was dropped: it stops before its next step on the page. ${tab}`,
      }
    } finally {
      clearTimeout(timer)
      // An answer readied by dialog is for the next command alone.
      if (a[0] !== "dialog") s.arm = null
      if (!KEEPS.test(a[0])) s.after = null
      if (WRITES.test(a[0]) && s.current && !s.current.isClosed())
        await docOf(s.current).then((d) => d && wrote.set(s.current!, d))
      s.said = ""
      s.aside = ""
      s.busy = false
      s.until = 0
      s.last = last = Date.now()
    }
  }

  // wait <ms>, or for a condition: <sel> shown, --gone <sel>, --text <words> shown, --url [part], --idle. Each
  // condition has --timeout <ms> (30 s), and says so when it runs out.
  async function waitFor(s: Session, p: Page, rest: string[]): Promise<string> {
    const cap = waitCap(rest)
    const at = rest.indexOf("--timeout")
    const words = at < 0 ? rest : [...rest.slice(0, at), ...rest.slice(at + 2)]
    const [how, ...more] = words
    const from = Date.now()
    const took = () => `${((Date.now() - from) / 1000).toFixed(1)} s`
    const ran = (what: string) => (e: unknown) => {
      if (!/Timeout \d+ms exceeded/.test(String((e as Error)?.message))) throw e
      throw new Error(`${what} in ${cap / 1000} s. snapshot shows the page as it is.`)
    }
    if (!how)
      throw new Error("wait <ms> | <sel> | --gone <sel> | --text <words> | --url [part] | --idle, with --timeout <ms>")
    if (/^\d+$/.test(how)) {
      await p.waitForTimeout(Number(how))
      return "✓ Done"
    }
    if (how === "--idle") {
      const moving = await steady(p, cap)
      if (moving)
        throw new Error(`The page was not idle in ${cap / 1000} s: ${moving}. snapshot shows the page as it is.`)
      return `✓ Idle (${took()})`
    }
    if (how === "--text") {
      const text = more.join(" ")
      if (!text) throw new Error("wait --text <words>")
      await p
        .getByText(text)
        .first()
        .waitFor({ state: "visible", timeout: cap })
        .catch(ran(`${JSON.stringify(text)} did not show`))
      return `✓ ${JSON.stringify(text)} shows (${took()})`
    }
    if (how === "--url") {
      const part = more[0] || "",
        was = p.url()
      await p
        .waitForURL((u) => (part ? u.href.includes(part) : u.href !== was), { timeout: cap, waitUntil: "commit" })
        .catch(ran(part ? `The address did not come to hold ${JSON.stringify(part)}` : "The address did not change"))
      return `✓ Now at ${p.url()} (${took()})`
    }
    if (how === "--gone") {
      if (!more[0]) throw new Error("wait --gone <sel>")
      // A ref the page has already taken away is gone.
      const l = await find(s, p, more[0]).catch((e) => {
        if (/ is gone: /.test(String(e?.message))) return null
        throw e
      })
      await l?.waitFor({ state: "hidden", timeout: cap }).catch(ran(`${more[0]} was still there`))
      return `✓ ${more[0]} is gone (${took()})`
    }
    if (how.startsWith("--"))
      throw new Error(
        `wait has no ${how}. It has --gone <sel>, --text <words>, --url [part], --idle and --timeout <ms>.`,
      )
    await (await find(s, p, how)).waitFor({ timeout: cap }).catch(ran(`${how} did not show`))
    return `✓ ${how} shows (${took()})`
  }

  async function command(s: Session, req: Request): Promise<string> {
    const [cmd, ...rest] = req.args
    const p = await page(s)
    const t = { timeout: 10000 }
    const file = (f: string) => path.resolve(s.cwd || "/", f)
    const text = rest.slice(1).join(" ")
    const mine = addon.commands?.[cmd]
    if (/^(signin|passkey|login)$/.test(cmd)) {
      const at = rest.find((r) => /^https?:/.test(r))
      const done = await signinTurn(s, siteOf(at || p.url()) || rest[0] || "")
      try {
        if (mine) return await mine(kit, s, p, rest, req)
        return await command(s, { ...req, args: ["_" + cmd, ...rest] })
      } finally {
        done()
      }
    }
    if (mine) return mine(kit, s, p, rest, req)
    switch (cmd) {
      case "open":
      case "navigate":
      case "goto":
        return (await go(s, p, rest[0])) + (await about(p)).line
      case "back":
        await p.goBack({ waitUntil: "domcontentloaded", timeout: 30000 })
        if (s.human) await settle(s, p)
        return `✓ ${p.url()}`
      case "reload":
        await p.reload({ waitUntil: "domcontentloaded", timeout: 30000 })
        if (s.human) await settle(s, p)
        return `✓ ${p.url()}`
      case "snapshot":
        return snapshot(s, p, rest)
      case "click": {
        // click <x>,<y> (or <x> <y>) clicks a point in the view, as screenshot --annotate shows it.
        const xy = rest.join(",").match(/^(\d+(?:\.\d+)?),+(\d+(?:\.\d+)?)$/)
        if (xy && rest.length <= 2) {
          const [x, y] = [Number(xy[1]), Number(xy[2])]
          return receipt(s, p, `clicked at ${x},${y}`, () => (s.human ? pressAt(s, p, x, y) : p.mouse.click(x, y)))
        }
        await commit(s, p, rest[0], true)
        const l = await find(s, p, rest[0])
        return receipt(s, p, `clicked ${label(s, rest[0])}`, () => (s.human ? press(s, l, t) : l.click(t)), {
          clicks: true,
        })
      }
      case "hover": {
        const l = await find(s, p, rest[0])
        return receipt(s, p, `hovered over ${label(s, rest[0])}`, () => (s.human ? reach(s, l) : l.hover(t)))
      }
      case "fill":
      case "type": {
        await commit(s, p, rest[0])
        const l = await find(s, p, rest[0]),
          fill = cmd === "fill"
        return receipt(
          s,
          p,
          `${fill ? "filled" : "typed into"} ${label(s, rest[0])}`,
          () =>
            s.human
              ? keys(s, l, text, fill, t)
              : fill
                ? l.fill(text, t)
                : l.pressSequentially(text, { ...t, delay: 40 }),
          { field: l, sel: rest[0] },
        )
      }
      case "select": {
        await commit(s, p, rest[0])
        const l = await find(s, p, rest[0])
        if (!text) throw new Error("select <sel> <option>: the option by its words or value.")
        let got = ""
        return receipt(
          s,
          p,
          () => `chose "${got}" in ${label(s, rest[0])}`,
          async () => {
            got = await choose(s, p, l, text, t, label(s, rest[0]))
          },
          { field: l, sel: rest[0] },
        )
      }
      case "check":
      case "uncheck": {
        await commit(s, p, rest[0], true)
        const l = await find(s, p, rest[0]),
          on = cmd === "check"
        return receipt(
          s,
          p,
          `${on ? "checked" : "unchecked"} ${label(s, rest[0])}`,
          () => tick(s, p, l, on, t, label(s, rest[0])),
          { field: l, sel: rest[0], clicks: true },
        )
      }
      case "fill-form":
        return fillForm(s, p, rest.join(" "), t, file)
      case "upload": {
        const l = await find(s, p, rest[0])
        const n = rest.length - 1
        const said = await receipt(s, p, `gave ${label(s, rest[0])} ${n} file${n === 1 ? "" : "s"}`, () =>
          l.setInputFiles(rest.slice(1).map(file), t),
        )
        // A file input's choice is not in the page's text, so the answer reads it back from the input.
        const names = await l
          .evaluate((e: any) => {
            const i = e.files ? e : e.control || e.querySelector?.("input[type=file]")
            return i?.files ? [...i.files].map((f: any) => f.name as string) : null
          })
          .catch(() => null)
        if (!names) return said
        const [head, ...more] = said.split("\n"),
          holds = names.length ? `: it holds ${names.join(", ")}` : ": it holds no file",
          at = head.indexOf(" → ")
        const line = at < 0 ? head + holds : head.slice(0, at) + holds + head.slice(at).replace(/^ → no change$/, "")
        return [line, ...more].join("\n")
      }
      case "press":
      case "key":
        return receipt(s, p, `pressed ${rest[0]}`, async () => {
          if (s.human) await pause(rnd(150, 500))
          await p.keyboard.press(rest[0], s.human ? { delay: rnd(40, 110) } : {})
        })
      case "focus": {
        await (await find(s, p, rest[0])).focus(t)
        return `✓ focused ${label(s, rest[0])}`
      }
      case "scroll": {
        // scroll <sel> brings a thing into view; scroll [up|down|left|right] [px] turns the wheel.
        if (rest[0] && !/^(up|down|left|right|\d+)$/.test(rest[0])) {
          const l = await find(s, p, rest[0])
          if (s.human) await reach(s, l)
          else await l.scrollIntoViewIfNeeded(t)
          return `✓ scrolled to ${label(s, rest[0])}`
        }
        const bare = /^\d+$/.test(rest[0] || "")
        const px = Number(bare ? rest[0] : rest[1] || 300),
          d = bare ? "down" : rest[0] || "down"
        const dx = d === "left" ? -px : d === "right" ? px : 0,
          dy = d === "up" ? -px : d === "down" ? px : 0
        if (s.human) {
          await wheel(s, p, dx, dy)
          await pause(rnd(300, 900))
          return "✓ Done"
        }
        const v = p.viewportSize() || { width: 1440, height: 900 }
        await p.mouse.move(v.width / 2, v.height / 2)
        await p.mouse.wheel(dx, dy)
        return "✓ Done"
      }
      case "wait":
        return waitFor(s, p, rest)
      case "get":
        return get(s, p, rest, t)
      case "url":
        return p.url()
      case "title":
        return p.title()
      case "dialog": {
        if (rest[0] === "accept" || rest[0] === "dismiss") {
          const arm = (s.arm = { accept: rest[0] === "accept", text: rest.length > 1 ? rest.slice(1).join(" ") : null })
          const how = arm.accept ? "accepted" + (arm.text != null ? ` with "${arm.text}"` : "") : "dismissed"
          return `✓ The next command's dialog will be ${how}. Now run the action that opens it.`
        }
        if (rest[0]) throw new Error("dialog [accept [text] | dismiss]")
        const at = (d: { at: number }) => new Date(d.at).toTimeString().slice(0, 8)
        return (
          s.dialogs
            .slice(-10)
            .map((d) => `${at(d)} ${d.type} "${d.text}" was ${d.how}`)
            .join("\n") || "(no dialogs in this session)"
        )
      }
      case "network":
        return network(p, rest, file)
      case "errors":
        if (addon.debugErrors && !s.debug)
          return "(no errors kept: this session was not started with --debug. Run any command with --debug to start keeping them.)"
        if (rest[0] === "clear") {
          s.errors = []
          return "✓ Cleared the errors"
        }
        return s.errors.slice(-40).join("\n") || "(no errors yet)"
      case "eval": {
        // A page that moves on drops what the eval was waiting for, and never says so. A second's grace, then say it.
        let moved: ((f: any) => void) | undefined
        const left = new Promise<never>((_, no) => {
          moved = (f) =>
            f === p.mainFrame() &&
            setTimeout(
              no,
              1000,
              new Error(`The page moved to ${p.url()} while the eval was waiting, so its answer is lost.`),
            )
        })
        const main = rest[0] === "--main",
          js = (main ? rest.slice(1) : rest).join(" ")
        const src = String(p.mainFrame().evaluate),
          apart = /isolatedContext/.test(src),
          optionsStyle = /options\?\.isolatedContext/.test(src)
        const ran =
          main && apart
            ? optionsStyle
              ? (p as any).evaluate(js, undefined, { isolatedContext: false })
              : (p as any).evaluate(js, undefined, undefined, false)
            : p.evaluate(js)
        p.on("framenavigated", moved!)
        const r = await Promise.race([ran, left])
          .catch((e) => {
            if (main || !apart || !/is not defined/.test(String(e?.message))) throw e
            throw new Error(
              String(e.message).split("\n")[0] +
                `. If the page's own scripts define it, eval --main runs among them: ${NAME()} eval --main <js>`,
            )
          })
          .finally(() => p.off("framenavigated", moved!))
        return r === undefined ? "undefined" : JSON.stringify(r)
      }
      case "screenshot": {
        // screenshot [sel] [path] [--full] [--widths 1440,390x844]: a word that ends as a picture does is the path;
        // another is the thing to draw. --widths takes one picture at each width, path-<width>.png, then puts the
        // view back. A width may name its height; else it is 900, or 844 under 700 wide, as a phone's.
        const wi = rest.indexOf("--widths"),
          widths = wi >= 0 ? rest.splice(wi, 2)[1] || "" : ""
        if (wi >= 0 && !/^\d+(x\d+)?(,\d+(x\d+)?)*$/.test(widths))
          throw new Error("screenshot [path] --widths 1440,390 (a width may name its height: 390x844)")
        const words = rest.filter((x) => !/^(--full|-f|--annotate|-a)$/.test(x)),
          picture = /\.(png|jpe?g)$/i
        const sel = words.length > 1 || (words[0] && !picture.test(words[0])) ? words[0] : null
        const to = file(
          words.find((x) => picture.test(x) && x !== sel) || path.join(os.tmpdir(), `pagehand-${Date.now()}.png`),
        )
        // A reopened page paints again from its load, as it did the first time: the first picture waits 2 s for it.
        if (s.restored) {
          const wait = s.restored + 2000 - Date.now()
          s.restored = 0
          if (wait > 0) await pause(wait)
        }
        if (rest.some((x) => /^(--annotate|-a)$/.test(x))) return annotate(s, p, to)
        if (widths) {
          const full = rest.some((x) => /^(--full|-f)$/.test(x)),
            lines: string[] = [],
            emulated = !!p.viewportSize(),
            resize = (w: number, h: number) =>
              emulated ? p.setViewportSize({ width: w, height: h }) : setView(p, w, h, s.view.scale)
          try {
            for (const size of widths.split(",")) {
              const [width, h] = size.split("x").map(Number),
                height = h || (width < 700 ? 844 : 900),
                at = to.replace(/(\.\w+)$/, `-${size}$1`)
              await resize(width, height)
              // A browser that shows scrollbars lays a page out narrower than its window. The window grows by the
              // bar, so the page is laid out at the width named, as on a phone, and the picture is that wide.
              const bar = await p.evaluate(() => innerWidth - document.documentElement.clientWidth).catch(() => 0)
              if (bar > 0) await resize(width + bar, height)
              const moving = await steady(p, full ? 8000 : 5000)
              const note = await shoot(p, () =>
                p.screenshot({
                  path: at,
                  fullPage: full,
                  timeout: full ? 90000 : 30000,
                  ...(bar > 0 && !full ? { clip: { x: 0, y: 0, width, height } } : {}),
                }),
              )
              lines.push(
                `✓ ${width}x${height}: ${at}${note}${moving ? ` (not still after ${full ? 8 : 5} s, as ${moving})` : ""}`,
              )
            }
          } finally {
            if (emulated) await p.setViewportSize({ width: s.view.width, height: s.view.height }).catch(() => {})
            else await clearView(p).catch(() => {})
          }
          const it = await about(p)
          return `${lines.join("\n")}\n  "${it.title}" at ${p.url()}${it.line.replace(/^\n {2}/, " · ")}`
        }
        const l = sel ? await find(s, p, sel) : null,
          fullPage = rest.some((x) => /^(--full|-f)$/.test(x))
        const moving = await steady(p, fullPage ? 8000 : 5000)
        const note = await shoot(p, () =>
          l
            ? l.screenshot({ path: to, ...t })
            : p.screenshot({ path: to, fullPage, timeout: fullPage ? 90000 : 30000 }),
        )
        const it = await about(p)
        return (
          `✓ Screenshot saved to ${to}${note}\n  "${it.title}" at ${p.url()}${it.line.replace(/^\n {2}/, " · ")}` +
          (moving
            ? `\n(The page was not still after ${fullPage ? 8 : 5} s, as ${moving}: the picture may catch it mid-change.)`
            : "")
        )
      }
      case "download": {
        const l = await find(s, p, rest[0])
        const [got] = await Promise.all([
          p.waitForEvent("download", { timeout: 30000 }),
          s.human ? press(s, l, t) : l.click(t),
        ])
        const to = file(rest[1] || got.suggestedFilename())
        await got.saveAs(to)
        return `✓ Saved to ${to}`
      }
      case "set":
        return set(s, p, rest)
      case "init": {
        if (!fresh)
          throw new Error(say("init-shared", {}, "init is for the fresh browser, whose sessions are their own."))
        if (!rest[0]) throw new Error("init <file.js>")
        const source = fs.readFileSync(file(rest[0]), "utf8")
        s.inits.push(source)
        await s.context.addInitScript(source)
        return `✓ Runs in each page from the next one opened (${s.inits.length} in this session)`
      }
      // Brings a Playwright storage state into this session: its cookies, then each origin's localStorage. The file is
      // read here, never printed.
      case "import": {
        if (!rest[0]) throw new Error("import <storage-state.json>")
        const state = JSON.parse(fs.readFileSync(file(rest[0]), "utf8"))
        await p
          .context()
          .addCookies((state.cookies || []).map((c: any) => ({ ...c, expires: c.expires > 0 ? c.expires : -1 })))
        let kept = 0
        const stores = (state.origins || []).filter((o: any) => o.localStorage?.length)
        for (const o of stores) {
          const q = await window(s)
          try {
            await q.goto(o.origin, { waitUntil: "domcontentloaded", timeout: 20000 })
            await q.evaluate((items: { name: string; value: string }[]) => {
              for (const i of items) localStorage.setItem(i.name, i.value)
            }, o.localStorage)
            kept++
          } catch {
            /* a site that would not load keeps its storage out */
          } finally {
            await q.close()
          }
        }
        return `✓ ${state.cookies?.length || 0} cookies, ${kept} of ${stores.length} sites' storage`
      }
      case "tab":
        return tab(s, p, rest)
      case "_signin":
      case "_passkey": {
        const vault = vaultOf(req.vault || config.vault, {
          ...process.env,
          ...(req.bwSession ? { BW_SESSION: req.bwSession } : {}),
        })
        const ctx = {
          pointer: s,
          page: p,
          vault,
          go: (u: string) => go(s, p, u),
          hold: (w: WebAuthn | null) => {
            s.webauthn = w
          },
          profile: fresh ? undefined : profile,
        }
        // signin <url>: the item is found by the site, the profile's own first.
        if (cmd === "_signin")
          return signin(
            ctx,
            /^https?:/.test(rest[0] || "") ? undefined : rest[0],
            /^https?:/.test(rest[0] || "") ? rest[0] : rest[1],
          )
        return passkey(ctx, rest[0], rest[1] ? await find(s, p, rest[1]) : undefined)
      }
      default:
        throw new Error(
          `Unknown command: ${cmd}.${nearVerb(cmd) ? ` Did you mean ${nearVerb(cmd)}?` : ""} Run ${NAME()} help.`,
        )
    }
  }

  async function set(s: Session, p: Page, [what, ...v]: string[]) {
    if (what === "viewport") {
      const [width, height, scale] = [Number(v[0]), Number(v[1]), Number(v[2] || s.view.scale)]
      if (!width || !height) throw new Error("set viewport <width> <height> [scale]")
      const rescale = scale !== s.view.scale
      s.view = { width, height, scale }
      if (!rescale) {
        for (const q of own(s)) await q.setViewportSize({ width, height })
        return "✓ Done"
      }
      if (!fresh) throw new Error(say("scale-shared", {}, "Only the fresh browser changes scale."))
      // Scale is fixed when a context is made, so a new one takes the old one's cookies and storage and reopens its page.
      const url = p.url(),
        state = await s.context.storageState()
      await s.context.close()
      await context(s, state)
      if (url !== "about:blank") await go(s, await page(s), url)
      return "✓ Done"
    }
    if (what === "media") {
      const colorScheme = (v.find((x) => x === "dark" || x === "light") as "dark" | "light") || undefined
      const reducedMotion = v.includes("reduced-motion") ? ("reduce" as const) : undefined
      s.media = { colorScheme, reducedMotion }
      for (const q of own(s))
        await q.emulateMedia({ colorScheme: colorScheme || null, reducedMotion: reducedMotion || null })
      return "✓ Done"
    }
    throw new Error("set viewport <width> <height> [scale] | set media [light|dark] [reduced-motion]")
  }

  async function tab(s: Session, p: Page, [op, arg]: string[]) {
    const pages = own(s)
    const line = async (q: Page) =>
      `${q === p ? "→" : " "} [${tabId(s, q)}] ${await q.title().catch(() => "")} - ${q.url()}`
    const byId = (id: string) => {
      const q = pages.find((x) => tabId(s, x) === id)
      if (!q) throw new Error(`No tab ${id}`)
      return q
    }
    if (!op || op === "list") return (await Promise.all(pages.map(line))).join("\n")
    if (op === "new") {
      s.current = await window(s)
      tabId(s, s.current)
      await s.current.bringToFront()
      if (arg) await go(s, s.current, arg)
      return `✓ [${tabId(s, s.current)}] ${s.current.url()}`
    }
    if (op === "close") {
      const q = arg ? byId(arg) : p,
        id = tabId(s, q)
      await q.close()
      if (q === s.current) s.current = null
      return `✓ Tab [${id}] closed`
    }
    s.current = byId(op)
    await s.current.bringToFront()
    p = s.current
    return line(s.current)
  }
}

/** Takes the start lock, or answers false when a live server holds it. */
/** The exit code of a sign-in's answer, which says how it went rather than throwing: ✗ needs a person (by any name) is 6,
 * ✗ not found (or several items, unnamed) is 2, any other ✗ is 1. Other verbs' answers are page text, so they are left at 0. */
export function answered(verb: string, out: string): number {
  if (!/^_?(signin|passkey|login)$/.test(verb)) return 0
  const first = out.split("\n").find((l) => l.trim()) || ""
  if (!first.startsWith("✗")) return 0
  return /^✗ needs (?!a look)/.test(first) ? 6 : /^✗ (not found|\d+ vault items match)/.test(first) ? 2 : 1
}

export function takeLock(file: string): boolean {
  for (let i = 0; i < 2; i++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx", mode: 0o600 })
      return true
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e
      const pid = Number(fs.readFileSync(file, "utf8")) || 0
      if (pid && alive(pid)) return false
      fs.rmSync(file, { force: true })
    }
  }
  return false
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e: any) {
    return e.code === "EPERM"
  }
}
