// Choosing from a dropdown, native or custom, and filling many fields at once.
import type { ElementHandle, Locator, Page } from "playwright"
import { glide, going, keys, pause, press, pressAt, rnd } from "./human.ts"
import { again, docOf, find, quiet, reads, remember, shows } from "./look.ts"
import type { Session } from "./session.ts"
import { isRef } from "./snapshot.ts"

type T = { timeout: number }

/** The one option that fits: exact, then any case, then starts-with, then contains. A tie is an error; none is -1. */
export function fit(opts: string[], text: string): number {
  const w = text.trim().toLowerCase()
  const tests = [
    (o: string) => o === text.trim(),
    (o: string) => o.toLowerCase() === w,
    (o: string) => o.toLowerCase().startsWith(w),
    (o: string) => o.toLowerCase().includes(w),
  ]
  for (const test of tests) {
    const hit = opts.map((o, i) => [o, i] as const).filter(([o]) => test(o))
    if (hit.length === 1) return hit[0][1]
    if (hit.length > 1)
      throw new Error(
        `"${text}" matches ${hit.length} options: ${hit
          .slice(0, 8)
          .map(([o]) => `"${o}"`)
          .join(", ")}. Give more of it.`,
      )
  }
  return -1
}

const list = (opts: string[]) =>
  opts
    .slice(0, 15)
    .map((o) => o || "(blank)")
    .join(", ") +
  (opts.length > 15 ? ", …" : "") +
  ` (${opts.length})`

const OPTS = "[role=option],[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=treeitem]"

/**
 * check and uncheck: sets a box, native or custom. A box that reads as wanted is left alone. Else it is clicked; one a
 * click cannot reach (a hidden input under a drawn box, as most styled checkboxes are) is set by its label, and, with
 * no label and no --human, by a click event of its own. A click that went in and changed nothing is said, not retried,
 * so a box is never set and unset again.
 */
export async function tick(s: Session, p: Page, l: Locator, on: boolean, t: T, name: string): Promise<void> {
  // Its own checked state, its aria-checked, or that of the one box inside it. null: it has none to read.
  const reads = () =>
    l.evaluate(
      (e: any) => {
        const box = (x: any) => x.tagName === "INPUT" && /^(checkbox|radio)$/.test(x.type)
        if (box(e)) return e.checked as boolean
        // A label reads as the box it names, beside it or inside it.
        if (e.tagName === "LABEL" && e.control && box(e.control)) return e.control.checked as boolean
        const aria = e.getAttribute("aria-checked")
        if (aria !== null) return aria === "true"
        // A box by its role that says nothing reads as not checked.
        if (/^(checkbox|radio|switch|menuitemcheckbox|menuitemradio)$/.test(e.getAttribute("role") || "")) return false
        const inner = e.querySelectorAll("input[type=checkbox], input[type=radio], [aria-checked]")
        if (inner.length !== 1) return null
        return box(inner[0]) ? (inner[0].checked as boolean) : inner[0].getAttribute("aria-checked") === "true"
      },
      null,
      t,
    )
  const want = on ? "checked" : "not checked"
  const was = await reads()
  if (was === null) throw new Error(`${name} is not a checkbox: it has no checked state to read. Use click.`)
  if (was === on) return
  // A page that draws the box itself may take a moment to show the click.
  const took = async () => {
    for (const end = Date.now() + 1500; Date.now() < end; await pause(100))
      if ((await reads().catch(() => null)) === on) return true
    return false
  }
  const click = (x: Locator, ms: number) => (s.human ? press(s, x, { timeout: ms }) : x.click({ timeout: ms }))
  // A click that could not go in (covered, hidden) is told by its time running out.
  const tried = async (x: Locator, ms: number): Promise<"in" | "set" | Error> => {
    try {
      await click(x, ms)
    } catch (e) {
      if (!/Timeout \d+ms exceeded/.test(String((e as Error)?.message))) throw e
      return (await took()) ? "set" : (e as Error)
    }
    return (await took()) ? "set" : "in"
  }
  const unchanged = (how: string) =>
    new Error(`${how} ${name} went in, but it still reads ${on ? "not checked" : "checked"}.`)
  let last: Error | undefined
  // Something else under the pointer at its middle (the box the page draws over it): the click would only wait there.
  const covered = () =>
    l
      .evaluate(
        (e: Element) => {
          const r = e.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          if (!hit || hit.contains(e)) return false
          for (let n: any = e; n; n = n.parentNode || n.host) if (n === hit) return false
          return !e.contains(hit)
        },
        null,
        { timeout: 1000 },
      )
      .catch(() => false)
  if ((await l.isVisible().catch(() => false)) && !(await covered())) {
    const r = await tried(l, Math.min(t.timeout, 5000))
    if (r === "set") return
    if (r === "in") throw unchanged("The click on")
    last = r
  }
  // Its label: the one that names it by id, then the one around it.
  const id = await l.getAttribute("id", { timeout: 1000 }).catch(() => null)
  const labels = [...(id ? [p.locator(`label[for=${JSON.stringify(id)}]`)] : []), l.locator("xpath=ancestor::label[1]")]
  for (const x of labels) {
    if (
      !(await x
        .first()
        .isVisible()
        .catch(() => false))
    )
      continue
    going(s.turn)
    const r = await tried(x.first(), 3000)
    if (r === "set") {
      s.notes.push(`(${name} is under what the page draws for it, so its label was clicked.)`)
      return
    }
    if (r === "in") throw unchanged("The click on the label of")
    last = r
  }
  // A hidden input with no label to click: its own click event, as the page's script would send. Never with --human.
  if (!s.human && (await l.evaluate((e: any) => e.tagName === "INPUT", null, { timeout: 1000 }).catch(() => false))) {
    await l.dispatchEvent("click", {}, { timeout: 3000 })
    if (await took()) {
      s.notes.push(`(${name} is hidden and has no label, so it was set by a click event of its own.)`)
      return
    }
  }
  throw (
    last ||
    new Error(
      `${name} is hidden and has no label to click, so it was not set to ${want}. Click what the page draws for it.`,
    )
  )
}

/**
 * select on a native <select> picks by value or label. On anything else (a custom dropdown) it opens the control, typing
 * into it when it is a box, finds the options that showed up (its aria-controls list first), and clicks the match.
 * Answers the option's text.
 */
export async function choose(s: Session, p: Page, l: Locator, want: string, t: T, name: string): Promise<string> {
  const native = await l.evaluate(
    (e: any) =>
      e.tagName === "SELECT"
        ? [...e.options].map((o: any) => ({ label: (o.label || o.textContent).trim(), value: o.value as string }))
        : null,
    null,
    t,
  )
  if (native) {
    let i = native.findIndex((o) => o.value === want)
    if (i < 0)
      i = fit(
        native.map((o) => o.label),
        want,
      )
    if (i < 0) throw new Error(`No option "${want}". Options: ${list(native.map((o) => o.label))}`)
    await l.selectOption({ index: i }, t)
    return native[i].label
  }
  // What was on show before, so the options that appear after the click can be told apart.
  const was = await l.evaluateHandle((_e, sel) => {
    const seen = (x: Element) => x.checkVisibility() && x.getClientRects().length > 0
    return new WeakSet([...document.querySelectorAll(sel + ",li")].filter(seen))
  }, OPTS)
  const fresh = () =>
    l.evaluateHandle(
      (e, [sel, was]) => {
        const seen = (x: Element) => x.checkVisibility() && x.getClientRects().length > 0
        const leaves = (all: Element[]) => all.filter((x) => seen(x) && !all.some((o) => o !== x && x.contains(o)))
        const ids = [e, e.querySelector("[aria-controls],[aria-owns]")]
          .filter(Boolean)
          .flatMap((x) =>
            `${x!.getAttribute("aria-controls") || ""} ${x!.getAttribute("aria-owns") || ""}`.split(/\s+/),
          )
          .filter(Boolean)
        let found = ids
          .map((id) => document.getElementById(id))
          .filter(Boolean)
          .flatMap((r) => leaves([...r!.querySelectorAll(sel)]))
        if (!found.length) found = leaves([...document.querySelectorAll(sel)].filter((x) => !was.has(x)))
        if (!found.length) found = leaves([...document.querySelectorAll("li")].filter((x) => !was.has(x)))
        return found
      },
      [OPTS, was] as const,
    )
  const box = await l.evaluate((e: any) => /^(INPUT|TEXTAREA)$/.test(e.tagName) || e.isContentEditable, null, t)
  if (box) {
    if (s.human) await keys(s, l, want, true, t)
    else await l.fill(want, t)
  } else if (s.human) await press(s, l, t)
  else await l.click(t)
  let opts = await fresh(),
    texts: string[] = []
  for (let tries = 0; tries < 2 && !texts.length; tries++) {
    if (tries) {
      await l.focus().catch(() => {})
      await p.keyboard.press("ArrowDown")
    }
    for (const end = Date.now() + (box ? 2000 : 1000); Date.now() < end; await pause(100)) {
      opts = await fresh()
      texts = await opts.evaluate((a) =>
        a.map((x: any) => (x.innerText || x.textContent || "").trim().replace(/\s+/g, " ")),
      )
      if (texts.length) break
    }
  }
  const shut = () => p.keyboard.press("Escape").catch(() => {})
  if (!texts.length) {
    await shut()
    throw new Error(`Nothing opened from ${name}, so there was no option to choose. A snapshot shows what it did.`)
  }
  let i: number
  try {
    i = fit(texts, want)
  } catch (e) {
    await shut()
    throw e
  }
  if (i < 0) {
    await shut()
    throw new Error(`No option "${want}". Options: ${list(texts)}`)
  }
  const h = (await opts.evaluateHandle((a, i) => a[i], i)).asElement() as ElementHandle<Element>
  if (s.human) {
    const b = await h.boundingBox()
    if (b) {
      const x = b.x + b.width * rnd(0.3, 0.7),
        y = b.y + b.height * rnd(0.3, 0.7)
      await glide(s, p, x, y)
      await pause(rnd(150, 500))
      await pressAt(s, p, x, y)
      return texts[i]
    }
  }
  await h.click(t)
  return texts[i]
}

const SHAPE =
  'fill-form takes JSON, as its argument or on stdin: {"Bio": "…", "@e7": true} or [{"target": "Bio", "value": "…", "kind": "text|check|select|file"}]'

/** fill-form: many fields in one command, each read back, stopping at the first that fails. It never submits. */
export async function fillForm(s: Session, p: Page, text: string, t: T, file: (f: string) => string): Promise<string> {
  let spec: any
  try {
    spec = JSON.parse(text)
  } catch {
    throw new Error(SHAPE)
  }
  if (!Array.isArray(spec)) spec = Object.entries(spec || {}).map(([target, value]) => ({ target, value }))
  const selector = (n: string) => /^(css|text|role|xpath|id)=|^[#.[]|^[a-z][\w-]*[#.[:]/i.test(n)
  // A field by its ref, else its label, placeholder or name, else as a CSS selector if one matches.
  const target = async (n: string) => {
    if (isRef(n)) return find(s, p, n)
    for (const l of [
      p.getByLabel(n, { exact: true }),
      p.getByPlaceholder(n, { exact: true }),
      p.getByRole("textbox", { name: n, exact: true }),
      p.getByRole("combobox", { name: n, exact: true }),
      p.getByLabel(n),
    ]) {
      const k = await l.count().catch(() => 0)
      if (k === 1) return l
      if (k > 1) throw new Error(`"${n}" names ${k} fields. Use a ref from snapshot -i.`)
    }
    if (
      selector(n) &&
      (await p
        .locator(n)
        .count()
        .catch(() => 0))
    )
      return find(s, p, n)
    throw new Error(`No field "${n}" (by label, placeholder or name). Use a ref from snapshot -i.`)
  }
  const doc = await docOf(p),
    since = Date.now(),
    done: { n: string; l: Locator; kind: string; value: unknown }[] = []
  const turn = s.turn
  for (const f of spec) {
    going(turn)
    const n = String(f.target ?? f.field ?? f.label ?? "")
    try {
      const l = await target(n),
        value = f.value
      const kind: string =
        f.kind ||
        (await l.evaluate(
          (e: any) =>
            e.tagName === "SELECT"
              ? "select"
              : e.type === "file"
                ? "file"
                : (e.tagName === "INPUT" && /^(checkbox|radio)$/.test(e.type)) ||
                    /^(checkbox|radio|switch|menuitemcheckbox)$/.test(e.getAttribute("role") || "")
                  ? "check"
                  : e.getAttribute("role") === "combobox" && !/^(INPUT|TEXTAREA)$/.test(e.tagName)
                    ? "select"
                    : "text",
          null,
          t,
        ))
      if (kind === "check") {
        const on = value === true || /^(true|yes|on|1|checked)$/i.test(String(value))
        await tick(s, p, l, on, t, n)
      } else if (kind === "select") await choose(s, p, l, String(value), t, n)
      else if (kind === "file")
        await l.setInputFiles(
          ([] as unknown[]).concat(value).map((x) => file(String(x))),
          t,
        )
      else if (s.human) await keys(s, l, String(value), true, t)
      else await l.fill(String(value), t)
      done.push({ n, l: isRef(n) ? again(s, p, n, l) : l, kind, value })
    } catch (e: any) {
      const why = String(e?.message || e)
        .split("\n")[0]
        .replace(/^\w+\.\w+: /, "")
      throw new Error(
        `${n}: ${why} ` +
          (done.length ? `Filled before it: ${done.map((d) => d.n).join(", ")}.` : "Nothing was filled."),
        { cause: e },
      )
    }
  }
  await quiet(p, since)
  const out: string[] = []
  for (const d of done) {
    const v = (await d.l.count().catch(() => 0)) === 1 ? await shows(d.l).catch(() => null) : null
    if (!v) {
      out.push(`  ${d.n}: gone from the page now`)
      continue
    }
    await remember(s, p, doc, d.n, d.l, v)
    const off = d.kind === "text" && (v.secret ? v.length !== String(d.value).length : v.value !== String(d.value))
    out.push(`  ${d.n}: ${d.kind === "file" ? "set" : reads(v)}${off ? " ⚠ not what was given" : ""}`)
  }
  return `✓ filled ${done.length} field${done.length === 1 ? "" : "s"} (not submitted)\n` + out.join("\n")
}
