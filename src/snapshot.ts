// A page as text: one line per element, "- role "name" [ref=eN]", indented by depth. With -i, only what can be acted
// on, flat. Each [ref=eN] is a handle for click, fill and the rest, as @eN. Pure, so it is tested on its own.

export const ACTS =
  /^(button|link|textbox|searchbox|checkbox|radio|combobox|menuitem|menuitemcheckbox|menuitemradio|tab|option|switch|slider|spinbutton|listbox|treeitem)\b/

/** One line of an aria snapshot. */
export interface Item {
  pad: string
  /** The line without its "- ", box or cursor marks. */
  body: string
  ref: string
  role: string
  name: string
  /** It has a ref and can be acted on. */
  act: boolean
  /** x, y, width and height, when asked for. */
  box: number[] | null
}

/** Whether a selector is a ref from a snapshot: e3, @e3, f2e3 or @f2e3. */
export const isRef = (sel: string) => /^@?(f\d+)?e\d+$/.test(sel)

/** The f<N> the main frame's refs carry after a navigation, or "". */
export const prefixOf = (raw: string) => (raw.split("\n")[0].match(/\[ref=(f\d+)e\d+\]/) || [])[1] || ""

/** Turns an AI-mode aria snapshot into items. A link's address goes on its line, so a link with no name can still be found. */
export function parse(raw: string): Item[] {
  const prefix = prefixOf(raw)
  if (prefix) raw = raw.split(`[ref=${prefix}e`).join("[ref=e")
  const items: Item[] = []
  for (const line of raw.split("\n")) {
    const m = line.match(/^(\s*)- (.*)$/)
    if (!m) continue
    let body = m[2]
    if (body.startsWith("/url")) {
      const l = items.at(-1)
      if (l && l.role === "link") l.body += " " + body
      continue
    }
    const b = body.match(/ \[box=(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)\]/)
    const pointer = body.includes("[cursor=pointer]")
    body = body
      .replace(/ \[box=[^\]]*\]/g, "")
      .replace(/ \[cursor=pointer\]/g, "")
      .replace(/:$/, "")
    const ref = (body.match(/\[ref=(\w+)\]/) || [])[1] || ""
    const role = (body.match(/^([a-z]+)/) || [])[1] || ""
    let name = (body.match(/^[a-z]+ "((?:[^"\\]|\\.)*)"/) || [])[1] || ""
    try {
      name = JSON.parse(`"${name}"`)
    } catch {
      /* kept as written */
    }
    items.push({
      pad: m[1],
      body,
      ref,
      role,
      name,
      act: !!ref && (ACTS.test(body) || pointer),
      box: b ? b.slice(1).map(Number) : null,
    })
  }
  return items
}

/** The item's line as compared between looks: focus moving is not a change. */
export const lineOf = (i: Item) => i.body.replace(/ \[active\]/g, "")

/** The item as snapshot shows it: with -i, flat and without its words. */
export const show = (i: Item, interactive: boolean) =>
  interactive ? "- " + i.body.replace(/\]: .*$/, "]") : i.pad + "- " + i.body

/** An item's own words: its name, else the text it carries. */
const words = (i: Item) =>
  i.name || (i.body.match(/^text: (.*)$/) || i.body.match(/\]: (.*)$/) || i.body.match(/^[a-z]+: (.*)$/) || [])[1] || ""

/**
 * For -i, which lists only what can be acted on: a thing whose role and name repeat ("Delete" on each row) gets the
 * words of the row, item or group it sits in, so the right one can be picked: (in "Old invoice").
 */
export function where(items: Item[]): Map<Item, string> {
  const key = (i: Item) => i.role + "\n" + i.name,
    n = new Map<string, number>(),
    out = new Map<Item, string>()
  for (const i of items) if (i.act) n.set(key(i), (n.get(key(i)) || 0) + 1)
  items.forEach((it, k) => {
    if (!it.act || (n.get(key(it)) || 0) < 2) return
    let depth = it.pad.length
    for (let j = k - 1; j >= 0 && depth > 0; j--) {
      const a = items[j]
      if (a.pad.length >= depth) continue
      depth = a.pad.length
      // The ancestor's name, else the first words inside it that are not the thing's own.
      let w = words(a)
      for (let d = j + 1; !w && d < items.length && items[d].pad.length > a.pad.length; d++)
        if (items[d] !== it && key(items[d]) !== key(it)) w = words(items[d])
      if (w && w !== it.name) {
        out.set(it, w.length > 50 ? w.slice(0, 50) + "…" : w)
        return
      }
    }
  })
  return out
}

/** Lines in b and not in a (added), and in a and not in b (gone), counting repeats. */
export function diffLines(a: string[], b: string[]): { added: string[]; gone: string[] } {
  const less = (x: string[], y: string[]) => {
    const m = new Map<string, number>()
    for (const l of y) m.set(l, (m.get(l) || 0) + 1)
    return x.filter((l) => {
      const n = m.get(l)
      if (!n) return true
      m.set(l, n - 1)
      return false
    })
  }
  return { added: less(b, a), gone: less(a, b) }
}

/** A bare box with no name or words says nothing in a diff. */
export const said = (l: string) =>
  !/^(generic|group|none|presentation|list|listitem|rowgroup|row|region|img)( \[\w+(=\w+)?\])*$/.test(l)

export const refsIn = (lines: string[]) =>
  lines.map((l) => (l.match(/\[ref=(\w+)\]/) || [])[1]).filter(Boolean) as string[]
