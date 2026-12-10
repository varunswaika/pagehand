// Every command ends within its time: an add-on's hook that never answers, a wait behind the session's own earlier
// command, a wait in line, and a server that goes silent. None of them holds the commands after it.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, test } from "node:test"
import { ask } from "../src/client.ts"
import { CLI, home, type Home } from "./helpers.ts"
import { site, type Site } from "./site.ts"

const LAUNCHER = fileURLToPath(new URL("./launcher.ts", import.meta.url))
let s: Site
before(async () => {
  s = await site()
})
after(() => s.close())

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const hooks = (h: Home, plan: object) => fs.writeFileSync(path.join(h.dir, "hooks.json"), JSON.stringify(plan))
/** Starts a server with the test add-on; the helper's end stops it by its lock. */
async function serve(h: Home, profile = "fresh") {
  if (profile !== "fresh") await h.run("profiles", "add", profile)
  fs.mkdirSync(path.join(h.dir, "run"), { recursive: true })
  const log = fs.openSync(path.join(h.dir, "run", profile + ".log"), "a")
  spawn(process.execPath, [LAUNCHER, "__serve", profile], {
    env: h.env,
    cwd: h.dir,
    stdio: ["ignore", log, log],
    detached: true,
  }).unref()
  fs.closeSync(log)
  for (const end = Date.now() + 30000; Date.now() < end; await sleep(200))
    if ((await h.run("status")).out.includes(profile + ":")) return
  throw new Error("the test server did not start")
}
/** A command's answer and how long it took. */
async function timed(h: Home, ...args: string[]) {
  const from = Date.now()
  const r = await h.run(...args)
  return { ...r, ms: Date.now() - from }
}

test("a hook that never answers ends at the deadline, and the next command runs", async () => {
  const h = home({ deadlineSeconds: 3, waitSeconds: 20 })
  try {
    await serve(h)
    assert.equal((await h.run("open", s.url + "/form")).code, 0)
    // After the command: its answer is given with its own exit code, and a line says the check was dropped.
    hooks(h, { on: "click", after: "hang" })
    const click = await timed(h, "click", "text=Greet")
    assert.ok(click.ms < 6000, `took ${click.ms} ms`)
    assert.equal(click.code, 0, click.all)
    assert.match(click.out, /✓ clicked text=Greet/)
    assert.match(click.out, /check after the command gave no answer in 3 seconds, so it was dropped/)
    // The next command pays at most the 5 s it gives the dropped work to end.
    const next = await timed(h, "get", "text", "#out")
    assert.equal(next.out.trim(), "Hello,", next.all)
    assert.ok(next.ms < 7000, `took ${next.ms} ms`)
    assert.ok((await timed(h, "get", "title")).ms < 2000)
    // Before the command: it is not run, and says so with exit 1.
    hooks(h, { on: "fill", before: "hang" })
    const fill = await timed(h, "fill", "#name", "Ann")
    assert.ok(fill.ms < 6000, `took ${fill.ms} ms`)
    assert.equal(fill.code, 1, fill.all)
    assert.match(fill.err, /✗ Not run: the check before the command gave no answer in 3 seconds/)
    assert.equal((await h.run("eval", "document.getElementById('name').value")).out.trim(), '""')
    // A hook with real work asks for more time and gets it.
    hooks(h, { on: "click", after: 4500, more: 10000 })
    const long = await timed(h, "click", "text=Greet")
    assert.equal(long.code, 0, long.all)
    assert.doesNotMatch(long.all, /dropped/)
    assert.ok(long.ms > 4500 && long.ms < 9000, `took ${long.ms} ms`)
    assert.match(
      fs.readFileSync(path.join(h.dir, "run", "fresh.log"), "utf8"),
      /no answer from the add-on's check after it/,
    )
  } finally {
    await h.end()
  }
})

test("an add-on's last look at an answer has its own time, more when it asks, and never runs beside the next command", async () => {
  const h = home({ deadlineSeconds: 3, waitSeconds: 4 })
  try {
    await serve(h)
    assert.equal((await h.run("open", s.url + "/form")).code, 0)
    // With real work it asks for more time and gets it.
    hooks(h, { on: "title", answered: 4500, moreLast: 10000 })
    const long = await timed(h, "title")
    assert.equal(long.out.trim(), "Form", long.all)
    assert.ok(long.ms > 4500 && long.ms < 9000, `took ${long.ms} ms`)
    const logged = () => fs.readFileSync(path.join(h.dir, "run", "fresh.log"), "utf8")
    assert.doesNotMatch(logged(), /last look at the answer gave none/)
    // One that never answers: the answer goes without it at the deadline.
    hooks(h, { on: "title", answered: "hang" })
    const title = await timed(h, "title")
    assert.equal(title.out.trim(), "Form", title.all)
    assert.ok(title.ms > 2500 && title.ms < 5000, `took ${title.ms} ms`)
    assert.match(logged(), /last look at the answer gave none/)
    // It is still going, so the session's next command waits its waiting time and is not run beside it.
    const next = await timed(h, "eval", "document.title = 'Ran'")
    assert.equal(next.code, 3, next.all)
    assert.match(next.err, /✗ Not run: \S+ earlier command was still running after \d+ s/)
    assert.ok(next.ms > 3500 && next.ms < 7000, `took ${next.ms} ms`)
    // Another session is not held, and close ends the held one.
    hooks(h, {})
    assert.equal((await h.run("--session", "o", "open", s.url + "/form")).code, 0)
    assert.match((await h.run("close")).out, /✓ Closed/)
    assert.equal((await h.run("open", s.url + "/form")).code, 0)
    assert.equal((await h.run("title")).out.trim(), "Form")
  } finally {
    await h.end()
  }
})

test("a command waits for the session's earlier one no longer than the waiting time, and then does not run", async () => {
  const h = home({ deadlineSeconds: 6, waitSeconds: 2 })
  try {
    assert.equal((await h.run("open", s.url + "/form")).code, 0)
    const slow = timed(h, "eval", "new Promise(() => {})")
    await sleep(500)
    const second = await timed(h, "eval", "document.title = 'ran'")
    assert.equal(second.code, 3, second.all)
    assert.match(second.err, /✗ Not run: default's earlier command was still running after 2 s\. Try again\./)
    assert.ok(second.ms < 3500, `took ${second.ms} ms`)
    // A client that leaves while its command waits: the command does not run either.
    const gone = spawn(process.execPath, [CLI, "eval", "document.title = 'left'"], {
      env: h.env,
      cwd: h.dir,
      stdio: "ignore",
    })
    await sleep(700)
    gone.kill()
    const first = await slow
    assert.equal(first.code, 1)
    assert.match(first.err, /No answer in 6 seconds, so the command was dropped/)
    assert.ok(first.ms < 9000, `took ${first.ms} ms`)
    assert.equal((await h.run("get", "title")).out.trim(), "Form")
    const log = fs.readFileSync(path.join(h.dir, "run", "fresh.log"), "utf8")
    assert.match(log, /default eval: not run, its client had left/)
  } finally {
    await h.end()
  }
})

test("on a one-driver profile a holder whose hook never answers cannot hold the line past the waiting time", async () => {
  const h = home({ deadlineSeconds: 3, waitSeconds: 5 })
  try {
    hooks(h, { solo: true, on: "click", after: "hang" })
    await serve(h, "one")
    const A = ["--profile", "one", "--session", "a"],
      B = ["--profile", "one", "--session", "b"]
    assert.equal((await h.run(...A, "open", s.url + "/form")).code, 0)
    const click = timed(h, ...A, "click", "text=Greet")
    await sleep(300)
    // b waits its turn, and is told at the waiting time: a holds the profile until it closes.
    const b = await timed(h, ...B, "get", "title")
    assert.equal(b.code, 3, b.all)
    assert.match(b.err, /a is driving one, and b waited 5 s in line/)
    assert.ok(b.ms < 7000, `took ${b.ms} ms`)
    const a = await click
    assert.equal(a.code, 0, a.all)
    assert.ok(a.ms < 6000, `took ${a.ms} ms`)
    // a closes though its hook still hangs, and b drives at once.
    const close = await timed(h, ...A, "close")
    assert.equal(close.code, 0, close.all)
    assert.ok(close.ms < 5000, `took ${close.ms} ms`)
    const b2 = await timed(h, ...B, "open", s.url + "/form")
    assert.equal(b2.code, 0, b2.all)
    assert.ok(b2.ms < 8000, `took ${b2.ms} ms`)
  } finally {
    await h.end()
  }
})

test("time in line is not taken from the session's own set-up", async () => {
  const h = home({ idleMinutes: 0.05, waitSeconds: 6 }, { PAGEHAND_SWEEP_MS: "300" })
  try {
    hooks(h, { solo: true })
    await serve(h, "p")
    const on = (name: string, ...args: string[]) => h.run("--profile", "p", "--session", name, ...args)
    // b's page takes 4 s to come back once the browser has stopped idle and started again.
    assert.equal((await on("b", "open", s.url + "/again?ms=4000")).code, 0)
    const lock = path.join(h.dir, "run", "p.lock")
    for (const end = Date.now() + 20000; Date.now() < end && fs.existsSync(lock);) await sleep(200)
    assert.ok(!fs.existsSync(lock), "the browser stopped by itself")
    const file = path.join(h.dir, "config.json")
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), idleMinutes: 10 }))
    await serve(h, "p")
    assert.equal((await on("c", "open", s.url + "/form")).code, 0)
    // b waits 4 s of its 6 in line, then its tab takes 4 s more.
    const from = Date.now()
    const b = on("b", "get", "url")
    await sleep(4000)
    assert.match((await on("c", "close")).out, /✓ Closed c/)
    const r = await b
    assert.equal(r.code, 0, r.all)
    assert.match(r.all, /Waited \d+ s for c/)
    assert.equal(r.out.trim().split("\n").pop(), s.url + "/again?ms=4000")
    assert.ok(Date.now() - from > 6500, `took ${Date.now() - from} ms`)
  } finally {
    await h.end()
  }
})

test("a server that shows it is alive and then goes silent is given up on; one that was stopping is asked again", async () => {
  const h = home()
  const sock = path.join(h.dir, "silent.sock")
  // It writes the sign of life once, then nothing.
  const mute = net.createServer((c) => c.on("data", () => c.write(" ")))
  await new Promise<void>((ok) => mute.listen(sock, ok))
  try {
    const from = Date.now()
    await assert.rejects(ask(sock, { session: "x", args: ["title"], cwd: "/" }, 0, 1000), { code: "SILENT" })
    assert.ok(Date.now() - from < 3000)
    // A server with no sign of life at all (an older one) is waited for as before.
    const old = net.createServer((c) => c.on("data", () => setTimeout(() => c.end('{"code":0,"out":"late"}'), 1500)))
    const oldSock = path.join(h.dir, "old.sock")
    await new Promise<void>((ok) => old.listen(oldSock, ok))
    assert.equal((await ask(oldSock, { session: "x", args: ["title"], cwd: "/" }, 0, 500)).out, "late")
    old.close()
    // Signs of life before the answer do not spoil it.
    const live = net.createServer((c) =>
      c.on("data", () => {
        c.write(" ")
        setTimeout(() => c.write(" "), 300)
        setTimeout(() => c.end('{"code":0,"out":"ok"}'), 600)
      }),
    )
    const liveSock = path.join(h.dir, "live.sock")
    await new Promise<void>((ok) => live.listen(liveSock, ok))
    assert.equal((await ask(liveSock, { session: "x", args: ["title"], cwd: "/" }, 0, 1000)).out, "ok")
    live.close()
    // A server that was stopping ran nothing and says so: the client starts the next one and asks it.
    fs.mkdirSync(path.join(h.dir, "run"), { recursive: true })
    const going = net.createServer((c) =>
      c.on("data", () => {
        c.end('{"code":1,"out":"stopping","again":true}')
        going.close()
      }),
    )
    await new Promise<void>((ok) => going.listen(path.join(h.dir, "run", "fresh.sock"), ok))
    const r = await h.run("open", s.url + "/form")
    assert.equal(r.code, 0, r.all)
    assert.match(r.out, /✓ Form/)
  } finally {
    mute.close()
    await h.end()
  }
})

test("a real server writes a sign of life while a command runs", async () => {
  const h = home({}, { PAGEHAND_BEAT_MS: "300" })
  try {
    assert.equal((await h.run("open", s.url + "/form")).code, 0)
    const c = net.connect(path.join(h.dir, "run", "fresh.sock"))
    let data = ""
    c.on("data", (d) => (data += d))
    c.write(JSON.stringify({ session: "default", args: ["wait", "1500"], cwd: "/" }) + "\n")
    await new Promise((ok) => c.on("end", ok))
    assert.match(data, /^ {3,}\{/, JSON.stringify(data))
    assert.equal(JSON.parse(data).code, 0)
  } finally {
    await h.end()
  }
})
