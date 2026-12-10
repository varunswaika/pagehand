// Several drivers on a profile, each in its own window; one driver with a waiting line (oneDriver); idle stop; the memory limit.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"
import { after, before, test } from "node:test"
import { ask } from "../src/client.ts"
import { spawn } from "node:child_process"
import { chromium } from "playwright"
import { alive, browserPath, CLI, home, type Home } from "./helpers.ts"
import { site, type Site } from "./site.ts"

let s: Site
before(async () => {
  s = await site()
})
after(() => s.close())

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function stopped(h: Home, profile: string, ms = 20000) {
  const lock = path.join(h.dir, "run", profile + ".lock")
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) {
    if (!fs.existsSync(lock)) return true
    const pid = Number(fs.readFileSync(lock, "utf8"))
    if (pid && !alive(pid)) return true
  }
  return false
}

test("several sessions drive one profile at once, each in its own tab, with no cross-talk", async () => {
  const h = home()
  try {
    await h.run("profiles", "add", "shared")
    const P = ["--profile", "shared"]
    const both = (fa: string[], fb: string[]) =>
      Promise.all([h.run(...P, "--session", "a", ...fa), h.run(...P, "--session", "b", ...fb)])
    let [a, b] = await both(["open", s.url + "/form"], ["open", s.url + "/actions"])
    assert.equal(a.code, 0, a.all)
    assert.equal(b.code, 0, b.all)
    assert.doesNotMatch(a.all + b.all, /Waited|is driving/)
    ;[a, b] = await both(["get", "url"], ["get", "url"])
    assert.match(a.out, /\/form\s*$/)
    assert.match(b.out, /\/actions\s*$/)
    ;[a, b] = await both(["fill", "#name", "Ann"], ["open", s.url + "/form"])
    assert.equal(a.code, 0, a.all)
    ;[a, b] = await both(["click", "button"], ["fill", "#name", "Bob"])
    ;[a, b] = await both(["eval", "document.querySelector('#out').textContent"], ["click", "button"])
    assert.match(a.out, /Hello, Ann/)
    ;[a, b] = await both(["screenshot", "a.png"], ["eval", "document.querySelector('#out').textContent"])
    assert.equal(a.code, 0, a.all)
    assert.match(b.out, /Hello, Bob/)
    const st = (await h.run(...P, "status")).out
    assert.match(st, /shared: \d+ MB, sessions .*a \(idle \d+ min\)/)
    assert.match(st, /b \(idle \d+ min\)/)
    // A tab a session's page opens is its own, and the other session never sees it.
    await h.run(...P, "--session", "b", "open", s.url + "/actions")
    const opened = await h.run(...P, "--session", "b", "click", "text=Other tab")
    assert.match(opened.out, /new tab t\d+: .*\/other/, opened.all)
    ;[a, b] = await both(["tab", "list"], ["tab", "list"])
    assert.equal(a.out.trim().split("\n").length, 1, a.out)
    assert.doesNotMatch(a.out, /actions|other/)
    assert.equal(b.out.trim().split("\n").length, 2, b.out)
    const closed = await h.run(...P, "--session", "b", "close")
    assert.match(closed.out, /Closed b\. Still on shared: a/)
    a = await h.run(...P, "--session", "a", "eval", "document.querySelector('#out').textContent")
    assert.match(a.out, /Hello, Ann/)
  } finally {
    await h.end()
  }
})

test("with oneDriver a profile has one driver; the next waits in line, and a third gives up", async () => {
  const h = home({ waitSeconds: 4, oneDriver: true })
  try {
    await h.run("profiles", "add", "shared")
    const P = ["--profile", "shared"]
    assert.equal((await h.run(...P, "--session", "a", "open", s.url + "/form")).code, 0)
    const b = h.run(...P, "--session", "b", "get", "url")
    await sleep(1000)
    assert.match((await h.run(...P, "status")).out, /driven by a .*waiting: b/)
    assert.equal((await h.run(...P, "--session", "a", "close")).code, 0)
    const got = await b
    assert.equal(got.code, 0, got.all)
    assert.match(got.out, /Waited \d+ s for a to close shared/)
    assert.match(got.out, /about:blank/, "the next holder starts on an empty tab")
    const c = await h.run(...P, "--session", "c", "open", s.url + "/form")
    assert.equal(c.code, 3, c.all)
    assert.match(c.err, /b is driving shared, and c waited 4 s in line/)
    const notHeld = await h.run(...P, "--session", "c", "close")
    assert.match(notHeld.out, /c held nothing/)
  } finally {
    await h.end()
  }
})

test("a warning on one holder's page does not stop the next holder", async () => {
  const h = home({ waitSeconds: 20, oneDriver: true })
  try {
    await h.run("profiles", "add", "shared")
    const P = ["--profile", "shared"]
    assert.equal((await h.run(...P, "--session", "a", "open", s.url + "/429")).code, 5)
    const b = h.run(...P, "--session", "b", "get", "url")
    await sleep(1000)
    await h.run(...P, "--session", "a", "close")
    const got = await b
    assert.equal(got.code, 0, got.all)
    assert.match(got.out, /about:blank/)
  } finally {
    await h.end()
  }
})

test("a holder with no command while someone waits loses its turn", async () => {
  const h = home({ waitSeconds: 20, abandonMinutes: 0.05, oneDriver: true })
  try {
    await h.run("profiles", "add", "shared")
    const P = ["--profile", "shared"]
    await h.run(...P, "--session", "a", "open", s.url + "/form")
    const b = await h.run(...P, "--session", "b", "get", "url")
    assert.equal(b.code, 0, b.all)
    assert.match(b.out, /Waited \d+ s for a/)
    // Now a waits, and b walks away.
    const back = await h.run(...P, "--session", "a", "get", "url")
    assert.equal(back.code, 0, back.all)
    assert.match(back.out, /Your turn on shared ended after 0.05 idle minutes, because b was waiting/)
  } finally {
    await h.end()
  }
})

test("an idle browser stops, and its profile keeps its cookies", async () => {
  const h = home({ idleMinutes: 0.05 }, { PAGEHAND_SWEEP_MS: "300" })
  try {
    await h.run("profiles", "add", "keep")
    const P = ["--profile", "keep"]
    assert.equal((await h.run(...P, "open", s.url + "/cookie")).code, 0)
    assert.ok(await stopped(h, "keep"), "the browser stopped by itself")
    assert.match((await h.run("status")).out, /No browser is running/)
    // The next start must not stop by itself between open and eval, however slow the machine.
    const file = path.join(h.dir, "config.json")
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), idleMinutes: 10 }))
    // The session's next command finds its tab where it was.
    const back = await h.run(...P, "get", "url")
    assert.match(back.err, /stopped while idle/, back.all)
    assert.match(back.out, /^http:\/\/[^\n]*\/cookie\n$/, back.all)
    assert.equal((await h.run(...P, "open", s.url + "/form")).code, 0)
    assert.match((await h.run(...P, "eval", "document.cookie")).out, /kept=yes/)
  } finally {
    await h.end()
  }
})

test("a browser over its memory limit is stopped, and the next command says why", async () => {
  const h = home({ memoryMB: 1 }, { PAGEHAND_WATCH_MS: "300" })
  try {
    await h.run("open", s.url + "/form")
    assert.ok(await stopped(h, "fresh"), "the watchdog stopped it")
    fs.writeFileSync(
      path.join(h.dir, "config.json"),
      JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(h.dir, "config.json"), "utf8")), memoryMB: 100000 }),
    )
    const r = await h.run("get", "url")
    assert.match(r.all, /over its limit of 1 MB/)
  } finally {
    await h.end()
  }
})

test("a browser that would not start says why once, and the next start shows nothing stale", async () => {
  const h = home({ executablePath: "/nonexistent/chromium" })
  try {
    const bad = await h.run("open", s.url + "/form")
    assert.equal(bad.code, 1, bad.all)
    assert.match(bad.err, /nonexistent/)
    assert.ok(await stopped(h, "fresh"), "the server ended")
    const exe = browserPath()
    fs.writeFileSync(path.join(h.dir, "config.json"), JSON.stringify(exe ? { executablePath: exe } : {}))
    const good = await h.run("open", s.url + "/form")
    assert.equal(good.code, 0, good.all)
    assert.doesNotMatch(good.all, /would not start|nonexistent/)
    assert.ok(!fs.existsSync(path.join(h.dir, "run", "fresh.note")), "no note is left")
  } finally {
    await h.end()
  }
})

test("a server under a tag keeps its own files by the tag", async () => {
  const h = home({ waitSeconds: 20, abandonMinutes: 0.05, oneDriver: true })
  try {
    await h.run("profiles", "add", "shared")
    const server = h.run("__serve", "shared", "", "shared.t")
    const sock = path.join(h.dir, "run", "shared.t.sock")
    for (let i = 0; i < 100 && !fs.existsSync(sock); i++) await sleep(100)
    const req = (session: string, ...args: string[]) => ask(sock, { session, args, cwd: h.dir })
    assert.equal((await req("a", "open", s.url + "/form")).code, 0)
    const b = await req("b", "get", "url")
    assert.equal(b.code, 0, b.out)
    assert.match(b.out, /Waited \d+ s for a/)
    const released = path.join(h.dir, "run", "shared.t.released.json")
    assert.equal(JSON.parse(fs.readFileSync(released, "utf8")).a.by, "b")
    assert.ok(!fs.existsSync(path.join(h.dir, "run", "shared.released.json")))
    assert.ok(fs.existsSync(path.join(h.dir, "run", "shared.t.lock")))
    await h.end()
    await server
  } finally {
    await h.end()
  }
})

test("server serves a script's own Playwright, is in status, and goes when its stdin closes", async () => {
  const h = home()
  try {
    const exe = browserPath()
    const c = spawn(process.execPath, [CLI, "server", JSON.stringify(exe ? { executablePath: exe } : {})], {
      env: h.env,
      cwd: process.cwd(),
    })
    let out = ""
    c.stdout.on("data", (d) => (out += d))
    for (let i = 0; i < 150 && !out.includes("\n"); i++) await sleep(100)
    assert.match(out, /^wss?:\/\//)
    const b = await chromium.connect(out.trim())
    const p = await b.newPage()
    await p.goto(s.url + "/form")
    assert.equal(await p.title(), "Form")
    await b.close()
    const st = await h.run("status")
    assert.match(st.out, new RegExp(`^script ${c.pid}: started \\d\\d:\\d\\d from `, "m"))
    const dir = path.join(h.dir, "run", "scripts", String(c.pid))
    assert.ok(fs.existsSync(dir))
    const closed = new Promise((r) => c.on("close", r))
    c.stdin.end()
    assert.equal(await closed, 0)
    assert.ok(!fs.existsSync(dir), "its folder goes")
    assert.doesNotMatch((await h.run("status")).out, /^script /m)
    const bad = await h.run("server", "{nope")
    assert.equal(bad.code, 1)
    assert.match(bad.err, /one JSON object/)
  } finally {
    await h.end()
  }
})

test("a command dropped at its deadline does nothing more on the page", async () => {
  const h = home({ deadlineSeconds: 3 })
  try {
    await h.run("open", s.url + "/late")
    // The button shows after 6 s, so the click waits past the 3 s deadline. Dropped, it must not click when it shows.
    const first = await h.run("--human", "click", "#late")
    assert.match(first.all, /No answer in 3 seconds, so the command was dropped: it stops before its next step/)
    await sleep(6000)
    const again = await h.run("click", "#late")
    assert.equal(again.code, 0, again.all)
    assert.equal((await h.run("get", "attr", "#late", "data-n")).out.trim(), "1", "the dropped click went in as well")
  } finally {
    await h.end()
  }
})

test("a turn note is told once, within a day, and only on a one-driver profile", async () => {
  for (const oneDriver of [true, false]) {
    const h = home({ oneDriver })
    try {
      await h.run("profiles", "add", "shared")
      const day = 86400000
      fs.mkdirSync(path.join(h.dir, "run"), { recursive: true })
      fs.writeFileSync(
        path.join(h.dir, "run", "shared.released.json"),
        JSON.stringify({ a: "x", c: { by: "x", at: Date.now() - 2 * day }, e: { by: "x", at: Date.now() } }),
      )
      const told = async (session: string) => {
        const r = await h.run("--profile", "shared", "--session", session, "get", "url")
        await h.run("--profile", "shared", "--session", session, "close")
        return /Your turn on shared ended/.test(r.out)
      }
      assert.equal(await told("a"), false, "an old note without a time was told")
      assert.equal(await told("c"), false, "a note two days old was told")
      assert.equal(await told("e"), oneDriver, oneDriver ? "a fresh note was not told" : "told without oneDriver")
    } finally {
      await h.end()
    }
  }
})

test("a parked session's state outlasts two idle stops of the browser", async () => {
  const h = home({ idleMinutes: 0.05 }, { PAGEHAND_PARK_MS: "500", PAGEHAND_SWEEP_MS: "300" })
  try {
    assert.equal((await h.run("--session", "a", "open", s.url + "/form")).code, 0)
    await h.run("--session", "a", "eval", "localStorage.x = 1")
    assert.ok(await stopped(h, "fresh"), "the browser stopped by itself")
    // Another session starts the browser again and lets it stop: a has not come back, and its state is kept again.
    assert.equal((await h.run("--session", "b", "open", s.url + "/actions")).code, 0)
    assert.ok(await stopped(h, "fresh"), "the browser stopped by itself again")
    const file = path.join(h.dir, "config.json")
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), idleMinutes: 10 }))
    const back = await h.run("--session", "a", "eval", "localStorage.x")
    assert.equal(back.out.trim(), '"1"', back.all)
    assert.match(back.err, /↻ Reopened at .*\/form/, back.all)
    // And when the last open session closes the browser, too.
    assert.equal((await h.run("--session", "a", "eval", "localStorage.x = 2")).code, 0)
    let parked = false
    for (const end = Date.now() + 15000; Date.now() < end && !parked; await sleep(300))
      parked = /b \(parked/.test((await h.run("status")).out) || !/ b /.test((await h.run("status")).out)
    await h.run("--session", "a", "close")
    await h.run("--session", "c", "open", s.url + "/form")
    await h.run("--session", "c", "close")
    const b = await h.run("--session", "b", "get", "url")
    assert.match(b.out, /\/actions\s*$/, b.all)
  } finally {
    await h.end()
  }
})

test("the run log keeps close, the server's own stops and closes, and classes the answers", async () => {
  const h = home({ idleMinutes: 0.05 }, { PAGEHAND_SWEEP_MS: "300" })
  try {
    await h.run("profiles", "add", "logged")
    h.vault([])
    await h.run("--profile", "logged", "signin", "No such item")
    await h.run("--profile", "logged", "close")
    await h.run("--session", "a", "open", s.url + "/form")
    assert.ok(await stopped(h, "fresh"), "the fresh browser stopped by itself")
    const log = fs
      .readdirSync(path.join(h.dir, "runs"))
      .map((f) => fs.readFileSync(path.join(h.dir, "runs", f), "utf8"))
      .join("")
    assert.match(log, / logged default signin 2 \d+ not-found out=\d+( start=\d+)?( mem=\d+)?\n/)
    // The command that started a browser says how long that took, and a line says the memory the browser held.
    assert.match(log, / fresh a open 0 \d+ - out=\d+ start=\d{3,} mem=\d+\n/)
    assert.match(log, / logged default close 0 \d+ - out=\d+( start=\d+)?( mem=\d+)?\n/)
    assert.match(log, / logged - stop 0 \d+ stop-closed out=\d+( start=\d+)?( mem=\d+)?\n/)
    assert.match(log, / fresh a close 0 \d+ idle-close out=\d+( start=\d+)?( mem=\d+)?\n/)
    assert.match(log, / fresh - stop 0 \d+ stop-idle out=\d+( start=\d+)?( mem=\d+)?\n/)
    const st = (await h.run("stats")).out
    assert.match(st, /Events: .*stop-closed 1/)
    assert.match(st, /Classes: .*not-found 1/)
  } finally {
    await h.end()
  }
})

// The red of a PNG's pixel (x, y), read with zlib alone: 8-bit, no interlace, as the browser writes it.
function pixel(png: Buffer, x: number, y: number): number[] {
  const w = png.readUInt32BE(16)
  const bpp = png[25] === 6 ? 4 : 3
  let data = Buffer.alloc(0)
  for (let i = 8; i < png.length;) {
    const len = png.readUInt32BE(i)
    if (png.toString("latin1", i + 4, i + 8) === "IDAT") data = Buffer.concat([data, png.subarray(i + 8, i + 8 + len)])
    i += 12 + len
  }
  const raw = zlib.inflateSync(data)
  const stride = w * bpp
  const rows: Buffer[] = []
  for (let r = 0; r <= y; r++) {
    const f = raw[r * (stride + 1)]
    const row = Buffer.from(raw.subarray(r * (stride + 1) + 1, (r + 1) * (stride + 1)))
    const up = rows[r - 1] || Buffer.alloc(stride)
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? row[i - bpp] : 0
      const b = up[i]
      const c = i >= bpp ? up[i - bpp] : 0
      const p = a + b - c
      const pa = Math.abs(p - a),
        pb = Math.abs(p - b),
        pc = Math.abs(p - c)
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      row[i] = (row[i] + (f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? pr : 0)) & 255
    }
    rows.push(row)
  }
  return [...rows[y].subarray(x * bpp, x * bpp + 3)]
}

test("tabs that reopen past their time are reopened once, and no command runs beside the reopening", async () => {
  const h = home(
    { deadlineSeconds: 2 },
    { PAGEHAND_PARK_MS: "1500", PAGEHAND_SWEEP_MS: "300", PAGEHAND_REOPEN_MS: "1" },
  )
  try {
    const S = ["--session", "q"]
    // The page comes back in 7 s, and the reopening has 2.
    assert.equal((await h.run(...S, "open", s.url + "/again?ms=7000")).code, 0)
    let parked = false
    for (const end = Date.now() + 15000; Date.now() < end && !parked; await sleep(300))
      parked = /q \(parked/.test((await h.run("status")).out)
    assert.ok(parked, "parked")
    const from = Date.now()
    const first = await h.run(...S, "get", "url")
    assert.equal(first.code, 1, first.all)
    assert.match(first.err, /✗ Not run: the session's tabs did not reopen in 2 seconds/)
    // The next command waits for the same reopening, and does not start a tab of its own beside it.
    const second = await h.run(...S, "get", "url")
    assert.match(second.err, /✗ Not run: the session's tabs did not reopen in 2 seconds/, second.all)
    let url = ""
    for (const end = from + 20000; Date.now() < end && !url; await sleep(500)) {
      const r = await h.run(...S, "get", "url")
      if (!r.code) url = r.out.trim()
    }
    assert.equal(url, s.url + "/again?ms=7000")
    // One tab, loaded once since the park, and the tab numbers go on from where they were.
    assert.match((await h.run(...S, "get", "text", "#n")).out, /load 2/)
    const tabs = (await h.run(...S, "tab", "list")).out.trim().split("\n")
    assert.equal(tabs.length, 1, tabs.join(" | "))
  } finally {
    await h.end()
  }
})

test("a session whose set-up outlasts its first command's wait says so, and holds nothing after", async () => {
  const h = home({ idleMinutes: 0.05, waitSeconds: 3 }, { PAGEHAND_SWEEP_MS: "300" })
  try {
    await h.run("profiles", "add", "keep")
    const P = ["--profile", "keep", "--session", "b"]
    // Its page takes 8 s to come back once the browser has stopped idle and started again.
    assert.equal((await h.run(...P, "open", s.url + "/again?ms=8000")).code, 0)
    assert.ok(await stopped(h, "keep"), "the browser stopped by itself")
    const file = path.join(h.dir, "config.json")
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), idleMinutes: 10 }))
    const r = await h.run(...P, "get", "url")
    assert.equal(r.code, 3, r.all)
    assert.match(r.err, /✗ Not run: b's tab was still being set up after 3 s\. Try again\./)
    assert.doesNotMatch(r.all, /earlier command/)
    // Once the set-up ends the session is closed, as no command ever ran on it.
    let held = true
    for (const end = Date.now() + 15000; Date.now() < end && held; await sleep(400))
      held = /\bb \(/.test((await h.run("status")).out)
    assert.ok(!held, (await h.run("status")).out)
    assert.match(fs.readFileSync(path.join(h.dir, "run", "keep.log"), "utf8"), /b: closed, as its set-up outlasted/)
  } finally {
    await h.end()
  }
})

test("a screenshot as the first command on a parked tab waits for the restored page to paint", async () => {
  const h = home({}, { PAGEHAND_PARK_MS: "1500", PAGEHAND_SWEEP_MS: "300" })
  try {
    const S = ["--session", "q"]
    assert.equal((await h.run(...S, "open", s.url + "/paint")).code, 0)
    await h.run(...S, "eval", "new Promise((ok) => setTimeout(ok, 1800))")
    await h.run(...S, "eval", "scrollTo(0, 400)")
    let parked = false
    for (const end = Date.now() + 15000; Date.now() < end && !parked; await sleep(300))
      parked = /q \(parked/.test((await h.run("status")).out)
    assert.ok(parked, "parked")
    const file = path.join(h.dir, "late.png")
    const shot = await h.run(...S, "screenshot", file)
    assert.equal(shot.code, 0, shot.all)
    assert.deepEqual(
      pixel(fs.readFileSync(file), 10, 10),
      [0, 200, 0],
      "the shot caught the restore mid-paint: " + shot.all,
    )
    const after = await h.run(...S, "eval", "[Math.round(scrollY), sq.dataset.done].join()")
    assert.equal(after.out.trim(), '"400,1"', after.all)
    // A field typed into is not parked away: the tab stays open, so the value is still there for the next shot.
    await h.run(...S, "fill", "#q", "kept")
    await sleep(4000)
    assert.doesNotMatch((await h.run("status")).out, /q \(parked/, "a page with a typed field was parked")
    assert.equal((await h.run(...S, "screenshot", file)).code, 0)
    assert.equal((await h.run(...S, "eval", "q.value")).out.trim(), '"kept"')
  } finally {
    await h.end()
  }
})

test("an idle fresh session is parked, and its next command finds it as it was", async () => {
  const h = home({}, { PAGEHAND_PARK_MS: "1500", PAGEHAND_SWEEP_MS: "300" })
  const parked = async (name: string) => {
    for (const end = Date.now() + 15000; Date.now() < end; await sleep(300))
      if (new RegExp(`${name} \\(parked`).test((await h.run("status")).out)) return true
    return false
  }
  try {
    const S = ["--session", "p"]
    assert.equal((await h.run(...S, "open", s.url + "/form")).code, 0)
    await h.run(...S, "eval", "localStorage.x = 1; sessionStorage.y = 2; document.cookie = 'c=3'; scrollTo(0, 0)")
    const refs = (await h.run(...S, "snapshot", "-i")).out
    const greet = refs.match(/button "Greet" \[ref=(e\d+)\]/)![1]
    assert.ok(await parked("p"), "parked")
    // Cookies, both storages and the refs come back, and one line says so.
    const back = await h.run(...S, "eval", "[localStorage.x, sessionStorage.y, document.cookie].join()")
    assert.equal(back.out.trim().split("\n").at(-1), '"1,2,c=3"', back.all)
    assert.doesNotMatch(back.out, /Reopened/, "the notice is on stderr, so stdout is the value alone")
    assert.equal(back.out.trim(), '"1,2,c=3"', back.all)
    assert.match(
      back.err,
      /^↻ Reopened at .*\/form: this session sat idle \d+ s,.* Its 1 cookie came back, so a sign-in it had holds\.\n/,
      back.all,
    )
    assert.doesNotMatch(back.all, /reads differently/)
    assert.doesNotMatch((await h.run("status")).out, /p \(parked/)
    assert.ok(await parked("p"), "parked again")
    const click = await h.run(...S, "click", "@" + greet)
    assert.equal(click.code, 0, click.all)
    assert.doesNotMatch(click.all, /reads differently/)
    // A field typed into keeps the tab open.
    await h.run(...S, "fill", "#name", "Ann")
    await sleep(3500)
    assert.doesNotMatch((await h.run("status")).out, /p \(parked/)
    // A page that reopens with its buttons the other way round: the old ref never clicks the other button.
    await h.run(...S, "open", s.url + "/swap")
    await h.run(...S, "eval", "scrollTo(0, 1200)")
    const alpha = (await h.run(...S, "snapshot", "-i")).out.match(/button "Alpha" \[ref=(e\d+)\]/)![1]
    assert.ok(await parked("p"), "parked on swap")
    const wrong = await h.run(...S, "click", "@" + alpha)
    assert.match(wrong.all, /reads differently/, wrong.all)
    const n = await h.run(
      ...S,
      "eval",
      "[...document.querySelectorAll('button')].map(b => b.textContent + b.dataset.n).join() + ' ' + scrollY",
    )
    assert.doesNotMatch(n.out, /Beta1/, n.all)
    assert.match(n.out, / 1200/, n.all)
    // close drops a parked session without reopening it.
    assert.ok(await parked("p"), "parked before close")
    assert.match((await h.run(...S, "close")).out, /Closed p/)
  } finally {
    await h.end()
  }
})

test("a full fresh browser parks its longest-idle session to seat a new one", async () => {
  const h = home({ sessions: 2 }, { PAGEHAND_PARK_MS: "600000" })
  try {
    await h.run("--session", "a", "open", s.url + "/form")
    await h.run("--session", "b", "open", s.url + "/actions")
    await sleep(11000)
    const c = await h.run("--session", "c", "open", s.url + "/form")
    assert.equal(c.code, 0, c.all)
    assert.match((await h.run("status")).out, /a \(parked/)
    const a = await h.run("--session", "a", "get", "url")
    assert.match(a.out, /\/form\s*$/, a.all)
  } finally {
    await h.end()
  }
})
