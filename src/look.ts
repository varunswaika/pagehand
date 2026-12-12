// Looking at the page and acting on it. One read of the aria tree serves snapshot, refs, receipts and labelled
// screenshots. An action answers with what came of it: the field read back, then a new tab, a download, a new page, or
// the lines of the page that changed.
import type { Frame, Locator, Page } from "playwright"
import { pause } from "./human.ts"
import { mask, SECRET_FIELDS } from "./mask.ts"
import type { RefInfo, Session, Shown } from "./session.ts"
import { ACTS, diffLines, isRef, lineOf, parse, prefixOf, refsIn, said, show, where, type Item } from "./snapshot.ts"
import { flights } from "./watch.ts"

/**
 * Which document a tab shows: a load makes a new one, a pushState keeps it. The time the document began is its own, and
 * reading it leaves nothing in the page. "" means the page did not say.
 */
export function docOf(p: Page): Promise<string> {
  return Promise.race([p.evaluate(() => String(performance.timeOrigin)).catch(() => ""), pause(3000).then(() => "")])
}

// What each frame said at its last read: how many password or code fields it had, and their values.
const lastRead = new WeakMap<Frame, { fields: number; values: string[] }>()

/**
 * The values of the page's password and code fields, in every frame. A frame that does not answer in 3 seconds (a busy
 * chart, a frame mid-load) is taken at its last read. Only when that read held such a field is the answer held back, as
 * its value may have changed: a page with no password field never waits on this.
 */
export async function secrets(p: Page): Promise<string[]> {
  const late = Symbol("late")
  const each = p.frames().map(async (f) => {
    const r = await Promise.race([
      f.evaluate(SECRET_FIELDS).catch(() => ({ fields: 0, values: [] as string[] })),
      pause(3000).then(() => late),
    ])
    if (r !== late) {
      lastRead.set(f, r as { fields: number; values: string[] })
      return (r as { values: string[] }).values
    }
    const last = lastRead.get(f)
    if (last?.fields)
      throw new Error(
        "A frame with a password field did not answer in 3 seconds, so the answer is held back. Try again.",
      )
    return last?.values || []
  })
  return (await Promise.all(each)).flat()
}

export interface Look {
  /** The part asked for, or the whole page. */
  items: Item[]
  all: Item[]
  lines: string[]
}

/**
 * A look at the page. Each password value is masked as it is read, so a diff line can't carry one after its field is
 * gone. It makes the page's refs current: an element keeps its ref while it lives, so earlier refs still work. A part is
 * read first and the whole page last, as each look replaces the refs the page answers to.
 */
export async function snap(
  s: Session,
  p: Page,
  // live: asked once the page has been read; false means the caller gave up waiting, and nothing is kept.
  o: { boxes?: boolean; scope?: Locator | null; live?: () => boolean } = {},
): Promise<Look> {
  const hidden = await secrets(p),
    doc = await docOf(p)
  if (s.refPage !== p || (doc && s.refDoc !== doc))
    Object.assign(s, { refPage: p, refDoc: doc, refInfo: new Map(), known: new Set(), seen: null, after: null })
  if (!s.refDoc) s.refDoc = doc
  const part = o.scope ? await o.scope.ariaSnapshot({ mode: "ai", timeout: 15000 }) : ""
  const raw = await p.ariaSnapshot({ mode: "ai", timeout: 15000, ...(o.boxes ? { boxes: true } : {}) })
  if (o.live && !o.live()) throw new Error("The page was read too late to use.")
  s.prefix = prefixOf(raw)
  const read = (text: string) => parse(mask(s.prefix ? text.split(`[ref=${s.prefix}e`).join("[ref=e") : text, hidden))
  const all = read(raw),
    first = new Map<string, RefInfo>()
  for (const { ref, role, name } of all) {
    if (!ref) continue
    const key = role + "\n" + name,
      prev = first.get(key),
      info = { role, name, uniq: !prev }
    if (prev) prev.uniq = false
    else first.set(key, info)
    s.refInfo.set(ref, info)
  }
  return { items: o.scope ? read(part) : all, all, lines: all.map(lineOf) }
}

/** A ref as its role and name, for answers: button "Save" (e5). Anything else as given. */
export function label(s: Session, sel: string): string {
  const ref = sel.replace(/^@/, ""),
    i = isRef(sel) && s.refInfo.get(ref)
  if (!i) return sel
  return `${i.role}${i.name ? ` "${i.name.length > 60 ? i.name.slice(0, 60) + "…" : i.name}"` : ""} (${ref})`
}

/** snapshot [-i] [--diff] [-s <sel>] [--max <chars>]. Refs to act on that are new since the last look are marked *. */
export async function snapshot(s: Session, p: Page, rest: string[]): Promise<string> {
  const at = (f: string) => {
    const i = rest.indexOf(f)
    return i >= 0 ? rest[i + 1] : undefined
  }
  const interactive = rest.includes("-i") || rest.includes("--interactive"),
    sel = at("-s") || at("--selector"),
    max = Number(at("--max")) || 0
  const r = await snap(s, p, { scope: sel ? await find(s, p, sel) : null })
  const lines = (items: Item[]) => {
    const near = interactive ? where(r.all) : null
    return (interactive ? items.filter((i) => i.act) : items).map((i) => {
      const context = near?.get(i)
      const line = show(i, interactive) + (context ? ` (in ${JSON.stringify(context)})` : "")
      return s.seen && s.known.size && i.act && !s.known.has(i.ref)
        ? line.replace(`[ref=${i.ref}]`, `[ref=${i.ref}]*`)
        : line
    })
  }
  let out: string,
    shown = r.items
  if (rest.includes("--diff") && s.seen) {
    let { added, gone } = diffLines(s.seen, r.lines)
    const keep = (l: string) => said(l) && (!interactive || (/\[ref=\w+\]/.test(l) && ACTS.test(l)))
    added = added.filter(keep)
    gone = gone.filter(keep)
    if (!added.length && !gone.length) out = "(No change since the last snapshot.)"
    else if (added.length + gone.length > Math.max(r.lines.length, s.seen.length) / 2)
      out = "(Most of the page changed, so here is all of it.)\n" + lines(r.all).join("\n")
    else {
      out = [...gone.map((l) => "- " + l), ...added.map((l) => "+ " + l)].join("\n")
      const now = new Set(refsIn(added))
      shown = r.all.filter((i) => now.has(i.ref))
    }
  } else
    out =
      (rest.includes("--diff") ? "(No earlier snapshot of this page, so here is all of it.)\n" : "") +
      (lines(r.items).join("\n") || "(no interactive elements)")
  for (const i of shown) if (i.act) s.known.add(i.ref)
  s.after = r.lines
  if (!sel) s.seen = r.lines
  if (max && out.length > max)
    out =
      out.slice(0, max) +
      `\n… (cut at ${max} of ${out.length} characters. Narrow it: snapshot -i, or snapshot -s <sel>.)`
  return out
}

const NAMED = (p: Page, n: string): Locator[] => [
  p.getByLabel(n, { exact: true }),
  p.getByPlaceholder(n, { exact: true }),
  ...(
    ["button", "link", "combobox", "textbox", "checkbox", "radio", "switch", "tab", "menuitem", "option"] as const
  ).map((r) => p.getByRole(r, { name: n, exact: true })),
]

/**
 * The element a selector names. A ref the page has redrawn (a new element in its place) is found again by role and name
 * when it was named and one of a kind; anything else fails at once with what the page holds now, not after a wait.
 */
export async function find(s: Session, p: Page, sel: string): Promise<Locator> {
  if (!sel) throw new Error("Which element? Give @eN from snapshot, a CSS selector, text=… or role=….")
  if (!isRef(sel)) {
    const l = p.locator(sel).first()
    if (await l.count().catch(() => 0)) return l
    // Plain words that match no CSS ("Time zone") name a field or button by its label, placeholder or name.
    for (const by of NAMED(p, sel))
      if ((await by.count().catch(() => 0)) === 1) {
        s.notes.push(`(found "${sel}" by its label or name.)`)
        return by
      }
    return l
  }
  const ref = sel.replace(/^@/, ""),
    info = s.refInfo.get(ref)
  if (!info) throw new Error(`Unknown ref: ${ref}. No snapshot of this page named it. Take a snapshot first.`)
  if (s.refPage !== p) throw new Error(`${ref} is from another tab. Take a snapshot here.`)
  const doc = await docOf(p)
  if (doc && s.refDoc && doc !== s.refDoc)
    throw new Error(`${ref} is from an earlier page: this one has loaded since. Take a snapshot.`)
  const l = p.locator("aria-ref=" + (/^e/.test(ref) ? s.prefix : "") + ref)
  if (await l.count().catch(() => 0)) return l
  if (info.name && info.uniq && /^e/.test(ref)) {
    const again = p.getByRole(info.role as any, { name: info.name, exact: true })
    if ((await again.count().catch(() => 0)) === 1) {
      s.notes.push(`(${ref} was redrawn; found it again by role and name.)`)
      return again
    }
  }
  const now = (await snap(s, p).catch(() => null))?.all.filter((i) => i.ref && i.role === info.role).slice(0, 5) || []
  throw new Error(
    `${ref} is gone: the page redrew or hid it. Take a snapshot.` +
      (now.length
        ? ` Its kind (${info.role}) now: ${now.map((i) => i.ref + (i.name ? ` "${i.name.slice(0, 40)}"` : "")).join(", ")}.`
        : ""),
  )
}

/** A locator that finds the same field again after a redraw: by role and name for a named ref, else as given. */
export function again(s: Session, p: Page, sel: string, l: Locator): Locator {
  const i = isRef(sel) && s.refInfo.get(sel.replace(/^@/, ""))
  return i && i.name && i.uniq && /^@?e/.test(sel) ? p.getByRole(i.role as any, { name: i.name, exact: true }) : l
}

/** What a field shows now. A password or one-time-code field, now or once, gives its length only. */
export function shows(l: Locator): Promise<Shown> {
  return l.evaluate(
    (e: any) => {
      const key = Symbol.for("pagehand.secret") as any
      if (!(window as any)[key]) Object.defineProperty(window, key, { value: new WeakSet() })
      const once = (window as any)[key] as WeakSet<Element>
      if (
        e.type === "password" ||
        /(^|\s)(current-password|new-password|one-time-code)(\s|$)/i.test(e.getAttribute("autocomplete") || "")
      )
        once.add(e)
      const secret = once.has(e)
      const words = (x: any) => (x.innerText || x.textContent || "").trim().replace(/\s+/g, " ")
      let v =
        e.tagName === "SELECT"
          ? [...e.selectedOptions].map((o: any) => o.label.trim()).join(", ")
          : /^(INPUT|TEXTAREA)$/.test(e.tagName)
            ? String(e.value)
            : words(e)
      // A custom dropdown's box is often empty, with the choice shown beside it: read the nearest words around it.
      if (!v && !secret && e.getAttribute("role") === "combobox")
        for (let a = e.parentElement, i = 0; a && i < 4 && !v; a = a.parentElement, i++) {
          const t = words(a)
          if (t.length < 200) v = t
          else break
        }
      const box = e.tagName === "INPUT" && /^(checkbox|radio)$/.test(e.type)
      return {
        secret,
        value: secret ? "" : v,
        length: v.length,
        checked: box ? e.checked : e.hasAttribute("aria-checked") ? e.getAttribute("aria-checked") === "true" : null,
        box: box || /^(checkbox|radio|switch|menuitemcheckbox)$/.test(e.getAttribute("role") || ""),
      }
    },
    null,
    { timeout: 3000 },
  )
}

export const reads = (v: Shown) =>
  v.secret
    ? `set, ${v.length} characters`
    : v.box && v.checked !== null
      ? v.checked
        ? "checked"
        : "not checked"
      : JSON.stringify(v.value.length > 200 ? v.value.slice(0, 200) + "…" : v.value)

/**
 * The last ten fields written on this page are checked again after each later action: a page that redraws its form can
 * put back the old value after the fill said it was done.
 */
export async function remember(s: Session, p: Page, doc: string, name: string, loc: Locator, v: Shown) {
  // The same field set again, by this name or another (a selector, then a label in fill-form), keeps only the new value.
  const el = await loc.elementHandle({ timeout: 1000 }).catch(() => null)
  const keep = []
  // Only a field still on the page is asked whether it is this one: one the page took away would be waited for.
  const same = async (f: (typeof s.fills)[number]) =>
    !!el &&
    f.p === p &&
    (await f.loc.count().catch(() => 0)) === 1 &&
    (await f.loc.evaluate((a, b) => a === b, el, { timeout: 1000 }).catch(() => false))
  for (const f of s.fills) if (f.name !== name && !(await same(f))) keep.push(f)
  await el?.dispose().catch(() => {})
  s.fills = keep.concat({ p, doc, name, loc, v }).slice(-10)
}
async function recheck(s: Session, p: Page): Promise<string[]> {
  const doc = await docOf(p),
    out: string[] = []
  s.fills = s.fills.filter((f) => f.p === p && f.doc === doc)
  for (const f of [...s.fills]) {
    if ((await f.loc.count().catch(() => 0)) !== 1) continue
    const v = await shows(f.loc).catch(() => null)
    if (!v || (v.secret ? v.length === f.v.length : v.box ? v.checked === f.v.checked : v.value === f.v.value)) continue
    s.fills.splice(s.fills.indexOf(f), 1)
    out.push(
      f.v.secret && !v.secret
        ? `⚠ ${f.name} changed since it was set (a password: its value is not shown).`
        : !v.secret && !v.box && v.value === ""
          ? `(${f.name} is empty now: the page took what was typed, or dropped it.)`
          : `⚠ ${f.name} now reads ${reads(v)}, not the ${reads(f.v)} you gave it.`,
    )
  }
  return out
}

/** Resolves once the page's elements have not changed for ms, or at cap. */
function still(p: Page, cap: number) {
  return p.evaluate(
    ([ms, cap]) =>
      new Promise((ok) => {
        let t: any = 0
        const done = () => {
          o.disconnect()
          clearTimeout(t)
          clearTimeout(c)
          ok(true)
        }
        const o = new MutationObserver(() => {
          clearTimeout(t)
          t = setTimeout(done, ms)
        })
        o.observe(document, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: [
            "aria-expanded",
            "aria-hidden",
            "hidden",
            "disabled",
            "aria-selected",
            "aria-checked",
            "aria-pressed",
            "open",
          ],
        })
        t = setTimeout(done, ms)
        const c = setTimeout(done, cap)
      }),
    [150, cap],
  )
}

/**
 * The settle after an action or a load: 100 ms for a navigation to start, the page's own document and data requests
 * begun since, then 150 ms with no change to its elements. A request the page starts in that time (a search box that
 * waits a moment before it asks) is waited for the same way. Three seconds at most.
 */
export async function quiet(p: Page, since: number) {
  const end = Date.now() + 3000,
    left = () => Math.max(1, end - Date.now()),
    asking = () => [...(flights.get(p)?.values() || [])].some((t) => t >= since)
  await pause(100)
  for (let i = 0; i < 4 && Date.now() < end; i++) {
    while (Date.now() < end && asking()) await pause(50)
    await p.waitForLoadState("domcontentloaded", { timeout: left() }).catch(() => {})
    if ((await still(p, left()).catch(() => false)) && !asking()) break
  }
}

/**
 * Waits until the page is at rest, ms at most: none of its requests in flight and none of its elements changing, calm
 * looks running, at one address. A step of a sign-in waits for this in place of a set time.
 */
export async function atRest(p: Page, ms: number, calm = 2) {
  const end = Date.now() + ms,
    left = () => Math.max(1, end - Date.now())
  for (let url = "", n = 0; Date.now() < end && n < calm;) {
    const from = Date.now()
    await Promise.race([quiet(p, from - 2000).catch(() => {}), pause(left())])
    n = Date.now() - from < 450 && p.url() === url ? n + 1 : 1
    url = p.url()
    if (n < calm) await pause(Math.min(250, left()))
  }
}

/**
 * Before a picture: waits until the page is still, so a chart is not caught mid-draw. Still is 500 ms with none of the
 * page's own document or data requests from the last 10 s in flight, no change to its elements, no layout shift and no
 * finite animation running. Time already quiet before the call counts, as the page's resource and layout-shift
 * timings show it, so a page long at rest waits 250 ms. It waits up to cap, and then says what kept moving ("" when it
 * went still).
 */
export async function steady(p: Page, cap = 5000): Promise<string> {
  const end = Date.now() + cap
  const pending = () => [...(flights.get(p)?.values() || [])].some((t) => t > Date.now() - 10000)
  while (Date.now() < end - 500 && pending()) await pause(50)
  if (pending()) return "its requests were still loading"
  const left = Math.max(600, end - Date.now())
  return Promise.race([
    p
      .evaluate((cap) => {
        return new Promise<string>((done) => {
          const t0 = performance.now(),
            moved = new Set<string>(),
            loads = performance.getEntriesByType("resource") as PerformanceResourceTiming[]
          let last = Math.max(t0 - 250, ...loads.map((e) => e.responseEnd))
          const bump = (why: string, at = performance.now()) => {
            if (at > last) last = at
            if (at > t0 - 500) moved.add(why)
          }
          const o = new MutationObserver(() => bump("it kept changing"))
          o.observe(document, { subtree: true, childList: true, characterData: true, attributes: true })
          let shift: PerformanceObserver | undefined
          try {
            shift = new PerformanceObserver((l) => {
              for (const e of l.getEntries()) bump("its layout kept shifting", e.startTime)
            })
            shift.observe({ type: "layout-shift", buffered: true })
          } catch {
            /* no layout-shift entries in this browser */
          }
          const tick = () => {
            const now = performance.now()
            if (
              document
                .getAnimations()
                .some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity)
            )
              bump("an animation was running")
            if (now - last >= 500 || now - t0 >= cap) {
              o.disconnect()
              shift?.disconnect()
              return done(now - last >= 500 ? "" : [...moved].join(", "))
            }
            setTimeout(tick, 50)
          }
          setTimeout(tick, 50)
        })
      }, left)
      .catch(() => ""),
    pause(left + 1000).then(() => "it did not answer"),
  ])
}

let fontless = 0
/**
 * Takes a picture. Playwright's screenshot first waits for the page's web fonts, and a font that never finishes loading
 * holds it until it times out. So when the fonts are not ready in 5 s, the picture is taken without waiting for them,
 * and says so.
 */
export async function shoot(p: Page, take: () => Promise<unknown>): Promise<string> {
  const ready = await Promise.race([
    p.evaluate(() => document.fonts.ready.then(() => true)).catch(() => true),
    pause(5000).then(() => false),
  ])
  if (ready) {
    await take()
    return ""
  }
  // Playwright reads this as it takes each screenshot, so it is set only while this one is taken.
  const KEY = "PW_TEST_SCREENSHOT_NO_FONTS_READY"
  if (!fontless++) process.env[KEY] = "1"
  try {
    await take()
  } finally {
    if (!--fontless) delete process.env[KEY]
  }
  return " (the page's fonts had not loaded in 5 s, so it was taken without them)"
}

/** Why an action's wait ran out, from Playwright's call log: the last thing it said of the element, or that it found
 * none. */
export function stuckOn(log: string[]): string {
  if (!log.some((l) => /locator resolved to/.test(l))) return "nothing on the page matches it"
  if (landed(log)) return "the click on it went in, but the page stayed busy"
  for (const l of [...log].reverse()) {
    const not = l.match(/element is not (visible|enabled|stable|editable)/)
    if (not)
      return {
        visible: "it is not visible",
        enabled: "it is disabled",
        stable: "it kept moving",
        editable: "it takes no typing",
      }[not[1]]!
    const over = l.match(/(<.*?>).*? intercepts pointer events/)
    if (over) return `${over[1].slice(0, 80)} lies over it and takes the click`
    if (/outside of the viewport/.test(l)) return "it is outside the view"
    if (/not attached|detached/.test(l)) return "it left the page"
  }
  return ""
}

/** The last steps of an action's call log, for the profile's log: what it was doing when time ran out. */
export function steps(e: unknown): string {
  return String((e as Error)?.message || e)
    .replace(new RegExp(String.fromCharCode(27) + "\\[\\d+m", "g"), "")
    .split("\n")
    .filter((l) =>
      /(attempting|performing|retrying) \w+ action|\w+ action done|element is|intercepts|scheduled navigations/.test(l),
    )
    .slice(-3)
    .map((l) => l.trim().replace(/^- /, "").slice(0, 120))
    .join("; ")
}

/** The call log shows the click performed (or done), and nothing tried after it. */
function landed(log: string[]): boolean {
  const steps = log.filter((l) => /(performing|retrying) \w+ action|\w+ action done|scheduled navigations/.test(l))
  return /performing|done|scheduled/.test(steps.at(-1) || "")
}

/** A click whose events went in, though the page then held Playwright past its time (a busy page, an upload, a slow
 * navigation): it happened, so it is not a failure. */
export function wentIn(e: unknown): boolean {
  const text = String((e as Error)?.message || e)
  return /Timeout \d+ms exceeded/.test(text) && landed(text.split("\n"))
}

/**
 * An action and what came of it: the action, a settle, the field read back, then new tabs, downloads, a navigation, or
 * the page's lines that changed (inline when eight or fewer). Once the action has run, nothing here fails it.
 */
export async function receipt(
  s: Session,
  p: Page,
  what: string | (() => string),
  act: () => Promise<unknown>,
  // clicks: the action is a click alone, so one whose events went in happened even if the page then held it.
  o: { field?: Locator; sel?: string; clicks?: boolean } = {},
): Promise<string> {
  const say = () => "✓ " + (typeof what === "function" ? what() : what) + busy
  const doc0 = await docOf(p)
  const base =
    (s.refPage === p && doc0 && s.refDoc === doc0 && s.after) ||
    (await Promise.race([snap(s, p).then((r) => r.lines), pause(5000).then(() => null)]).catch(() => null))
  const url0 = p.url(),
    pages0 = new Set(s.pages()),
    since = Date.now(),
    loads: string[] = []
  const onDownload = (d: { suggestedFilename: () => string }) => loads.push(d.suggestedFilename())
  p.on("download", onDownload)
  let busy = ""
  try {
    await act()
  } catch (e) {
    if (!o.clicks || !wentIn(e)) {
      p.off("download", onDownload)
      throw e
    }
    const secs = Math.round((Date.now() - since) / 1000)
    busy = ` (it went in; the page was still busy ${secs} s later, as with an upload or a slow page: snapshot or screenshot shows how far it got)`
  }
  const after = async () => {
    await quiet(p, since)
    if (p.isClosed()) return say() + " → the tab closed"
    let head = say()
    const lines: string[] = [],
      doc = await docOf(p)
    for (const q of s.pages())
      if (!pages0.has(q)) lines.push(`→ new tab ${s.tab(q)}: ${q.url()} (tab ${s.tab(q)} goes to it)`)
    for (const d of loads) lines.push(`→ download ${d} (download <sel> saves one)`)
    if (doc && doc0 && doc !== doc0)
      return [head + ` → now at "${await p.title().catch(() => "")}"`, "  " + p.url(), ...lines].join("\n")
    // The field is read back first, as that is quick. The page's lines are then read for what else changed, 4 s at
    // most: a page too slow to read still gets its receipt.
    const { field, sel = "" } = o
    if (field) {
      const loc = again(s, p, sel, field)
      const v = (await loc.count().catch(() => 0)) === 1 ? await shows(loc).catch(() => null) : null
      if (over) return head
      if (v) {
        head += `: reads ${reads(v)}`
        await remember(s, p, doc, label(s, sel), loc, v)
      } else head += ": the field is gone from the page now"
    }
    let reading = true
    const now = await Promise.race([
      snap(s, p, { live: () => reading && !over }).catch(() => null),
      pause(4000).then(() => null),
    ])
    reading = false
    if (over) return head
    if (!now && base) head += " (the page was slow to read, so what else changed is not listed: snapshot shows it)"
    if (now && base) {
      let { added, gone } = diffLines(base, now.lines)
      // The field's own line is what it reads, said above, under its ref or, redrawn, its role and name.
      const ref = sel.replace(/^@/, ""),
        info = field && isRef(sel) && s.refInfo.get(ref)
      const mine = (l: string) =>
        !!info &&
        (l.includes(`[ref=${ref}]`) ||
          (!!info.name && info.uniq && l.startsWith(`${info.role} ${JSON.stringify(info.name)} [`)))
      added = added.filter((l) => said(l) && !mine(l))
      gone = gone.filter((l) => said(l) && !mine(l))
      const n = added.length + gone.length
      if (!n) head += field ? "" : " → no change"
      else if (n <= 8) {
        head += field ? " → also changed:" : " → page changed:"
        lines.unshift(...gone.map((l) => "  - " + l), ...added.map((l) => "  + " + l))
        if (s.seen === base) s.seen = now.lines
        for (const r of refsIn(added)) s.known.add(r)
      } else head += ` → page changed: ${added.length} lines new, ${gone.length} gone (snapshot --diff lists them)`
      s.after = now.lines
    }
    if (p.url() !== url0) lines.push(`→ address now ${p.url()}`)
    lines.push(...(await recheck(s, p)))
    return [head, ...lines].join("\n")
  }
  // Once the time is up, what the late work finds is not kept.
  let over = false
  try {
    return await Promise.race([
      after(),
      pause(busy ? 3000 : 8000).then(() => {
        over = true
        return say() + (busy ? "" : " (the page was still busy after 8 s, so no receipt: snapshot shows it)")
      }),
    ])
  } catch {
    return say()
  } finally {
    p.off("download", onDownload)
  }
}
