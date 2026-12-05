// Page commands on the fake site: snapshot, click and fill by @ref, masking, and warnings that stop a session.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, before, test } from "node:test"
import { home, type Home } from "./helpers.ts"
import { site, type Site } from "./site.ts"

let h: Home, s: Site
before(async () => {
  s = await site()
  h = home()
})
after(async () => {
  await h.end()
  await s.close()
})

const refOf = (snap: string, line: RegExp) => {
  const m = snap
    .split("\n")
    .find((l) => line.test(l))
    ?.match(/\[ref=(e\d+)\]/)
  assert.ok(m, `no ${line} in:\n${snap}`)
  return "@" + m[1]
}

test("open, snapshot -i, fill and click by ref, read text", async () => {
  const opened = await h.run("open", s.url + "/form")
  assert.equal(opened.code, 0, opened.all)
  assert.match(opened.out, /^✓ Form/)
  const snap = await h.run("snapshot", "-i")
  assert.equal(snap.code, 0, snap.all)
  assert.equal(snap.out.split("\n").filter(Boolean).length, 3, snap.out)
  assert.equal((await h.run("fill", refOf(snap.out, /textbox "Name"/), "Ada")).code, 0)
  assert.equal((await h.run("click", refOf(snap.out, /button "Greet"/))).code, 0)
  assert.equal((await h.run("get", "text", "#out")).out.trim(), "Hello, Ada")
  const stale = await h.run("click", "@e99")
  assert.equal(stale.code, 1)
  assert.match(stale.err, /Unknown ref: e99/)
  const shot = await h.run("screenshot", "form.png")
  assert.match(shot.out, /Screenshot saved to .*form\.png/)
})

test("--human types and clicks at a person's pace", async () => {
  await h.run("--session", "slow", "open", s.url + "/form")
  assert.equal((await h.run("--session", "slow", "--human", "fill", "#name", "Bo")).code, 0)
  assert.equal((await h.run("--session", "slow", "--human", "click", "text=Greet")).code, 0)
  assert.equal((await h.run("--session", "slow", "get", "text", "#out")).out.trim(), "Hello, Bo")
  await h.run("--session", "slow", "close")
})

test("sessions on the fresh browser have their own tabs", async () => {
  await h.run("--session", "other", "open", s.url.replace("http://", "") + "/home") // a bare address on this machine gets http
  assert.match((await h.run("--session", "other", "get", "title")).out, /Not signed in/)
  assert.match((await h.run("get", "title")).out, /Form/)
  await h.run("--session", "other", "close")
})

test("password and code fields read •••• in every answer", async () => {
  const S = "--session",
    m = "mask"
  assert.equal((await h.run(S, m, "open", s.url + "/fields")).code, 0)
  // Each action reads its field back: a secret one by its length alone.
  const filled = await h.run(S, m, "fill", "input[name=pw]", "Typed-Secret-1!")
  assert.match(filled.out, /reads set, 15 characters/, filled.all)
  const said = [
    filled,
    await h.run(S, m, "fill", "input[name=otp]", "482913"),
    await h.run(S, m, "fill", "input[name=short]", "ab"),
    await h.run(S, m, "type", "input[name=short]", "ab"),
    await h.run(S, m, "fill-form", '{"Short": "ab", "Code": "482913"}'),
    await h.run(S, m, "snapshot"),
    await h.run(S, m, "get", "text", "body"),
    await h.run(S, m, "eval", "document.querySelector('input[name=pw]').value"),
    await h.run(S, m, "eval", "JSON.stringify([...document.querySelectorAll('input')].map((e) => e.value))"),
    await h.run(S, m, "eval", "document.querySelector('iframe').contentDocument.querySelector('input').value"),
    await h.run(S, m, "eval", "host.shadowRoot.querySelector('input').value"),
    await h.run(S, m, "eval", "(() => { throw new Error('saw ' + document.querySelector('input[name=pw]').value) })()"),
  ]
    .map((r) => r.all)
    .join("\n")
  for (const secret of ["Typed-Secret-1!", "482913", "Framed-Secret-77", "Shadow-Secret-55", '"ab"'])
    assert.ok(!said.includes(secret), `${secret} came out:\n${said}`)
  // A field the page shows as text after it held a password stays a secret, in the snapshot and in what changed.
  const shown = [
    await h.run(S, m, "click", "text=Show password"),
    await h.run(S, m, "fill", "input[name=pw]", "Typed-Secret-1!"),
    await h.run(S, m, "type", "input[name=pw]", "!"),
    await h.run(S, m, "snapshot"),
    await h.run(S, m, "get", "value", "input[name=pw]"),
    await h.run(S, m, "eval", "document.querySelector('input[name=pw]').type"),
    await h.run(S, m, "eval", "JSON.stringify(JSON.stringify(document.querySelector('input[name=pw]').value))"),
  ]
    .map((r) => r.all)
    .join("\n")
  assert.match(shown, /"text"/, "the page did not show the password")
  for (const secret of ["Typed-Secret-1!", "Typed-Secret-1!!"])
    assert.ok(!shown.includes(secret), `the shown password came out:\n${shown}`)
  assert.match(said, /Password" [^\n]*: ••••/)
  assert.match(said, /Short" [^\n]*: ••••/)
  assert.ok(said.includes("person@example.test") && said.includes("plain words"), "plain fields read as they are")
  await h.run(S, m, "close")
})

test("open and screenshot say the page's status and heading, and warn of an error page", async () => {
  const S = ["--session", "about"]
  const ok = await h.run(...S, "open", s.url + "/form")
  assert.match(ok.out, /\n {2}HTTP 200 · h1 "Form"\n?$/, ok.all)
  assert.doesNotMatch(ok.all, /⚠/)
  const gone = await h.run(...S, "open", s.url + "/gone")
  assert.equal(gone.code, 0, gone.all)
  assert.match(
    gone.out,
    /HTTP 404 · h1 "We can't find that client"\n⚠ This looks like an error page, not the page itself: HTTP 404/,
  )
  const oops = await h.run(...S, "open", s.url + "/oops")
  assert.match(
    oops.out,
    /HTTP 200 · h1 "Something went wrong"\n⚠ This looks like an error page[^\n]*heading says "Something went wrong"/,
  )
  const shot = await h.run(...S, "screenshot", "oops.png")
  assert.match(
    shot.out,
    /✓ Screenshot saved to .*oops\.png\n {2}"Something went wrong" at .*\/oops · HTTP 200 · h1 "Something went wrong"\n⚠/,
    shot.all,
  )
  await h.run(...S, "close")
})

test("a screenshot waits for the page to be still; --widths takes one at each width", async () => {
  const S = ["--session", "still"]
  await h.run(...S, "open", s.url + "/lazy")
  const shot = await h.run(...S, "screenshot", "lazy.png", "--full")
  assert.equal(shot.code, 0, shot.all)
  assert.equal(
    (await h.run(...S, "eval", "chart.dataset.done")).out.trim(),
    '"1"',
    "the shot did not wait for the chart",
  )
  assert.doesNotMatch(shot.all, /not still/)
  await h.run(...S, "set", "viewport", "1000", "700")
  const both = await h.run(...S, "screenshot", "w.png", "--widths", "1440,390")
  assert.equal(both.code, 0, both.all)
  const files = [...both.out.matchAll(/✓ (\d+)x(\d+): (\S+\.png)/g)]
  assert.deepEqual(
    files.map((m) => m[1] + "x" + m[2]),
    ["1440x900", "390x844"],
    both.all,
  )
  for (const m of files) assert.equal(fs.readFileSync(m[3]).readUInt32BE(16), Number(m[1]))
  assert.equal((await h.run(...S, "eval", "innerWidth")).out.trim(), "1000", "the view was not put back")
  const bad = await h.run(...S, "screenshot", "w.png", "--widths", "wide")
  assert.equal(bad.code, 1)
  await h.run(...S, "close")
})

test("on a form that redraws on change, a field is committed before the next field or button", async () => {
  const S = ["--session", "redraw"]
  await h.run(...S, "open", s.url + "/redraw")
  const i = (await h.run(...S, "snapshot", "-i")).out
  const ref = (name: string) => "@" + (i.match(new RegExp(`${name}[^\\n]*\\[ref=(e\\d+)\\]`)) || [])[1]
  const [n, c, save] = [ref('textbox "Name"'), ref('textbox "City"'), ref('button "Save"')]
  assert.equal((await h.run(...S, "fill", n, "Sam Lee")).code, 0)
  const city = await h.run(...S, "fill", c, "Fremantle")
  assert.equal(city.code, 0, city.all)
  assert.equal((await h.run(...S, "click", save)).code, 0)
  assert.equal((await h.run(...S, "get", "text", "#out")).out.trim(), "Sam Lee / Fremantle")
  await h.run(...S, "close")
})

test("snapshot -i says which row a repeated button is in; upload reads back the file it gave", async () => {
  const S = ["--session", "rows"]
  await h.run(...S, "open", s.url + "/rows")
  const i = (await h.run(...S, "snapshot", "-i")).out
  assert.match(i, /button "Delete" \[ref=e\d+\] \(in "Old invoice"\)/, i)
  const f = path.join(os.tmpdir(), `pagehand-receipt-${process.pid}.txt`)
  fs.writeFileSync(f, "receipt")
  const up = await h.run(...S, "upload", "#file", f)
  fs.unlinkSync(f)
  assert.equal(up.code, 0, up.all)
  assert.match(up.out, new RegExp(`: it holds ${path.basename(f)}`), up.out)
  assert.doesNotMatch(up.out, /no change/)
  await h.run(...S, "close")
})

for (const [path, what] of [
  ["/429", /HTTP 429/],
  ["/challenge", /a check page/],
  ["/unusual", /unusual activity/],
] as const)
  test(`a warning stops the session: ${path}`, async () => {
    const S = ["--session", "warn" + path.slice(1)]
    const r = await h.run(...S, "open", s.url + path)
    assert.equal(r.code, 5, r.all)
    assert.match(r.out, /⚠/)
    assert.match(r.out, what)
    const act = await h.run(...S, "click", "h1")
    assert.equal(act.code, 5)
    assert.match(act.out, /Stopped/)
    assert.equal((await h.run(...S, "get", "url")).code, 0, "reading still works")
    assert.equal((await h.run(...S, "close")).code, 0)
    assert.equal((await h.run(...S, "open", s.url + "/form")).code, 0, "after close, a new session starts clean")
    await h.run(...S, "close")
  })

test("warning words in a long article, or in a hidden alert, are not a warning", async () => {
  const r = await h.run("--session", "read", "open", s.url + "/article")
  assert.equal(r.code, 0, r.all)
  const hidden = await h.run("--session", "read", "open", s.url + "/hidden-alert")
  assert.equal(hidden.code, 0, hidden.all)
  await h.run("--session", "read", "close")
})

test("status lists the browser; close stops it", async () => {
  assert.match((await h.run("status")).out, /^fresh: \d+ MB, sessions default/)
  const r = await h.run("close")
  assert.match(r.out, /stopped the fresh browser/)
  assert.match((await h.run("status")).out, /No browser is running/)
})

test("a bare address on this machine gets http, any other https", async () => {
  const bare = s.url.replace(/^http:\/\//, "")
  const r = await h.run("open", bare + "/form")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, new RegExp(`^  ${s.url}/form$`, "m"))
  const ip = await h.run("open", bare.replace("localhost", "127.0.0.1") + "/form")
  assert.equal(ip.code, 0, ip.all)
  assert.match(ip.out, /^ {2}http:\/\/127\.0\.0\.1:\d+\/form$/m)
})
