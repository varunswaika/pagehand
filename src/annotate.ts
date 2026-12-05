// screenshot --annotate: the part of the page in view, each thing to act on outlined with its ref on a tag, and a legend
// of the refs after. The labels are drawn over the page for the picture and taken away straight after.
import type { Page } from "playwright"
import { shoot, snap } from "./look.ts"
import type { Session } from "./session.ts"

export async function annotate(s: Session, p: Page, to: string): Promise<string> {
  const r = await snap(s, p, { boxes: true })
  const v = p.viewportSize() || (await p.evaluate(() => ({ width: innerWidth, height: innerHeight })))
  // A frame's boxes are its own, not the page's, so its refs are left unlabelled.
  const marks = r.all.filter((i) => {
    const b = i.box
    return (
      i.act &&
      b &&
      !/^f/.test(i.ref) &&
      b[2] > 1 &&
      b[3] > 1 &&
      b[0] < v.width &&
      b[1] < v.height &&
      b[0] + b[2] > 0 &&
      b[1] + b[3] > 0
    )
  })
  const id = "pagehand-labels-" + Math.random().toString(36).slice(2)
  await p.evaluate(
    ([id, marks]) => {
      const layer = document.createElement("div")
      layer.id = id
      layer.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:2147483647"
      for (const [ref, x, y, w, h] of marks) {
        const box = document.createElement("div")
        box.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border:2px solid #f4a7bb;box-sizing:border-box`
        const tag = document.createElement("div")
        tag.textContent = String(ref)
        tag.style.cssText = `position:absolute;left:${Math.max(0, +x)}px;top:${Math.max(0, +y - 14)}px;background:#ffd84d;color:#4a2f1d;font:bold 10px/14px sans-serif;padding:0 3px;border-radius:3px`
        layer.append(box, tag)
      }
      document.documentElement.append(layer)
    },
    [id, marks.map((i) => [i.ref, ...i.box!])] as [string, (string | number)[][]],
  )
  const note = await shoot((timeout) => p.screenshot({ path: to, timeout })).finally(() =>
    p.evaluate((id) => document.getElementById(id)?.remove(), id).catch(() => {}),
  )
  for (const i of marks) s.known.add(i.ref)
  return (
    `✓ Screenshot saved to ${to}${note}\n` +
    (marks.map((i) => `  ${i.ref} ${i.role}${i.name ? ` "${i.name.slice(0, 60)}"` : ""}`).join("\n") ||
      "  (no labels: nothing to act on in view)")
  )
}
