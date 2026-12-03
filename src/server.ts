// One server per browser. It holds the browser, each session's tabs and refs, the waiting line for a profile, and
// stops the browser when it is idle or past its memory limit. Clients talk to it over a Unix socket that only this
// user can open, one JSON line each way.
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { chromium, type Browser, type BrowserContext, type Page } from "playwright"
import { annotate } from "./annotate.ts"
import { FRESH, loadConfig, lockOf, noteOf, profileDir, socketOf, type Config } from "./config.ts"
import { choose, fillForm } from "./forms.ts"
import { glide, keys, pause, press, reach, rnd, settle, wheel } from "./human.ts"
import { find, label, receipt, secrets, snapshot } from "./look.ts"
import { mask } from "./mask.ts"
import { treeMB } from "./memory.ts"
import { detach, type WebAuthn } from "./passkey.ts"
import { get } from "./read.ts"
import { nearVerb, note, prune } from "./runlog.ts"
import type { Session } from "./session.ts"
import { passkey, signin } from "./signin.ts"
import { vaultOf } from "./vault.ts"
import { look, siteOf, warning } from "./warn.ts"
import { listen, network } from "./watch.ts"

export interface Request {
  session: string
  args: string[]
  cwd: string
  human?: boolean
  show?: boolean
  vault?: "rbw" | "bw"
  /** BW_SESSION, when the client has one, so bw unlocked after the server started still works. */
  bwSession?: string
}

export interface Reply {
  code: number
  out: string
  /** The server ends after this reply. */
  last?: boolean
}

/** Exit codes: 0 done, 1 failed, 3 the profile or a seat stayed busy, 5 a site warned. */
export const BUSY = 3,
  WARNED = 5
const READS = /^(get|snapshot|screenshot|tab|status|close|url|title|network|errors|dialog)$/
/** After these the page is as the last receipt or snapshot saw it, so the next receipt compares with that. */
const KEEPS =
  /^(snapshot|get|url|title|screenshot|network|errors|dialog|click|hover|fill|type|select|upload|press|check|uncheck|status)$/
const CLOSE = /^(close|done|stop)$/

const ms = (name: string, fallback: number) => Number(process.env[name]) || fallback

export async function serve(profile: string, show: boolean): Promise<void> {
  const config: Config = loadConfig()
  const fresh = profile === FRESH
  const sock = socketOf(profile),
    lock = lockOf(profile)
  const IDLE = config.idleMinutes * 60000,
    WAIT = config.waitSeconds * 1000,
    ABANDON = config.abandonMinutes * 60000
  const log = (line: string) => console.error(new Date().toTimeString().slice(0, 8), line)

  // The start lock: one server per profile, however many clients start one at once. The file holds the server's pid;
  // a file whose server is gone is stale and taken over.
  if (!takeLock(lock)) process.exit(0)
  const quit = (code = 0) => {
    try {
      if (fs.readFileSync(lock, "utf8") === String(process.pid)) fs.rmSync(lock, { force: true })
    } catch {
      /* gone already */
    }
    try {
      fs.rmSync(sock, { force: true })
    } catch {
      /* gone already */
    }
    process.exit(code)
  }
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => stop("signal").then(() => quit()))

  let browser: Browser | null = null
  let shared: BrowserContext | null = null
  try {
    const launch = { headless: !show, ...(config.executablePath ? { executablePath: config.executablePath } : {}) }
    if (fresh) browser = await chromium.launch(launch)
    else {
      fs.mkdirSync(profileDir(profile), { recursive: true, mode: 0o700 })
      shared = await chromium.launchPersistentContext(profileDir(profile), {
        ...launch,
        viewport: { width: 1440, height: 900 },
      })
    }
  } catch (e: any) {
    log(`the browser would not start: ${e.message}`)
    fs.writeFileSync(noteOf(profile), `✗ The browser would not start: ${String(e.message).split("\n")[0]}`, {
      mode: 0o600,
    })
    quit(1)
  }
  if (browser) browser.on("disconnected", () => ending || quit())
  else shared!.on("close", () => ending || quit())

  const sessions = new Map<string, Session>()
  const line: string[] = []
  const released = new Map<string, string>()
  let last = Date.now(),
    ending = false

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
        const reply = (r: Reply) => c.end(JSON.stringify(r), () => r.last && quit())
        let req: Request
        try {
          req = JSON.parse(data)
        } catch {
          return reply({ code: 1, out: "✗ A request is one line of JSON." })
        }
        receive(req, () => left).then(reply, (e) => reply({ code: 1, out: "✗ " + why(e) }))
      })
    })
    .listen(sock, () => fs.chmodSync(sock, 0o600))
  log(`started ${profile}${show ? " with a window" : ""}`)
  prune()

  setInterval(sweep, ms("PAGEHAND_SWEEP_MS", 30000)).unref()
  setInterval(watch, ms("PAGEHAND_WATCH_MS", 15000)).unref()

  function why(e: any): string {
    const [first, ...more] = String(e?.message || e).split("\n")
    const waiting = more.find((l) => l.includes("waiting for"))
    if (/crashed/i.test(first))
      return "The tab crashed, most likely for want of memory. The next command opens a fresh one."
    return (
      first +
      (waiting
        ? " It was " + waiting.replace(new RegExp(String.fromCharCode(27) + "\\[\\d+m", "g"), "").replace(/^[\s-]+/, "")
        : "")
    ).replace(/^\w+\.\w+: /, "")
  }
  const mins = (t: number) => Math.round((Date.now() - t) / 60000)
  const memory = () => treeMB()

  async function stop(how: string) {
    if (ending) return
    ending = true
    for (const s of sessions.values()) await detach(s.webauthn)
    await Promise.race([(shared || browser)?.close().catch(() => {}), pause(10000)])
    log(`stop: ${how}`)
  }

  // A fresh session idle for the idle time loses its tabs. A browser no one has used for that long stops.
  async function sweep() {
    const quiet = (s: Session) => Date.now() - Math.max(s.last, s.until || 0)
    for (const s of [...sessions.values()])
      if (fresh && quiet(s) > IDLE) {
        log(`${s.name}: idle, closed`)
        await end(s)
      }
    if (Date.now() - Math.max(last, ...[...sessions.values()].map((s) => s.until || 0)) > IDLE) {
      await stop("idle")
      quit()
    }
  }

  // Past its memory limit the browser stops, and the next command says why.
  async function watch() {
    if (ending) return
    const mb = memory()
    if (mb <= config.memoryMB) return
    const note = `(The ${profile} browser was stopped at ${new Date().toTimeString().slice(0, 5)}: it used ${mb} MB, over its limit of ${config.memoryMB} MB. This is a fresh start; set memoryMB in the config to change the limit.)`
    fs.writeFileSync(noteOf(profile), note, { mode: 0o600 })
    log(`stop: ${mb} MB, over ${config.memoryMB} MB`)
    await stop("memory")
    quit()
  }

  async function end(s: Session) {
    sessions.delete(s.name)
    await detach(s.webauthn)
    s.webauthn = null
    if (fresh) await Promise.race([s.context.close().catch(() => {}), pause(3000)])
  }

  // The next holder of a profile starts on one empty tab, with the cookies as they are.
  async function blank() {
    if (!shared) return
    try {
      const [first, ...others] = shared.pages()
      for (const p of others) await p.close()
      if (first && first.url() !== "about:blank") await first.goto("about:blank", { timeout: 5000 })
    } catch {
      /* a stuck tab is replaced at the next command */
    }
  }

  async function receive(req: Request, gone: () => boolean): Promise<Reply> {
    const { session: name, args } = req
    if (args[0] === "status") {
      const who = [...sessions.values()].map((s) => `${s.name} (idle ${mins(s.last)} min)`).join(", ") || "no one"
      const waiting = line.length ? `, waiting: ${line.join(", ")}` : ""
      return { code: 0, out: `${profile}: ${memory()} MB, ${fresh ? "sessions" : "driven by"} ${who}${waiting}` }
    }
    log(`${name} ${args[0]}`)
    // A profile has one set of cookies, so one session drives it until it runs close. The rest wait in line.
    let queued = ""
    const holder = [...sessions.values()][0]
    if (!fresh && holder && holder.name !== name) {
      if (CLOSE.test(args[0])) return { code: 0, out: `✓ ${name} held nothing. ${holder.name} is driving ${profile}.` }
      const from = Date.now(),
        first = holder.name
      line.push(name)
      log(`${name}: waiting for ${first}`)
      while (Date.now() - from < WAIT && !gone() && !ending && (sessions.size || line[0] !== name)) {
        // A holder with no command for a while, while someone waits, has walked away. Its turn ends.
        const h = [...sessions.values()][0]
        if (h && !h.busy && line[0] === name && Date.now() - Math.max(h.last, h.until || 0) > ABANDON) {
          log(`${h.name}: no command for ${mins(h.last)} min while ${name} waited, so its turn ended`)
          released.set(h.name, name)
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
      if (now && now.name !== name)
        return {
          code: BUSY,
          out: `✗ ${now.name} is driving ${profile}, and ${name} waited ${Math.round((Date.now() - from) / 1000)} s in line. Try again, or ask it to close.`,
        }
      queued = `(Waited ${Math.round((Date.now() - from) / 1000)} s for ${first} to close ${profile}.)\n`
    }
    // Only a request that runs counts as use: a refused one must not keep the browser awake.
    last = Date.now()
    if (CLOSE.test(args[0])) {
      const s = sessions.get(name)
      // The next in line starts on an empty tab, so the tab is emptied before the turn passes.
      if (s && !fresh && line.length) await blank()
      if (s) await end(s)
      if (sessions.size)
        return { code: 0, out: `✓ Closed ${name}. Still on ${profile}: ${[...sessions.keys()].join(", ")}` }
      if (line.length) {
        return { code: 0, out: `✓ Closed ${name}. Next on ${profile}: ${line[0]}` }
      }
      await stop("closed")
      return { code: 0, out: `✓ Closed ${name} and stopped the ${profile} browser`, last: true }
    }
    // The fresh browser holds a set number of sessions. Past that a new one waits for a seat.
    if (fresh && !sessions.has(name) && sessions.size >= config.sessions) {
      log(`${name}: waiting for a seat`)
      const from = Date.now()
      while (Date.now() - from < WAIT && sessions.size >= config.sessions && !gone()) await pause(250)
      if (gone()) return { code: BUSY, out: "" }
      if (sessions.size >= config.sessions)
        return {
          code: BUSY,
          out:
            `✗ ${config.sessions} sessions are on the fresh browser, and none closed in ${config.waitSeconds} s: ` +
            [...sessions.values()].map((o) => `${o.name} (idle ${mins(o.last)} min)`).join(", "),
        }
    }
    let s = sessions.get(name)
    if (!s && released.has(name)) {
      queued += `(Your turn on ${profile} ended after ${config.abandonMinutes} idle minutes, because ${released.get(name)} was waiting. This is a fresh tab.)\n`
      released.delete(name)
    }
    if (!s) {
      const context = fresh ? await browser!.newContext({ viewport: { width: 1440, height: 900 } }) : shared!
      s = {
        name,
        cwd: req.cwd,
        context,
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
      }
      const made: Session = s
      sessions.set(name, s)
    }
    const ses = s
    ses.cwd = req.cwd
    ses.human = !!req.human
    const shown = req.show && !show ? `\n  (${profile} is open without a window. Run close, then --show.)` : ""
    const began = Date.now()
    const job = ses.queue.then(() => run(ses, req))
    ses.queue = job.catch(() => {})
    const r = await job
    note(profile, name, args[0], r.code, began, r.out)
    return { ...r, out: queued + r.out + shown }
  }

  // The session that holds each tab now, for what the tab does between commands: a dialog, an error.
  const owner = new WeakMap<Page, Session>()
  function tabId(s: Session, p: Page): string {
    owner.set(p, s)
    if (!s.ids.has(p)) {
      s.ids.set(p, "t" + s.nextId++)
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
    listen(p, () => owner.get(p))
    p.on("response", (r) => {
      try {
        if (r.frame() === p.mainFrame() && r.request().isNavigationRequest())
          status.set(p, { code: r.status(), url: r.url() })
      } catch {
        /* a frame that went */
      }
    })
  }

  // A tab whose page crashed or stopped answering is no more use, so the next command gets a fresh one at its address.
  async function page(s: Session): Promise<Page> {
    if (s.current && dead.has(s.current)) {
      const url = s.current.url(),
        how = dead.get(s.current)
      s.current.close().catch(() => {})
      s.current = await s.context.newPage()
      tabId(s, s.current)
      if (url !== "about:blank") await go(s, s.current, url).catch(() => {})
      s.said += `(The tab had ${how}. This is a fresh one at ${url}.)\n`
    }
    const pages = s.context.pages()
    pages.forEach((p) => tabId(s, p))
    if (s.current && pages.includes(s.current)) return s.current
    s.current = pages[0] || (await s.context.newPage())
    tabId(s, s.current)
    return s.current
  }

  // A bare address gets https, or http for this machine.
  const address = (u: string) =>
    /^(about|data|file|blob|javascript):|^[a-z][a-z0-9+.-]*:\/\//i.test(u)
      ? u
      : (/^(localhost|127\.|\[::1\])/.test(u) ? "http://" : "https://") + u
  async function go(s: Session, p: Page, url: string) {
    if (!url) throw new Error("open <url>")
    await p.goto(address(url), { waitUntil: "domcontentloaded", timeout: 30000 })
    await p.waitForLoadState("load", { timeout: 10000 }).catch(() => {})
    if (s.human) await settle(s, p)
    return `✓ ${await p.title()}\n  ${p.url()}`
  }

  // The answer never carries a password or one-time code that is in the page's fields.
  async function masked(s: Session, r: Reply): Promise<Reply> {
    const p = s.current
    if (!r.out || r.out === "✓ Done" || !p || p.isClosed()) return r
    const found = await secrets(p).catch((e) => e as Error)
    if (found instanceof Error) return r.code ? r : { code: 1, out: "✗ " + found.message }
    return { ...r, out: mask(r.out, found) }
  }

  // Each command has a deadline, so one that never answers cannot hold the session's later ones.
  const STUCK = Symbol("stuck")
  async function run(s: Session, req: Request): Promise<Reply> {
    const a = req.args
    s.busy = true
    let timer: NodeJS.Timeout | undefined
    const typing = s.human && /^(type|fill)$/.test(a[0]) ? a.slice(2).join(" ").length * 300 : 0
    const limit =
      config.deadlineSeconds * 1000 +
      ((a[0] === "wait" && Number(a[1])) || 0) +
      typing +
      (/^(signin|passkey|fill-form)$/.test(a[0]) || (a[0] === "get" && a.includes("--all")) ? 60000 : 0)
    s.notes = []
    // What a command meets on its way, said after its answer: a ref found again after a redraw, a dialog answered.
    const told = () => s.notes.map((l) => "\n" + l).join("")
    try {
      if (s.halted && (!READS.test(a[0]) || (a[0] === "get" && a.includes("--all"))))
        return {
          code: WARNED,
          out: `⚠ Stopped: ${s.halted}. Only get, snapshot, screenshot and tab list run now. Run close to end the session.`,
        }
      s.until = Date.now() + limit
      const late = new Promise<never>((_, no) => {
        timer = setTimeout(no, limit, STUCK)
      })
      let r: Reply = { code: 0, out: await Promise.race([command(s, req), late]) }
      clearTimeout(timer)
      r.out += told()
      if (!s.halted && s.current && !s.current.isClosed()) {
        // The last navigation's status counts only while the tab is still at that address.
        const nav = status.get(s.current)
        const here = nav && nav.url.split("#")[0] === s.current.url().split("#")[0] ? nav : undefined
        const seen = warning(await look(s.current, here))
        if (seen) {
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
      return await masked(s, { ...r, out: s.said + r.out })
    } catch (e) {
      s.after = null
      if (e !== STUCK) return await masked(s, { code: 1, out: s.said + "✗ " + why(e) + told() })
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
      log(`${s.name} ${a[0]}: no answer${alive ? "" : ", tab stuck"}`)
      return {
        code: 1,
        out:
          `✗ No answer in ${Math.round(limit / 1000)} seconds, so the command was dropped. ` +
          (alive
            ? "The page still answers."
            : "The tab is stuck: the next command opens a fresh one at the same address."),
      }
    } finally {
      clearTimeout(timer)
      // An answer readied by dialog is for the next command alone.
      if (a[0] !== "dialog") s.arm = null
      if (!KEEPS.test(a[0])) s.after = null
      s.said = ""
      s.busy = false
      s.until = 0
      s.last = last = Date.now()
    }
  }

  async function command(s: Session, req: Request): Promise<string> {
    const [cmd, ...rest] = req.args
    const p = await page(s)
    const t = { timeout: 10000 }
    const file = (f: string) => path.resolve(s.cwd || "/", f)
    const text = rest.slice(1).join(" ")
    switch (cmd) {
      case "open":
      case "goto":
        return go(s, p, rest[0])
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
          return receipt(s, p, `clicked at ${x},${y}`, async () => {
            if (!s.human) return p.mouse.click(x, y)
            await glide(s, p, x, y)
            await pause(rnd(60, 220))
            await p.mouse.click(x, y, { delay: rnd(40, 120) })
          })
        }
        const l = await find(s, p, rest[0])
        return receipt(s, p, `clicked ${label(s, rest[0])}`, () => (s.human ? press(s, l, t) : l.click(t)))
      }
      case "hover": {
        const l = await find(s, p, rest[0])
        return receipt(s, p, `hovered over ${label(s, rest[0])}`, () => (s.human ? reach(s, l) : l.hover(t)))
      }
      case "fill":
      case "type": {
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
        const l = await find(s, p, rest[0]),
          on = cmd === "check"
        return receipt(
          s,
          p,
          `${on ? "checked" : "unchecked"} ${label(s, rest[0])}`,
          async () => {
            if (!s.human) return l.setChecked(on, t)
            if ((await l.isChecked(t)) !== on) await press(s, l, t)
          },
          { field: l, sel: rest[0] },
        )
      }
      case "fill-form":
        return fillForm(s, p, rest.join(" "), t, file)
      case "upload": {
        const l = await find(s, p, rest[0])
        const n = rest.length - 1
        return receipt(s, p, `gave ${label(s, rest[0])} ${n} file${n === 1 ? "" : "s"}`, () =>
          l.setInputFiles(rest.slice(1).map(file), t),
        )
      }
      case "press":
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
        if (/^\d+$/.test(rest[0])) await p.waitForTimeout(Number(rest[0]))
        else await (await find(s, p, rest[0])).waitFor({ timeout: 30000 })
        return "✓ Done"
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
        p.on("framenavigated", moved!)
        const r = await Promise.race([p.evaluate(rest.join(" ")), left]).finally(() => p.off("framenavigated", moved!))
        return r === undefined ? "undefined" : JSON.stringify(r)
      }
      case "screenshot": {
        // screenshot [sel] [path] [--full]: a word that ends as a picture does is the path; another is the thing to draw.
        const words = rest.filter((x) => !/^(--full|-f|--annotate|-a)$/.test(x)),
          picture = /\.(png|jpe?g)$/i
        const sel = words.length > 1 || (words[0] && !picture.test(words[0])) ? words[0] : null
        const to = file(
          words.find((x) => picture.test(x) && x !== sel) || path.join(os.tmpdir(), `pagehand-${Date.now()}.png`),
        )
        if (rest.some((x) => /^(--annotate|-a)$/.test(x))) return annotate(s, p, to)
        if (sel) await (await find(s, p, sel)).screenshot({ path: to, ...t })
        else await p.screenshot({ path: to, fullPage: rest.some((x) => /^(--full|-f)$/.test(x)) })
        return `✓ Screenshot saved to ${to}`
      }
      case "download": {
        const l = await find(s, p, rest[0])
        const [got] = await Promise.all([p.waitForEvent("download", { timeout: 30000 }), l.click(t)])
        const to = file(rest[1] || got.suggestedFilename())
        await got.saveAs(to)
        return `✓ Saved to ${to}`
      }
      case "set":
        return set(s, p, rest)
      case "tab":
        return tab(s, p, rest)
      case "signin":
      case "passkey": {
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
        if (cmd === "signin")
          return signin(
            ctx,
            /^https?:/.test(rest[0] || "") ? undefined : rest[0],
            /^https?:/.test(rest[0] || "") ? rest[0] : rest[1],
          )
        return passkey(ctx, rest[0], rest[1] ? await find(s, p, rest[1]) : undefined)
      }
      default:
        throw new Error(
          `Unknown command: ${cmd}.${nearVerb(cmd) ? ` Did you mean ${nearVerb(cmd)}?` : ""} Run pagehand help.`,
        )
    }
  }

  async function set(s: Session, p: Page, [what, ...v]: string[]) {
    if (what === "viewport") {
      const [width, height] = [Number(v[0]), Number(v[1])]
      if (!width || !height) throw new Error("set viewport <width> <height>")
      for (const q of s.context.pages()) await q.setViewportSize({ width, height })
      return "✓ Done"
    }
    if (what === "media") {
      const colorScheme = (v.find((x) => x === "dark" || x === "light") as "dark" | "light") || null
      const reducedMotion = v.includes("reduced-motion") ? ("reduce" as const) : null
      for (const q of s.context.pages()) await q.emulateMedia({ colorScheme, reducedMotion })
      return "✓ Done"
    }
    throw new Error("set viewport <width> <height> | set media [light|dark] [reduced-motion]")
  }

  async function tab(s: Session, p: Page, [op, arg]: string[]) {
    const pages = s.context.pages()
    const line = async (q: Page) =>
      `${q === p ? "→" : " "} [${tabId(s, q)}] ${await q.title().catch(() => "")} - ${q.url()}`
    const byId = (id: string) => {
      const q = pages.find((x) => tabId(s, x) === id)
      if (!q) throw new Error(`No tab ${id}`)
      return q
    }
    if (!op || op === "list") return (await Promise.all(pages.map(line))).join("\n")
    if (op === "new") {
      s.current = await s.context.newPage()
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
