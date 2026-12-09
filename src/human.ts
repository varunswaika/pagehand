// --human: a person's pace, for sites you would rather not hammer. The mouse travels to a thing in a slight curve, the
// page scrolls to it by the wheel, a beat passes before a click, keys go one at a time at an uneven pace, and a page
// that loads is looked at for a moment. Without --human, commands run at full speed.
import type { Locator, Page } from "playwright"
import { addon } from "./addon.ts"

export const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
export const rnd = (a: number, b: number) => a + Math.random() * (b - a)

export interface Point {
  x: number
  y: number
}
export interface Pointer {
  mouse?: Point
  /** The command now running. */
  turn?: Turn
}
/** A command's turn. dropped: it ran past its deadline and was answered, so it must do nothing more on the page. */
export interface Turn {
  dropped: boolean
}
/** Stops a dropped command before its next step on the page. Take the turn when the step's command starts. */
export function going(turn: Turn | undefined) {
  if (turn?.dropped) throw new Error("The command was dropped at its deadline, so it stopped here.")
}
/** A mouse path of your own to a thing `width` wide, in place of the slight curve; it returns where the mouse ends. */
export type Path = (p: Page, from: Point, to: Point, width: number) => Promise<Point>

/** The mouse, wheel and keys that every command moves by. An add-on can give its own for any of them (its `human`
 * field): that one then runs in place of the one below, here and wherever the others call it. An add-on's own must not
 * call the one below of the same name. */
export interface Hand {
  glide(s: Pointer, p: Page, x: number, y: number): Promise<void>
  haul(s: Pointer, p: Page, a: Point, b: Point): Promise<void>
  settle(s: Pointer, p: Page): Promise<void>
  wheel(s: Pointer, p: Page, dx: number, dy: number): Promise<void>
  reach(s: Pointer, el: Locator, path?: Path): Promise<Point | null>
  press(s: Pointer, el: Locator, t: { timeout: number }, path?: Path): Promise<void>
  pressAt(s: Pointer, p: Page, x: number, y: number): Promise<void>
  keys(s: Pointer, el: Locator, text: string, clear: boolean, t: { timeout: number }): Promise<void>
}

async function view(p: Page) {
  return p.viewportSize() || p.evaluate(() => ({ width: innerWidth, height: innerHeight }))
}

export async function glide(s: Pointer, p: Page, x: number, y: number): Promise<void> {
  const mine = addon.human?.glide
  if (mine) return mine(s, p, x, y)
  const from = s.mouse || { x: rnd(200, 600), y: rnd(150, 400) }
  const mid = { x: (from.x + x) / 2 + rnd(-60, 60), y: (from.y + y) / 2 + rnd(-40, 40) }
  const steps = Math.max(6, Math.min(30, Math.round(Math.hypot(x - from.x, y - from.y) / 30)))
  await p.mouse.move(mid.x, mid.y, { steps: Math.ceil(steps / 2) })
  await p.mouse.move(x, y, { steps: Math.ceil(steps / 2) })
  s.mouse = { x, y }
}

/** A hand's drag: to the start, press, out on an ease-out with a pixel of shake, and let go. */
export async function haul(s: Pointer, p: Page, a: Point, b: Point): Promise<void> {
  const mine = addon.human?.haul
  if (mine) return mine(s, p, a, b)
  const turn = s.turn
  await glide(s, p, a.x, a.y)
  await pause(rnd(150, 400))
  await p.mouse.down()
  await pause(rnd(100, 200))
  for (let i = 1, n = 28; i <= n; i++) {
    if (turn?.dropped) break
    const e = 1 - Math.pow(1 - i / n, 3),
      j = i < n ? 1 : 0
    await p.mouse.move(a.x + (b.x - a.x) * e + j * rnd(-1, 1), a.y + (b.y - a.y) * e + j * rnd(-1, 1))
    await pause(rnd(15, 40))
  }
  await pause(rnd(200, 400))
  await p.mouse.up()
  s.mouse = { x: b.x, y: b.y }
}

/** A moment's look after a page loads. */
export async function settle(s: Pointer, p: Page): Promise<void> {
  const mine = addon.human?.settle
  if (mine) return mine(s, p)
  const v = await view(p)
  await pause(rnd(1200, 3500))
  await glide(s, p, rnd(v.width * 0.3, v.width * 0.7), rnd(v.height * 0.3, v.height * 0.7)).catch(() => {})
}

export async function wheel(s: Pointer, p: Page, dx: number, dy: number): Promise<void> {
  const mine = addon.human?.wheel
  if (mine) return mine(s, p, dx, dy)
  const v = await view(p)
  if (!s.mouse) await glide(s, p, v.width / 2, v.height / 2)
  const turn = s.turn
  let left = Math.abs(dx || dy)
  while (left > 0) {
    going(turn)
    const step = Math.min(left, rnd(80, 170))
    await p.mouse.wheel(dx ? Math.sign(dx) * step : 0, dy ? Math.sign(dy) * step : 0)
    left -= step
    await pause(rnd(30, 120))
  }
}

/** Scrolls a thing into the middle of the view and moves the mouse onto it, by `path` if given. Returns where on it the
 * mouse is. */
export async function reach(s: Pointer, el: Locator, path?: Path): Promise<Point | null> {
  const mine = addon.human?.reach
  if (mine) return mine(s, el, path)
  const p = el.page(),
    turn = s.turn
  await el.waitFor({ state: "visible", timeout: 10000 })
  const v = await view(p)
  let was = NaN
  for (let i = 0; i < 30; i++) {
    const b = await el.boundingBox()
    if (!b) break
    const mid = b.y + b.height / 2
    // Near the middle, or the page will not scroll further (a thing at the very top or bottom).
    if ((mid > v.height * 0.15 && mid < v.height * 0.85) || Math.abs(mid - was) < 1) break
    was = mid
    await wheel(s, p, 0, Math.sign(mid - v.height / 2) * Math.min(Math.abs(mid - v.height / 2), rnd(120, 260)))
  }
  await pause(rnd(400, 1500))
  going(turn)
  const b = await el.boundingBox()
  if (!b) return null
  const at = { x: b.width * rnd(0.3, 0.7), y: b.height * rnd(0.3, 0.7) }
  const to = { x: b.x + at.x, y: b.y + at.y }
  if (path) s.mouse = await path(p, s.mouse || { x: rnd(200, 600), y: rnd(150, 400) }, to, b.width)
  else await glide(s, p, to.x, to.y)
  return at
}

export async function press(s: Pointer, el: Locator, t: { timeout: number }, path?: Path): Promise<void> {
  const mine = addon.human?.press
  if (mine) return mine(s, el, t, path)
  const turn = s.turn
  const at = await reach(s, el, path)
  await pause(rnd(60, 220))
  going(turn)
  await el.click({ ...t, delay: rnd(40, 120), ...(at ? { position: at } : {}) })
}

/** A click at a point in the view: the mouse goes there, a beat passes, and it clicks. */
export async function pressAt(s: Pointer, p: Page, x: number, y: number): Promise<void> {
  const mine = addon.human?.pressAt
  if (mine) return mine(s, p, x, y)
  await glide(s, p, x, y)
  await pause(rnd(60, 220))
  await p.mouse.click(x, y, { delay: rnd(40, 120) })
}

/** Types text key by key. With clear, the field is emptied first. */
export async function keys(
  s: Pointer,
  el: Locator,
  text: string,
  clear: boolean,
  t: { timeout: number },
): Promise<void> {
  const mine = addon.human?.keys
  if (mine) return mine(s, el, text, clear, t)
  const p = el.page(),
    turn = s.turn
  // A date, colour or file field takes no keys, so it is set directly.
  const type = await el.evaluate((e) => (e as HTMLInputElement).type || "", undefined, t)
  if (clear && /^(date|time|datetime-local|month|week|color|range|file|checkbox|radio)$/.test(type))
    return el.fill(text, t)
  // A box that already has the caret keeps it, so words typed in parts stay in order.
  const focused = await el.evaluate(
    (e) => e === document.activeElement || e.contains(document.activeElement),
    undefined,
    t,
  )
  if (!focused) await press(s, el, t)
  if (clear) {
    await p.keyboard.press("ControlOrMeta+A")
    await p.keyboard.press("Backspace")
  }
  for (const ch of text) {
    going(turn)
    await p.keyboard.type(ch)
    await pause(
      rnd(45, 150) +
        (ch === " " && Math.random() < 0.2 ? rnd(100, 350) : 0) +
        (/[.,!?]/.test(ch) ? rnd(200, 600) : 0) +
        (Math.random() < 0.03 ? rnd(500, 1300) : 0),
    )
  }
}
