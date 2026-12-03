// Reading without eval: get url, title, text, value, attr, count, markdown, links, table and list. Every answer still
// goes through the mask, and no field's value is read except by get value.
import type { Page } from "playwright"
import { pause, reach, wheel } from "./human.ts"
import { find, quiet, shows } from "./look.ts"
import type { Session } from "./session.ts"
import { isRef } from "./snapshot.ts"

/** Page script: the page, or a part of it, as Markdown, up to max characters. null when the part is not there. */
const MARKDOWN = ([sel, max]: [string | null, number]) => {
  const root = sel ? document.querySelector(sel) : document.body
  if (!root) return null
  const out: string[] = [],
    ws = (t: string) => t.replace(/\s+/g, " "),
    seen = (e: any) => !e.checkVisibility || e.checkVisibility()
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|INPUT|TEXTAREA|SELECT|BUTTON|IFRAME|CANVAS)$/i
  const BLOCK =
    /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DD|DETAILS|DIV|DL|DT|FIELDSET|FIGURE|FIGCAPTION|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|UL)$/
  let size = 0
  const push = (t: string) => {
    t = t.trim()
    if (t && size < max) {
      out.push(t)
      size += t.length + 2
    }
  }
  const inline = (n: any): string => {
    if (n.nodeType === 3) return ws(n.nodeValue)
    if (n.nodeType !== 1 || SKIP.test(n.tagName) || !seen(n)) return ""
    const kids = () => [...n.childNodes].map(inline).join("")
    if (n.tagName === "A") {
      const t = kids().trim()
      return t && n.href && !n.href.startsWith("javascript:") ? `[${t}](${n.href})` : t
    }
    if (/^(STRONG|B)$/.test(n.tagName)) {
      const t = kids().trim()
      return t ? `**${t}**` : ""
    }
    if (/^(EM|I)$/.test(n.tagName)) {
      const t = kids().trim()
      return t ? `*${t}*` : ""
    }
    if (n.tagName === "CODE") return "`" + n.textContent + "`"
    if (n.tagName === "BR") return "\n"
    if (n.tagName === "IMG") return n.alt ? `[image: ${n.alt}]` : ""
    return kids()
  }
  const items = (l: any, depth: number): string[] =>
    [...l.children]
      .filter((c: any) => c.tagName === "LI" && seen(c))
      .flatMap((li: any, i: number) => [
        "  ".repeat(depth) +
          (l.tagName === "OL" ? `${i + 1}. ` : "- ") +
          [...li.childNodes]
            .filter((c: any) => !/^(UL|OL)$/.test(c.tagName))
            .map(inline)
            .join("")
            .trim()
            .replace(/\n+/g, " "),
        ...[...li.querySelectorAll(":scope > ul, :scope > ol")].flatMap((sub: any) => items(sub, depth + 1)),
      ])
  const block = (n: any, depth: number): void => {
    if (size >= max) return
    if (n.nodeType === 3) return push(ws(n.nodeValue))
    if (n.nodeType !== 1 || SKIP.test(n.tagName) || !seen(n)) return
    const tag = n.tagName
    if (/^H[1-6]$/.test(tag)) return push("#".repeat(+tag[1]) + " " + inline(n).trim())
    if (tag === "PRE") return push("```\n" + n.innerText + "\n```")
    if (tag === "HR") return push("---")
    if (tag === "TABLE") {
      const rows = [...n.rows]
        .map((r: any) =>
          [...r.cells].map((c: any) =>
            ws(c.innerText || "")
              .trim()
              .replace(/\|/g, "\\|"),
          ),
        )
        .filter((r) => r.length)
      if (rows.length)
        push(
          [
            `| ${rows[0].join(" | ")} |`,
            `|${rows[0].map(() => " --- ").join("|")}|`,
            ...rows.slice(1).map((r) => `| ${r.join(" | ")} |`),
          ].join("\n"),
        )
      return
    }
    if (tag === "UL" || tag === "OL") return push(items(n, depth).join("\n"))
    if (tag === "BLOCKQUOTE") return push("> " + inline(n).trim())
    if (![...n.children].some((c: any) => BLOCK.test(c.tagName) || c.getAttribute("role") === "row"))
      return push(inline(n))
    for (const c of n.childNodes) block(c, depth)
  }
  block(root, 0)
  return out.join("\n\n").replace(/\n{3,}/g, "\n\n")
}

const LIST = `get list <row selector> '{"field": "sub-selector", "link": "a@href", "text": "."}' [--all] [--max N]`

export async function get(s: Session, p: Page, args: string[], t: { timeout: number }): Promise<string> {
  const [what, ...rest] = args
  const at = (f: string) => {
    const i = rest.indexOf(f)
    if (i < 0) return undefined
    const v = rest[i + 1]
    rest.splice(i, 2)
    return v
  }
  const flag = (f: string) => {
    const i = rest.indexOf(f)
    if (i >= 0) rest.splice(i, 1)
    return i >= 0
  }
  const cut = (text: string, max: number, how: string) =>
    text.length > max ? text.slice(0, max) + `\n… (cut at ${max} of ${text.length} characters. ${how})` : text
  switch (what) {
    case "url":
      return p.url()
    case "title":
      return p.title()
    case "text":
      return (await find(s, p, rest[0] || "body")).innerText(t)
    case "value": {
      const v = await shows(await find(s, p, rest[0]))
      if (v.secret) return `(a password field: set, ${v.length} characters)`
      return v.box && v.checked !== null ? (v.checked ? "checked" : "not checked") : v.value
    }
    case "attr": {
      if (!rest[1]) throw new Error("get attr <sel> <name>")
      const v = await (await find(s, p, rest[0])).getAttribute(rest[1], t)
      return v === null ? `(no ${rest[1]} attribute)` : v
    }
    case "count":
      if (!rest[0]) throw new Error("get count <sel>")
      if (isRef(rest[0]))
        return String((await (await find(s, p, rest[0]).catch(() => null))?.count().catch(() => 0)) || 0)
      return String(await p.locator(rest[0]).count())
    case "markdown": {
      const max = Number(at("--max")) || 20000,
        sel = rest[0]
      const md = await p.evaluate(MARKDOWN, [sel && !isRef(sel) ? sel : null, max + 1] as [string | null, number])
      if (md === null) throw new Error(`Nothing matches ${sel}.`)
      return md.length > max
        ? md.slice(0, max) + `\n… (cut at ${max} characters. Narrow it: get markdown <sel>, or give --max.)`
        : md || "(no text)"
    }
    case "links": {
      const links = await p.evaluate((sel) => {
        const root = sel ? document.querySelector(sel) : document
        if (!root) return null
        const seen = new Set<string>()
        return [...root.querySelectorAll("a[href]")]
          .filter((a: any) => a.checkVisibility() && !a.href.startsWith("javascript:"))
          .map((a: any) => [
            (a.innerText || a.getAttribute("aria-label") || a.title || "").trim().replace(/\s+/g, " "),
            a.href as string,
          ])
          .filter(([t, h]) => !seen.has(t + h) && !!seen.add(t + h))
      }, rest[0] || null)
      if (!links) throw new Error(`Nothing matches ${rest[0]}.`)
      return cut(
        links.map(([t, h]) => `${t || "(no text)"} → ${h}`).join("\n") || "(no links)",
        30000,
        "Narrow it: get links <sel>.",
      )
    }
    case "table": {
      const tables = await p.evaluate((sel) => {
        const ws = (t: string) => (t || "").trim().replace(/\s+/g, " ")
        const all = sel
          ? [...document.querySelectorAll(sel)]
          : [...document.querySelectorAll("table, [role=table], [role=grid], [role=treegrid]")].filter((e) =>
              e.checkVisibility(),
            )
        return all.slice(0, 20).map((tb: any) => {
          const rows: any[][] = (
            tb.tagName === "TABLE"
              ? [...tb.rows].map((r: any) => [...r.cells])
              : [...tb.querySelectorAll("[role=row]")].map((r: any) => [
                  ...r.querySelectorAll("[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]"),
                ])
          ).filter((r) => r.length)
          if (!rows.length) return []
          const heads = rows[0].every((c) => c.tagName === "TH" || c.getAttribute("role") === "columnheader")
            ? rows.shift()!.map((c) => ws(c.innerText))
            : null
          return rows.map((r) =>
            heads
              ? Object.fromEntries(r.map((c, i) => [heads[i] || `col${i + 1}`, ws(c.innerText)]))
              : r.map((c) => ws(c.innerText)),
          )
        })
      }, rest[0] || null)
      if (!tables.length) return rest[0] ? `Nothing matches ${rest[0]}.` : "(no tables)"
      return cut(
        tables
          .map(
            (rows, i) =>
              (tables.length > 1 ? `table ${i + 1} (${rows.length} rows)\n` : "") +
              rows.map((r) => JSON.stringify(r)).join("\n"),
          )
          .join("\n\n"),
        30000,
        "Narrow it: get table <sel>.",
      )
    }
    case "list": {
      const all = flag("--all"),
        max = Number(at("--max")) || (all ? 500 : 200),
        [rows, spec] = rest
      if (!rows) throw new Error(LIST)
      let fields: Record<string, string>
      try {
        fields = JSON.parse(spec || '{"text":"."}')
      } catch {
        throw new Error('The fields are JSON: {"name": ".", "link": "a@href", "price": ".price"}')
      }
      const count = () => p.locator(rows).count()
      // --all scrolls the last row into view until the count stops growing (twice in a row) or reaches --max.
      if (all)
        for (let n = await count(), flat = 0; n < max && flat < 2;) {
          const last = p.locator(rows).last()
          if (s.human) await reach(s, last).catch(() => {})
          else await last.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {})
          await wheel(s, p, 0, 600).catch(() => {})
          await quiet(p, Date.now())
          await pause(400)
          const m = await count()
          flat = m > n ? 0 : flat + 1
          n = m
        }
      const got = await p.evaluate(
        ([rows, fields, max]) =>
          [...document.querySelectorAll(rows)].slice(0, max).map((row) =>
            Object.fromEntries(
              Object.entries(fields).map(([k, spec]) => {
                spec = String(spec)
                const cut = spec.lastIndexOf("@"),
                  sub = cut >= 0 ? spec.slice(0, cut) : spec,
                  attr = cut >= 0 ? spec.slice(cut + 1) : ""
                const e: any = sub && sub !== "." ? row.querySelector(sub) : row
                if (!e) return [k, null]
                if (attr) return [k, /^(href|src)$/.test(attr) && e[attr] ? e[attr] : e.getAttribute(attr)]
                return [k, (e.innerText || e.textContent || "").trim().replace(/\s+/g, " ")]
              }),
            ),
          ),
        [rows, fields, max] as [string, Record<string, string>, number],
      )
      return got.length
        ? got.map((r) => JSON.stringify(r)).join("\n") + `\n(${got.length} rows)`
        : `(no rows match ${rows})`
    }
  }
  throw new Error(
    `get url | title | text [sel] | value <sel> | attr <sel> <name> | count <sel> | markdown [sel] | links [sel] | table [sel] | list <rows> '<json>'`,
  )
}
