import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { slug } from "../src/client.ts"
import { near } from "../src/config.ts"
import { secrets } from "../src/look.ts"
import { haul, press, pressAt } from "../src/human.ts"
import { hide, mask } from "../src/mask.ts"
import { rawId } from "../src/passkey.ts"
import { takeLock } from "../src/server.ts"
import { fit } from "../src/forms.ts"
import { nearVerb } from "../src/runlog.ts"
import { diffLines, isRef, parse, show } from "../src/snapshot.ts"
import { bare } from "../src/watch.ts"
import { codeFromNotes, pick, type Item } from "../src/vault.ts"
import { broken, warning } from "../src/warn.ts"

test("mask hides long values anywhere, short ones only as a field's value", () => {
  assert.equal(mask('typed "Secret-1" here, Secret-1', ["Secret-1"]), 'typed "••••" here, ••••')
  assert.equal(mask('a "b\\"c" d', ['b"c']), 'a "••••" d')
  assert.equal(mask('- textbox "Pin" [ref=e2]: ab\nabout', ["ab"]), '- textbox "Pin" [ref=e2]: ••••\nabout')
  assert.equal(mask("about", ["ab"]), "about")
  assert.equal(mask('+ textbox "Pin" [ref=e2]*: ab', ["ab"]), '+ textbox "Pin" [ref=e2]*: ••••')
  // An eval that returns JSON.stringify of the page's values: the password is escaped twice.
  assert.equal(mask(JSON.stringify(JSON.stringify(['pa"ss'])), ['pa"ss']), JSON.stringify(JSON.stringify(["••••"])))
})

test("a frame that does not answer holds an answer back only when its last read held a password field", async () => {
  // A chart that keeps its frame busy past 3 s, on a page with no password field, must not stop a read (5 Dec 2026).
  let said: { fields: number; values: string[] } = { fields: 0, values: [] },
    busy = false
  const frame = { evaluate: () => (busy ? new Promise(() => {}) : Promise.resolve(said)) }
  const page = { frames: () => [frame] } as any
  assert.deepEqual(await secrets(page), [])
  busy = true
  assert.deepEqual(await secrets(page), [])
  busy = false
  said = { fields: 1, values: ["Typed-Secret-1"] }
  assert.deepEqual(await secrets(page), ["Typed-Secret-1"])
  busy = true
  await assert.rejects(secrets(page), /did not answer in 3 seconds, so the answer is held back/)
})

test("hide scrubs secrets from errors", () => {
  assert.equal(hide("bad pw hunter22 for tester", ["hunter22", ""]), "bad pw [hidden] for tester")
})

test("parse keeps refs, roles and names, and -i keeps only what acts", () => {
  const raw = [
    "- generic [ref=f2e1]:",
    '  - heading "Form" [level=1] [ref=f2e2]',
    '  - textbox "Name" [ref=f2e3]',
    '  - button "Greet" [ref=f2e4] [cursor=pointer]',
    '  - link "Next" [ref=f2e5] [cursor=pointer]:',
    "    - /url: /form?next=1",
  ].join("\n")
  const items = parse(raw)
  assert.deepEqual(
    items.map((i) => i.ref),
    ["e1", "e2", "e3", "e4", "e5"],
  )
  assert.equal(show(items[1], false), '  - heading "Form" [level=1] [ref=e2]')
  assert.deepEqual(
    items.filter((i) => i.act).map((i) => show(i, true)),
    ['- textbox "Name" [ref=e3]', '- button "Greet" [ref=e4]', '- link "Next" [ref=e5] /url: /form?next=1'],
  )
  assert.deepEqual([items[2].role, items[2].name], ["textbox", "Name"])
  assert.deepEqual(parse('- button "Go" [ref=e2] [box=1,2,30,40]')[0].box, [1, 2, 30, 40])
  assert.ok(isRef("@e3") && isRef("e3") && isRef("f2e3") && !isRef("#e3"))
})

test("diffLines counts repeats", () => {
  assert.deepEqual(diffLines(["a", "b", "b"], ["b", "c"]), { added: ["c"], gone: ["a", "b"] })
})

test("fit picks one option, or says which tie", () => {
  assert.equal(fit(["Red", "Green", "Blue"], "green"), 1)
  assert.equal(fit(["He/him", "She/her"], "she"), 1)
  assert.equal(fit(["Red"], "blue"), -1)
  assert.throws(() => fit(["Apple pie", "Apple tart"], "apple"), /matches 2 options/)
})

test("a wrong verb gets the nearest, and addresses keep only their query's keys", () => {
  assert.equal(nearVerb("clik"), "click")
  assert.equal(nearVerb("find"), "snapshot -i, then click @eN")
  assert.equal(bare("https://a.test/p?token=abc&q=1&q=2"), "https://a.test/p?token&q")
})

test("warning sees 429s, check pages and warning words, not an article", () => {
  const w = (s: Partial<Parameters<typeof warning>[0]>) =>
    warning({ url: "https://a.test/", text: "", widget: false, ...s })
  assert.equal(w({ status: 429 }), "HTTP 429 (too many requests)")
  assert.match(w({ url: "https://a.test/challenge?x=1" }), /^a check page/)
  assert.equal(w({ url: "https://a.test/login/challenge" }), "")
  assert.match(w({ text: "We noticed unusual activity on your account." }), /unusual activity/)
  assert.equal(w({ widget: true }), "a challenge (a captcha)")
  assert.equal(w({ text: "Welcome" }), "")
})

test("near suggests names that share word starts", () => {
  assert.deepEqual(near("work-mail", ["mail", "work", "home"]), ["mail", "work"])
  assert.deepEqual(near("zz", ["mail"]), [])
})

test("pick finds an item by name or by the page's site", () => {
  const items: Item[] = [
    { id: "1", name: "Mail", uris: ["https://mail.example.com/login"] },
    { id: "2", name: "Shop", uris: ["https://www.shop.example.org"] },
    { id: "3", name: "Shop two", uris: ["https://shop.example.org"] },
  ]
  assert.equal((pick(items, "mail", "", "signin") as Item).id, "1")
  assert.equal((pick(items, undefined, "https://mail.example.com/x", "signin") as Item).id, "1")
  assert.match(pick(items, undefined, "https://shop.example.org/", "signin") as string, /2 vault items match/)
  assert.match(pick(items, "Nope", "", "signin") as string, /no vault item named "Nope"/)
  assert.match(pick(items, undefined, "about:blank", "signin") as string, /open the page first/)
})

test("slug makes a profile name of an item name", () => {
  assert.equal(slug("ORCID name"), "orcid-name")
  assert.equal(slug("  Mail (work)  "), "mail-work")
})

test("rawId reads Bitwarden's credential ids", () => {
  assert.equal(rawId("00112233-4455-6677-8899-aabbccddeeff")!.toString("hex"), "00112233445566778899aabbccddeeff")
  assert.equal(rawId("b64.AQID")!.toString("hex"), "010203")
  assert.equal(rawId("nope"), null)
})

test("the start lock is taken once, and a stale one is taken over", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-lock-"))
  const lock = path.join(dir, "x.lock")
  try {
    assert.equal(takeLock(lock), true)
    assert.equal(takeLock(lock), false, "this process holds it, and is alive")
    fs.writeFileSync(lock, "999999999")
    assert.equal(takeLock(lock), true, "a dead pid's lock is stale")
    assert.equal(fs.readFileSync(lock, "utf8"), String(process.pid))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// A page and a thing on it that record what the mouse did, for the motion helpers.
function fakePage() {
  const did: string[] = []
  const page = {
    viewportSize: () => ({ width: 1000, height: 800 }),
    mouse: {
      move: async (x: number, y: number) => void did.push(`move ${Math.round(x)},${Math.round(y)}`),
      down: async () => void did.push("down"),
      up: async () => void did.push("up"),
      wheel: async () => void did.push("wheel"),
    },
  }
  const el = {
    page: () => page,
    waitFor: async () => {},
    boundingBox: async () => ({ x: 100, y: 300, width: 50, height: 20 }),
    click: async () => void did.push("click"),
  }
  return { did, page, el }
}

test("haul presses at the start, eases out to the end, and lets go there", async () => {
  const { did, page } = fakePage()
  const s: { mouse?: { x: number; y: number } } = {}
  await haul(s, page as never, { x: 10, y: 20 }, { x: 310, y: 20 })
  const down = did.indexOf("down")
  assert.equal(did[down - 1], "move 10,20")
  assert.equal(did.at(-1), "up")
  assert.equal(did.at(-2), "move 310,20")
  assert.equal(did.slice(down + 1, -1).length, 28)
  assert.deepEqual(s.mouse, { x: 310, y: 20 })
})

test("press goes by a path of your own when given one", async () => {
  const { did, el } = fakePage()
  const s = { mouse: { x: 5, y: 5 } }
  const went: unknown[] = []
  await press(s, el as never, { timeout: 1000 }, async (_p, from, to, width) => {
    went.push({ from, width })
    return { x: to.x, y: to.y }
  })
  assert.deepEqual(went, [{ from: { x: 5, y: 5 }, width: 50 }])
  assert.deepEqual(did, ["click"])
  assert.ok(s.mouse.x > 100 && s.mouse.x < 150 && s.mouse.y > 300 && s.mouse.y < 320, JSON.stringify(s.mouse))
})

test("an add-on's own mouse moves take the place of pagehand's, wherever a command moves the mouse", async () => {
  const { use } = await import("../src/addon.ts")
  const { did, page, el } = fakePage()
  const went: string[] = []
  use({
    human: {
      glide: async (s, _p, x, y) => {
        went.push(`glide ${Math.round(x)},${Math.round(y)}`)
        s.mouse = { x, y }
      },
    },
  })
  try {
    const s: { mouse?: { x: number; y: number } } = { mouse: { x: 5, y: 5 } }
    await press(s, el as never, { timeout: 1000 })
    assert.equal(went.length, 1, "press reaches the thing by the add-on's glide")
    assert.deepEqual(did, ["click"], "and pagehand's own glide moved nothing")
    assert.ok(s.mouse!.x > 100 && s.mouse!.x < 150, JSON.stringify(s.mouse))
    use({ human: { pressAt: async (_s, _p, x, y) => void went.push(`pressAt ${x},${y}`) } })
    await pressAt(s, page as never, 40, 50)
    assert.equal(went.at(-1), "pressAt 40,50")
    assert.deepEqual(did, ["click"])
  } finally {
    use({ human: undefined })
  }
  // With no add-on, pagehand's own run again.
  const s: { mouse?: { x: number; y: number } } = { mouse: { x: 5, y: 5 } }
  await pressAt(s, { ...page, mouse: { ...page.mouse, click: async () => void did.push("click at") } } as never, 40, 50)
  assert.equal(did.at(-1), "click at")
  assert.ok(did.includes("move 40,50"), did.join(" "))
})

test("the run log names an add-on's verbs and other names, and classes its wording", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pagehand-runlog-"))
  try {
    const code = `
      const { use } = await import("./src/addon.ts")
      use({ commands: { mine: async () => "" } })
      const { note } = await import("./src/runlog.ts")
      const t = Date.now()
      note("p", "s", "navigate", 0, t, "")
      note("p", "s", "mine", 0, t, "")
      note("p", "s", "nonsense", 1, t, "")
      note("p.remote", "s", "open", 3, t, "✗ 6 sessions are on the work browser, the most it holds")
      note("p", "s", "click", 0, t, "✓ clicked\\n  → alert hi")
      note("p", "s", "snapshot", 0, t - 900, "é".repeat(100), "", { start: 850, mem: 312 })
      const fs = await import("node:fs")
      const path = await import("node:path")
      const { RUNS } = await import("./src/config.ts")
      // A line from before the measures still counts.
      fs.appendFileSync(path.join(RUNS, fs.readdirSync(RUNS)[0]), "10:00:00 p s snapshot 0 40 -\\n")
      const { stats } = await import("./src/runlog.ts")
      console.log(stats(1))`
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, PAGEHAND_HOME: dir },
      encoding: "utf8",
    })
    assert.equal(r.status, 0, r.stderr)
    const [f] = fs.readdirSync(path.join(dir, "runs"))
    const rows = fs
      .readFileSync(path.join(dir, "runs", f), "utf8")
      .trim()
      .split("\n")
      .map((l) => l.split(" "))
    assert.deepEqual(
      rows.map((r) => [r[1], r[3], r[6]]),
      [
        ["p", "navigate", "-"],
        ["p", "mine", "-"],
        ["p", "unknown", "-"],
        ["p.remote", "open", "full"],
        ["p", "click", "dialog"],
        ["p", "snapshot", "-"],
        ["p", "snapshot", "-"],
      ],
    )
    // Each line says its answer's bytes; one that waited for the browser's start says how long, and the memory held.
    assert.equal(rows[4].slice(7).join(" "), "out=26")
    assert.equal(rows[5].slice(7).join(" "), "out=200 start=850 mem=312")
    assert.ok(Number(rows[5][5]) >= 900)
    assert.match(r.stdout, /Last 1 days: 7 commands, 2 failed/)
    assert.match(r.stdout, / {2}snapshot 2, 0 failed, \d+ ms, 200 bytes/)
    assert.match(r.stdout, /Answers: \d+ bytes in 6 commands\./)
    assert.match(r.stdout, /Starts: 1 commands waited for the browser, middle 850 ms, most 850 ms\./)
    assert.match(r.stdout, /Memory: middle 312 MB, most 312 MB\./)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a TOTP in notes uses the standard vector and ignores lines without one", () => {
  assert.equal(
    codeFromNotes("first line\notpauth://totp/Test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8", 59000),
    "94287082",
  )
  assert.equal(codeFromNotes("no authenticator here"), "")
  assert.equal(codeFromNotes("otpauth://totp/Test?secret=not-base32!"), "")
})

test("broken names an app's error or not-found state, and leaves a real page alone", () => {
  assert.equal(broken({ code: 404, title: "Clients", h1: "" }), "HTTP 404")
  assert.match(broken({ code: 200, title: "Clients", h1: "We can't find that client" }), /heading says/)
  assert.match(broken({ title: "Something went wrong", h1: "" }), /title says/)
  assert.match(broken({ title: "App", h1: "Loans not found" }), /heading/)
  for (const h1 of ["Loans", "Error rates by month", "Find a client", "Clients"])
    assert.equal(broken({ code: 200, title: "App", h1 }), "", h1)
  for (const h1 of ["Error", "Error 500", "An error occurred", "Server error", "Page doesn't exist"])
    assert.notEqual(broken({ title: "App", h1 }), "", h1)
})
