// What each tab does between commands, heard through Playwright's own events: its requests (the last 300), its errors,
// and its dialogs, which are answered at once so they never hold the page.
import fs from "node:fs"
import type { Page, Request } from "playwright"
import { addon } from "./addon.ts"
import { pause } from "./human.ts"
import type { Session } from "./session.ts"

/** Document and data requests in flight, with when each began, for the settle after an action. */
export const flights = new WeakMap<Page, Map<Request, number>>()

interface Sent {
  id: string
  method: string
  url: string
  type: string
  at: number
  status: number | string
  ms: number
  req: Request
}
const nets = new WeakMap<Page, Sent[]>()
const byRequest = new WeakMap<Request, Sent>()
let netNo = 0

/** An address with its query cut to its keys, so no token or search in it is kept. */
export function bare(u: string): string {
  try {
    const x = new URL(u)
    if (!/^https?:$/.test(x.protocol)) return u.slice(0, 60)
    const k = [...new Set(x.searchParams.keys())]
    return x.origin + x.pathname + (k.length ? "?" + k.join("&") : "")
  } catch {
    return String(u).slice(0, 60)
  }
}

const clock = () => new Date().toTimeString().slice(0, 8)

/** Starts listening to a tab. owner gives the session that holds it now. */
export function listen(p: Page, owner: () => Session | undefined): void {
  p.on("request", (r) => {
    const type = r.resourceType(),
      at = Date.now()
    if (/^(document|xhr|fetch)$/.test(type)) {
      if (!flights.has(p)) flights.set(p, new Map())
      flights.get(p)!.set(r, at)
    }
    if (!nets.has(p)) nets.set(p, [])
    const ring = nets.get(p)!
    const e: Sent = { id: "r" + ++netNo, method: r.method(), url: bare(r.url()), type, at, status: "…", ms: 0, req: r }
    ring.push(e)
    if (ring.length > 300) ring.shift()
    byRequest.set(r, e)
  })
  const land = (r: Request, failed = false) => {
    flights.get(p)?.delete(r)
    const e = byRequest.get(r)
    if (!e) return
    e.ms = Date.now() - e.at
    if (failed) e.status = "failed"
  }
  p.on("requestfinished", (r) => land(r))
  p.on("requestfailed", (r) => land(r, true))
  p.on("response", (r) => {
    const q = r.request(),
      e = byRequest.get(q)
    if (e) e.status = r.status()
    // A body the page never reads never finishes loading, so a fetch fired and forgotten would hold every settle to
    // its cap. Half a second after its answer came, a request no longer counts as in flight.
    setTimeout(() => flights.get(p)?.delete(q), 500).unref?.()
  })
  const error = (text: string) => {
    const s = owner()
    if (!s) return
    s.errors.push(`${clock()} ${s.tab(p)} ${text.replace(/\s+/g, " ").slice(0, 400)}`)
    if (s.errors.length > 100) s.errors.shift()
  }
  // With debugErrors, errors are heard over CDP, and only for a session that asked (see debugOn in server.ts).
  if (!addon.debugErrors) {
    p.on("pageerror", (e) => error("uncaught " + String(e.message || e).split("\n")[0]))
    p.on("console", (m) => {
      if (m.type() === "error" || m.type() === "assert") error("console.error " + m.text())
    })
  }
  // A dialog is answered as dialog accept or dismiss said for the next command, else a page asking to be left is left,
  // and anything else is dismissed. The command that met it says so.
  p.on("dialog", async (d) => {
    const s = owner(),
      type = d.type(),
      text = d.message().replace(/\s+/g, " ").slice(0, 300),
      arm = s?.arm
    let how: string
    try {
      if (arm) {
        s!.arm = null
        if (arm.accept) {
          await d.accept(arm.text ?? d.defaultValue())
          how = "accepted" + (type === "prompt" && arm.text != null ? ` with "${arm.text}"` : "")
        } else {
          await d.dismiss()
          how = "dismissed"
        }
      } else if (type === "beforeunload") {
        await d.accept()
        how = "accepted, so the page could be left"
      } else {
        await d.dismiss()
        how = type === "alert" ? "closed" : "dismissed (dialog accept, then the same action, accepts it)"
      }
    } catch {
      how = "gone before it was answered"
    }
    if (!s) return
    const e = { type, text, how, at: Date.now() }
    s.dialogs.push(e)
    if (s.dialogs.length > 20) s.dialogs.shift()
    s.notes.push(`→ ${type} "${text}" was ${how}`)
  })
}

/** network [words] | network <rN> [--body <file>] | network clear */
export async function network(p: Page, rest: string[], file: (f: string) => string): Promise<string> {
  const ring = nets.get(p) || []
  const line = (e: Sent) => `${e.id} ${e.method} ${e.status} ${e.type} ${e.ms ? e.ms + "ms" : "-"} ${e.url}`
  if (rest[0] === "clear") {
    ring.length = 0
    return "✓ Cleared this tab's requests"
  }
  if (/^r\d+$/.test(rest[0] || "")) {
    const e = ring.find((x) => x.id === rest[0]),
      i = rest.indexOf("--body")
    if (!e) throw new Error(`No request ${rest[0]} in this tab's last 300.`)
    if (i < 0 || !rest[i + 1]) return line(e) + `\n  (network ${e.id} --body <file> saves its body to a file)`
    // A body the page never read is never all there, and waiting on it would hang: five seconds, then say so.
    const late = (what: string) =>
      pause(5000).then(() => {
        throw new Error(
          `${e.id} ${what} in 5 s${e.ms ? "" : ": the page never read its body, so the browser has none"}.`,
        )
      })
    const res = await Promise.race([e.req.response().catch(() => null), late("had no answer")])
    if (!res) throw new Error(`${e.id} has no response.`)
    const body = await Promise.race([res.body(), late("sent no body")]),
      to = file(rest[i + 1])
    fs.writeFileSync(to, body, { mode: 0o600 })
    fs.chmodSync(to, 0o600)
    return `✓ Saved the body of ${e.id} (${body.length} bytes, ${res.headers()["content-type"] || "no type"}) to ${to}. It is not printed: read the file.`
  }
  const want = rest.join(" ").toLowerCase(),
    hits = ring.filter((e) => !want || line(e).toLowerCase().includes(want))
  if (!hits.length)
    return ring.length
      ? `(none of this tab's ${ring.length} requests match "${want}")`
      : "(no requests on this tab yet)"
  return (
    hits.slice(-40).map(line).join("\n") +
    (hits.length > 40 ? `\n(the last 40 of ${hits.length}; network <words> narrows it)` : "")
  )
}
