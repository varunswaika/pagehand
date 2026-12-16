// The run log: one line a command in RUNS/<date>.log, for pagehand stats. The time, profile, session, verb, exit code,
// milliseconds and a class of what happened, then measures by name: out=<bytes of the answer>, start=<ms the command
// waited for the browser to start>, mem=<MB the browser held>. Never an argument or the page's words. Kept 90 days.
import fs from "node:fs"
import path from "node:path"
import { addon } from "./addon.ts"
import { RUNS } from "./config.ts"

export const VERBS = [
  "open",
  "goto",
  "back",
  "reload",
  "snapshot",
  "click",
  "hover",
  "fill",
  "type",
  "select",
  "upload",
  "press",
  "scroll",
  "wait",
  "get",
  "eval",
  "screenshot",
  "download",
  "set",
  "signin",
  "passkey",
  "tab",
  "dialog",
  "fill-form",
  "network",
  "errors",
  "check",
  "uncheck",
  "focus",
  "url",
  "title",
  "close",
  "status",
]

const CLASSES: [RegExp, string][] = [
  [/\(it went in; /, "went-in"],
  [/^✓ captcha solved/m, "captcha-solved"],
  [/^✗ captcha image/m, "captcha-image"],
  [/^✗ captcha needs/m, "captcha-person"],
  [/^✗ captcha blocked/m, "captcha-blocked"],
  [/^✗ needs (?!a look)/m, "needs-person"],
  [/^✗ (not found|\d+ (vault )?items match)/m, "not-found"],
  [/^✗ did not sign in|^✗ needs a look/m, "signin-failed"],
  [/^✓ signed in|already signed in/m, "signed-in"],
  [/ is gone: the page redrew/, "stale-ref"],
  [/Unknown ref|is from an earlier page|is from another tab/, "unknown-ref"],
  [/No answer in \d+ seconds/, "deadline"],
  [/Timeout \d+ms exceeded/, "timeout"],
  [/No option "|Nothing opened from/, "no-option"],
  [/ is driving /, "driving"],
  [/ sessions are on the \S+ browser/, "full"],
  [/net::ERR_/, "net-error"],
  [/Unknown command/, "unknown-verb"],
  [/intercepts pointer events/, "covered"],
  [/strict mode violation|resolved to \d+ elements| matches \d+ options| names \d+ fields/, "ambiguous"],
  [/^⚠ .* showed "/m, "warned"],
  [/^⚠ .* now reads /m, "not-kept"],
  [/^\s*→ (alert|confirm|prompt|beforeunload) /m, "dialog"],
  [/was redrawn; found it again/, "redrawn"],
]

const day = (d: Date) => d.toLocaleDateString("en-CA")

/** Every verb the log names: the ones suggested, their other names, and an add-on's own. Any other is "unknown". */
const named = (verb: string) =>
  VERBS.includes(verb) ||
  ["navigate", "key", "done", "stop", "restart", "park", "init", "import"].includes(verb) ||
  Object.hasOwn(addon.commands || {}, verb)

/** What a line may carry beside the answer's size: the wait for the browser's start, and its memory. */
export interface Measures {
  start?: number
  mem?: number
}

/** Adds a line for a command that ran. */
export function note(
  profile: string,
  session: string,
  verb: string,
  code: number,
  began: number,
  out: string,
  cls = "",
  more: Measures = {},
) {
  try {
    fs.mkdirSync(RUNS, { recursive: true, mode: 0o700 })
    const now = new Date()
    cls ||= CLASSES.find(([rx]) => rx.test(out))?.[1] || "-"
    const measures =
      ` out=${Buffer.byteLength(out)}` +
      (more.start ? ` start=${more.start}` : "") +
      (more.mem ? ` mem=${more.mem}` : "")
    const line = `${now.toTimeString().slice(0, 8)} ${profile} ${session} ${named(verb) ? verb : "unknown"} ${code} ${Date.now() - began} ${cls}${measures}\n`
    fs.appendFileSync(path.join(RUNS, day(now) + ".log"), line, { mode: 0o600 })
  } catch {
    /* a log that can't be written never fails a command */
  }
}

/** Drops days older than 90. */
export function prune() {
  try {
    const from = day(new Date(Date.now() - 90 * 86400000))
    for (const f of fs.readdirSync(RUNS))
      if (/^\d{4}-\d\d-\d\d\.log$/.test(f) && f.slice(0, 10) < from) fs.rmSync(path.join(RUNS, f))
  } catch {
    /* no log yet */
  }
}

/** pagehand stats [days]: commands, failures, classes, and each verb's count and middle time. */
export function stats(days = 7): string {
  const from = day(new Date(Date.now() - (days - 1) * 86400000))
  const rows: { prof: string; verb: string; code: number; ms: number; cls: string; out?: number; mem?: number }[] = []
  const starts: number[] = []
  const files = fs.existsSync(RUNS)
    ? fs.readdirSync(RUNS).filter((f) => /^\d{4}-\d\d-\d\d\.log$/.test(f) && f.slice(0, 10) >= from)
    : []
  // What the server did by itself (an idle close, a stop, a restart) is counted apart from commands.
  const events = new Map<string, number>()
  for (const f of files)
    for (const l of fs.readFileSync(path.join(RUNS, f), "utf8").split("\n")) {
      const [, prof, , verb, code, ms, cls, ...more] = l.split(" ")
      // Lines from before the measures have none.
      const m = Object.fromEntries(more.map((x) => x.split("=")).filter((x) => x.length === 2 && x[1] !== ""))
      const num = (k: string) => (k in m && Number.isFinite(Number(m[k])) ? Number(m[k]) : undefined)
      if (num("start")) starts.push(num("start")!)
      if (/^(idle-close|stop-|restart|park)/.test(cls || "")) events.set(cls, (events.get(cls) || 0) + 1)
      else if (verb)
        rows.push({ prof, verb, code: Number(code), ms: Number(ms), cls, out: num("out"), mem: num("mem") })
    }
  if (!rows.length) return `No commands logged in the last ${days} days.`
  const bad = rows.filter((r) => r.code)
  const tally = (list: typeof rows, key: (r: (typeof rows)[0]) => string) =>
    [...list.reduce((m, r) => m.set(key(r), (m.get(key(r)) || 0) + 1), new Map<string, number>())].sort(
      (a, b) => b[1] - a[1],
    )
  const middle = (ns: number[]) => [...ns].sort((a, b) => a - b)[Math.floor(ns.length / 2)]
  const mid = (list: typeof rows) => middle(list.map((r) => r.ms))
  const got = (ns: (number | undefined)[]) => ns.filter((n): n is number => n !== undefined)
  const out = [
    `Last ${days} days: ${rows.length} commands, ${bad.length} failed (${((100 * bad.length) / rows.length).toFixed(1)}%).`,
  ]
  const classes = tally(
    rows.filter((r) => r.cls && r.cls !== "-"),
    (r) => r.cls,
  )
  if (classes.length) out.push("Classes: " + classes.map(([c, n]) => `${c} ${n}`).join(", "))
  out.push("Verbs (count, failed, middle time, middle answer):")
  for (const [verb, n] of tally(rows, (r) => r.verb).slice(0, 20)) {
    const these = rows.filter((r) => r.verb === verb),
      size = got(these.map((r) => r.out))
    out.push(
      `  ${verb} ${n}, ${these.filter((r) => r.code).length} failed, ${mid(these)} ms` +
        (size.length ? `, ${middle(size)} bytes` : ""),
    )
  }
  const sizes = got(rows.map((r) => r.out)),
    mem = got(rows.map((r) => r.mem))
  if (sizes.length) out.push(`Answers: ${sizes.reduce((a, b) => a + b, 0)} bytes in ${sizes.length} commands.`)
  const most = (ns: number[]) => ns.reduce((a, b) => (b > a ? b : a), 0)
  if (starts.length)
    out.push(
      `Starts: ${starts.length} commands waited for the browser, middle ${middle(starts)} ms, most ${most(starts)} ms.`,
    )
  if (mem.length) out.push(`Memory: middle ${middle(mem)} MB, most ${most(mem)} MB.`)
  if (events.size)
    out.push(
      "Events: " +
        [...events]
          .sort((a, b) => b[1] - a[1])
          .map(([c, n]) => `${c} ${n}`)
          .join(", "),
    )
  out.push(
    "Profiles: " +
      tally(rows, (r) => r.prof)
        .map(([p, n]) => `${p} ${n}`)
        .join(", "),
  )
  return out.join("\n")
}

/** What people reach for that has another name here. */
const INSTEAD: Record<string, string> = {
  find: "snapshot -i, then click @eN",
  mouse: "click <x>,<y>",
  scrollintoview: "scroll <sel>",
  text: "get text [sel]",
  html: "get markdown [sel]",
  markdown: "get markdown [sel]",
  links: "get links [sel]",
  value: "get value <sel>",
  confirm: "dialog accept, then the click",
  accept: "dialog accept",
  dismiss: "dialog dismiss",
  session: "status",
  sessions: "status",
  forward: "open the address",
  refresh: "reload",
  key: "press <key>",
  submit: "click the button, or press Enter",
}

/** The nearest verbs to a wrong one. */
export function nearVerb(cmd: string): string {
  const c = String(cmd || "")
    .toLowerCase()
    .replace(/[^a-z-]/g, "")
  if (INSTEAD[c]) return INSTEAD[c]
  const lev = (a: string, b: string) => {
    const d = [...Array(b.length + 1).keys()]
    for (let i = 1; i <= a.length; i++) {
      let prev = d[0]
      d[0] = i
      for (let j = 1; j <= b.length; j++) {
        const t = d[j]
        d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
        prev = t
      }
    }
    return d[b.length]
  }
  return VERBS.filter((v) => lev(c, v) <= 2 || (c.length > 3 && (v.startsWith(c) || c.startsWith(v))))
    .slice(0, 3)
    .join(" or ")
}
