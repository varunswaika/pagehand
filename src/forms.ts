// Choosing from a dropdown, native or custom, and filling many fields at once.
import type { ElementHandle, Locator, Page } from "playwright"
import { glide, going, keys, pause, press, rnd } from "./human.ts"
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
      await glide(s, p, b.x + b.width * rnd(0.3, 0.7), b.y + b.height * rnd(0.3, 0.7))
      await pause(rnd(150, 500))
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
        if (s.human) {
          if ((await l.isChecked(t)) !== on) await press(s, l, t)
        } else await l.setChecked(on, t)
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
