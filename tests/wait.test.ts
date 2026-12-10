// Waiting: open and click wait for what the page then fetches and draws, and wait takes a condition with a timeout.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { chromium } from "playwright"
import { atRest } from "../src/look.ts"
import { browserPath, home, type Home } from "./helpers.ts"
import { site, type Site } from "./site.ts"

let s: Site
before(async () => {
  s = await site()
})
after(() => s.close())

async function timed(h: Home, ...args: string[]) {
  const from = Date.now()
  const r = await h.run(...args)
  return { ...r, ms: Date.now() - from }
}

test("open and click wait for what the page fetches; wait takes words, an element, an address or stillness", async () => {
  const h = home({ deadlineSeconds: 5 })
  try {
    // The page draws its count from a fetch that answers 500 ms after it loads: open has waited for it.
    assert.equal((await h.run("open", s.url + "/spa")).code, 0)
    assert.equal((await h.run("get", "text", "#n")).out.trim(), "Count 7")
    // A click whose page asks a moment later: the receipt has what came back.
    const load = await h.run("click", "text=Load")
    assert.match(load.out, /Loaded 7/, load.all)
    // What comes later than the settle is waited for by what it is.
    await h.run("click", "text=Save")
    const text = await timed(h, "wait", "--text", "Saved", "at", "last")
    assert.equal(text.code, 0, text.all)
    assert.match(text.out, /✓ "Saved at last" shows \(\d\.\d s\)/)
    assert.ok(text.ms < 4500, `took ${text.ms} ms`)
    assert.match((await h.run("wait", "--gone", "#spin")).out, /✓ #spin is gone/)
    assert.match((await h.run("wait", "#done")).out, /✓ #done shows/)
    await h.run("click", "text=Go")
    const url = await timed(h, "wait", "--url", "/spa/next")
    assert.match(url.out, /✓ Now at .*\/spa\/next/, url.all)
    assert.ok(url.ms < 4500, `took ${url.ms} ms`)
    assert.match((await h.run("wait", "--idle")).out, /✓ Idle/)
    assert.equal((await h.run("wait", "200")).out.trim(), "✓ Done")
    // A condition that never comes fails at its timeout, with exit 1 and what to do.
    const never = await timed(h, "wait", "--text", "Never", "--timeout", "800")
    assert.equal(never.code, 1)
    assert.match(never.err, /✗ "Never" did not show in 0\.8 s\. snapshot shows the page as it is\./)
    assert.ok(never.ms < 2500, `took ${never.ms} ms`)
    assert.match((await h.run("wait", "--url", "--timeout", "500")).err, /✗ The address did not change in 0\.5 s/)
    assert.match((await h.run("wait", "#nope", "--timeout", "500")).err, /✗ #nope did not show in 0\.5 s/)
    assert.match((await h.run("wait", "--gone", "#done", "--timeout", "500")).err, /✗ #done was still there in 0\.5 s/)
    assert.match((await h.run("wait", "--until", "x")).err, /wait has no --until/)
    // A timeout longer than the deadline is the wait's own: the deadline moves out by it.
    const long = await timed(h, "wait", "--text", "Never", "--timeout", "7000")
    assert.match(long.err, /did not show in 7 s/, long.all)
    assert.ok(long.ms > 6500 && long.ms < 9500, `took ${long.ms} ms`)
  } finally {
    await h.end()
  }
})

test("a sign-in step waits for the page to be at rest, not for a set time", async () => {
  const b = await chromium.launch({ executablePath: browserPath() })
  try {
    const p = await b.newPage()
    await p.goto(s.url + "/form")
    const took = async (ms: number, calm?: number) => {
      const from = Date.now()
      await atRest(p, ms, calm)
      return Date.now() - from
    }
    // A page at rest is known in under a second, where a set pause took all 2.5 s.
    const still = await took(2500)
    assert.ok(still < 1300, `took ${still} ms`)
    // A page that keeps drawing for 1.2 s is waited for, and no longer than it needs.
    await p.evaluate(() => {
      const t = setInterval(() => document.body.append(document.createElement("i")), 80)
      setTimeout(() => clearInterval(t), 1200)
    })
    const busy = await took(4000)
    assert.ok(busy > 1100 && busy < 2800, `took ${busy} ms`)
    // One that never rests is left at the time given.
    await p.evaluate(() => void setInterval(() => document.body.append(document.createElement("i")), 80))
    const never = await took(1500)
    assert.ok(never >= 1450 && never < 2300, `took ${never} ms`)
  } finally {
    await b.close()
  }
})
