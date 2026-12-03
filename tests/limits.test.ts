// One driver per profile, with a waiting line; idle stop; the memory limit.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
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

test("a profile has one driver; the next waits in line, and a third gives up", async () => {
  const h = home({ waitSeconds: 4 })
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
  const h = home({ waitSeconds: 20 })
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
  const h = home({ waitSeconds: 20, abandonMinutes: 0.05 })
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
  const h = home({ waitSeconds: 20, abandonMinutes: 0.05 })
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
    assert.deepEqual(JSON.parse(fs.readFileSync(released, "utf8")), { a: "b" })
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
