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
export const prefixOf = (raw: string) => raw.split("\n", 1)[0].match(/\[ref=(f\d+)e\d+\]/)?.[1] || ""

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
    const pointer = body.includes("[cursor=pointer]"),
      hasBox = body.includes(" [box=")
    let box = null
    if (hasBox) {
      const b = body.match(/ \[box=(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)\]/)
      if (b) box = b.slice(1).map(Number)
      body = body.replace(/ \[box=[^\]]*\]/g, "")
    }
    if (pointer || hasBox) body = body.replace(/ \[cursor=pointer\]/g, "")
    if (body.endsWith(":")) body = body.slice(0, -1)
    const ref = body.match(/\[ref=(\w+)\]/)?.[1] || ""
    const role = body.match(/^[a-z]+/)?.[0] || ""
    let name = body.match(/^[a-z]+ "((?:[^"\\]|\\.)*)"/)?.[1] || ""
    if (name.includes("\\")) {
      try {
        name = JSON.parse(`"${name}"`)
      } catch {
        /* kept as written */
      }
    }
    items.push({
      pad: m[1],
      body,
      ref,
      role,
      name,
      act: !!ref && (ACTS.test(body) || pointer),
      box,
    })
  }
  return items
}

/** The item's line as compared between looks: focus moving is not a change. */
export const lineOf = (i: Item) => (i.body.includes(" [active]") ? i.body.replace(/ \[active\]/g, "") : i.body)

/** The item as snapshot shows it: with -i, flat and without its words. */
export const show = (i: Item, interactive: boolean) =>
  interactive ? "- " + i.body.replace(/\]: .*$/, "]") : i.pad + "- " + i.body

/** An item's own words: its name, else the text it carries. */
const words = (i: Item) =>
  i.name || (i.body.match(/^text: (.*)$/) || i.body.match(/\]: (.*)$/) || i.body.match(/^[a-z]+: (.*)$/) || [])[1] || ""

// A group needs at most two hints. If its first words belong to the control itself
// (or a copy), use the first words with a different role or name.
interface Hint {
  text: string
  source?: Item
  other?: string
}

function hint(items: Item[], index: number, skip?: Item): Hint {
  const own = words(items[index])
  if (own) return { text: own }
  const depth = items[index].pad.length
  for (let j = index + 1; j < items.length && items[j].pad.length > depth; j++) {
    const item = items[j]
    if (skip && item.role === skip.role && item.name === skip.name) continue
    const text = words(item)
    if (text) return { text, source: item }
  }
  return { text: "" }
}

/**
 * For -i, which lists only what can be acted on: a thing whose role and name repeat ("Delete" on each row) gets the
 * words of the row, item or group it sits in, so the right one can be picked: (in "Old invoice").
 */
export function where(items: Item[]): Map<Item, string> {
  const key = (i: Item) => i.role + "\n" + i.name,
    counts = new Map<string, number>(),
    out = new Map<Item, string>()
  let actions = 0
  for (const i of items) {
    if (!i.act) continue
    const id = key(i)
    counts.set(id, (counts.get(id) || 0) + 1)
    actions++
  }
  if (actions === counts.size) return out

  const parent = new Int32Array(items.length),
    hints: Hint[] = []
  items.forEach((it, k) => {
    // Jump over siblings and their subtrees.
    let p = k - 1
    while (p >= 0 && items[p].pad.length >= it.pad.length) p = parent[p]
    parent[k] = p
    if (!it.act || counts.get(key(it)) === 1) return
    for (let j = p; j >= 0; j = parent[j]) {
      const a = (hints[j] ??= hint(items, j))
      let w = a.text
      if (a.source && a.source.role === it.role && a.source.name === it.name) {
        a.other ??= hint(items, j, it).text
        w = a.other
      }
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
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  if (start === a.length || start === b.length) return { added: b.slice(start), gone: a.slice(start) }

  const left = new Map<string, number>(),
    added: string[] = [],
    gone: string[] = []
  for (let i = start; i < a.length; i++) left.set(a[i], (left.get(a[i]) || 0) + 1)
  for (let i = start; i < b.length; i++) {
    const n = left.get(b[i])
    if (n) left.set(b[i], n - 1)
    else added.push(b[i])
  }
  // Matches consume the earliest copies, so the last copies are the ones gone.
  const missing = a.length - b.length + added.length
  for (let i = a.length - 1; i >= start && gone.length < missing; i--) {
    const n = left.get(a[i])
    if (n) {
      gone.push(a[i])
      left.set(a[i], n - 1)
    }
  }
  return { added, gone: gone.reverse() }
}

/** A bare box with no name or words says nothing in a diff. */
export const said = (l: string) =>
  !/^(generic|group|none|presentation|list|listitem|rowgroup|row|region|img)( \[\w+(=\w+)?\])*$/.test(l)

export const refsIn = (lines: string[]) =>
  lines.map((l) => (l.match(/\[ref=(\w+)\]/) || [])[1]).filter(Boolean) as string[]
