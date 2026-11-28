// A page as text: one line per element, "- role "name" [ref=eN]", indented by depth. With -i, only what can be acted
// on, flat. Each [ref=eN] is a handle for click, fill and the rest, as @eN.

const ACTS =
  /^(button|link|textbox|searchbox|checkbox|radio|combobox|menuitem|menuitemcheckbox|menuitemradio|tab|option|switch|slider|spinbutton|listbox|treeitem)\b/

export interface Snapshot {
  text: string
  refs: Set<string>
  /** After a navigation the main frame's refs come as f<N>e<M>. They are shown as e<M>, and this is the f<N>. */
  prefix: string
}

/** Turns an AI-mode aria snapshot into pagehand's text, and collects its refs. */
export function format(raw: string, interactive: boolean): Snapshot {
  const prefix = (raw.split("\n")[0].match(/\[ref=(f\d+)e\d+\]/) || [])[1] || ""
  if (prefix) raw = raw.split(`[ref=${prefix}e`).join("[ref=e")
  const refs = new Set<string>()
  const out: string[] = []
  for (const line of raw.split("\n")) {
    const m = line.match(/^(\s*)- (.*)$/)
    if (!m) continue
    const pad = m[1]
    let body = m[2]
    const ref = (body.match(/\[ref=(\w+)\]/) || [])[1]
    if (ref) refs.add(ref)
    const pointer = body.includes("[cursor=pointer]")
    body = body.replace(/ \[cursor=pointer\]/g, "").replace(/:$/, "")
    // A link's address goes on its line, so a link with no name can still be found.
    if (body.startsWith("/url")) {
      if (/^\s*- link\b/.test(out.at(-1) || "")) out[out.length - 1] += " " + body
      continue
    }
    if (interactive) {
      if (ref && (ACTS.test(body) || pointer)) out.push("- " + body.replace(/\]: .*$/, "]"))
    } else out.push(pad + "- " + body)
  }
  return { text: out.join("\n") || "(no interactive elements)", refs, prefix }
}

/** Whether a selector is a ref from a snapshot: e3, @e3, f2e3 or @f2e3. */
export const isRef = (sel: string) => /^@?(f\d+)?e\d+$/.test(sel)
