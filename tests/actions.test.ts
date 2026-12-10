// What each action answers with on the fake site: the field read back, the lines that changed, a dialog, a new tab, a
// download; refs the page redrew; select on a custom dropdown; dialog; snapshot --diff; the get verbs; fill-form;
// network and errors; the labelled screenshot; a click at a point; and the run log.
import assert from "node:assert/strict"
import fs from "node:fs"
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

const refOf = (snap: string, line: string) => {
  const m = snap
    .split("\n")
    .find((l) => l.includes(line))
    ?.match(/\[ref=(f?\d*e\d+)\]/)
  assert.ok(m, `no ${line} in:\n${snap}`)
  return "@" + m[1]
}
const out = async (...args: string[]) => (await h.run(...args)).all

test("an action answers with what came of it, and a redrawn ref is found again", async () => {
  assert.match(await out("open", s.url + "/actions"), /^✓ Actions/)
  const snap = (await h.run("snapshot", "-i")).out
  const bio = refOf(snap, 'textbox "Bio"'),
    save = refOf(snap, 'button "Save"'),
    del = refOf(snap, 'button "Delete"')
  assert.match(await out("fill", bio, "new bio"), /reads "new bio"/)
  const saved = await out("click", save)
  assert.match(saved, /page changed:/)
  assert.match(saved, /now reads "old bio", not the "new bio"/)
  assert.match(await out("fill", bio, "again"), /was redrawn; found it again/)
  await h.run("eval", "document.querySelector('#del').remove()")
  const began = Date.now()
  assert.match(await out("click", del), new RegExp(`${del.slice(1)} is gone`))
  assert.ok(Date.now() - began < 5000, "a gone ref fails at once")
})

test("select, check and fill-form read the fields back", async () => {
  await h.run("open", s.url + "/actions")
  const cb = refOf((await h.run("snapshot", "-i")).out, "combobox")
  assert.match(await out("select", cb, "they"), /chose "they\/them"/)
  assert.match(await out("select", "#col", "blue"), /chose "Blue"/)
  assert.match(await out("select", "#col", "nope"), /No option "nope"\. Options: Red, Blue \(2\)/)
  const began = Date.now()
  const named = await out("select", "Colour", "red")
  assert.match(named, /chose "Red"/, "plain words name a field by its label")
  assert.match(named, /found "Colour" by its label or name/)
  assert.ok(Date.now() - began < 5000, "with no wait for a CSS match first")
  assert.match(await out("check", "#agree"), /reads checked/)
  await h.run("fill", "#email", "first@b.test")
  const filled = await out("fill-form", '{"Email": "a@b.test", "Colour": "Red", "Agree": false, "Pin": "Pin-Secret-4"}')
  assert.match(filled, /✓ filled 4 fields \(not submitted\)/)
  assert.match(filled, /Email: "a@b.test"/)
  assert.ok(!filled.includes("Pin-Secret-4"), filled)
  assert.doesNotMatch(await out("click", "#re"), /⚠/, "a field set twice, by two names, kept its first value")
  assert.match(await out("fill-form", '{"Nowhere": "x"}'), /No field "Nowhere"/)
})

test("dialogs are answered and said; dialog accept answers the next one", async () => {
  await h.run("open", s.url + "/actions")
  assert.match(await out("click", "#del"), /→ confirm "Delete\?" was dismissed/)
  await h.run("dialog", "accept")
  assert.match(await out("click", "#del"), /: deleted/)
  await h.run("dialog", "accept", "Ada")
  assert.match(await out("click", "#ask"), /hello Ada/)
  assert.match(await out("dialog"), /prompt "Your name\?" was accepted with "Ada"/)
})

test("a slow fetch is waited for; network and errors list what the page did", async () => {
  await h.run("open", s.url + "/actions")
  assert.match(await out("click", "#load"), /got 7/)
  const net = await out("network", "data.json")
  assert.match(net, /GET 200 fetch/)
  assert.ok(!net.includes("private-words"), "a query's value came out")
  const id = net.match(/^r\d+/m)![0],
    file = path.join(h.dir, "body.json")
  assert.match(await out("network", id, "--body", file), /is not printed/)
  assert.equal(fs.readFileSync(file, "utf8"), '{"n":7}')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  // A fetch whose body the page never reads never finishes loading: the click does not wait on it, nor does --body.
  let began = Date.now()
  assert.match(await out("click", "#ping"), /pinged/)
  assert.ok(Date.now() - began < 2500, "a click waited on a body the page never read")
  const ping = (await out("network", "POST")).match(/^r\d+/m)![0]
  began = Date.now()
  const body = await out("network", ping, "--body", file)
  assert.ok(Date.now() - began < 9000, "--body hung on a body the page never read")
  assert.match(body, /is not printed|never read its body/)
  await h.run("click", "#oops")
  assert.match(await out("errors"), /page broke/)
  assert.match(await out("click", "text=Other tab"), /→ new tab t\d/)
  assert.match(await out("click", "text=Get file"), /→ download seeds\.txt/)
})

test("snapshot --diff, new refs marked *, and the get verbs", async () => {
  await h.run("open", s.url + "/actions")
  await h.run("snapshot")
  await h.run("eval", "document.querySelector('#out').textContent = 'fresh words'")
  const diff = (await h.run("snapshot", "--diff")).out
  assert.match(diff, /\+ paragraph/)
  assert.ok(diff.trim().split("\n").length <= 4, diff)
  await h.run("eval", "document.body.insertAdjacentHTML('beforeend', '<button>Late</button>')")
  assert.match((await h.run("snapshot", "-i")).out, /button "Late" \[ref=e\d+\]\*/)
  assert.match(await out("get", "value", "#bio"), /old bio/)
  assert.match(await out("get", "attr", "#email", "placeholder"), /you@example\.com/)
  assert.match(await out("get", "count", "li"), /12/)
  assert.match(await out("get", "table"), /\{"Name":"Seeds","Qty":"3"\}/)
  assert.match(await out("get", "links"), /Other tab → http/)
  assert.match(await out("get", "markdown"), /\[Other tab\]\(http/)
  assert.match(await out("get", "list", "#feed li", '{"n": "b"}', "--max", "3"), /\{"n":"1"\}/)
  assert.match(await out("get", "list", "#feed li", '{"n": "b"}', "--all"), /\(30 rows\)/)
})

test("a frame's ref, the labelled screenshot, a click at a point, and a wrong verb", async () => {
  await h.run("open", s.url + "/actions")
  const inner = refOf((await h.run("snapshot", "-i")).out, 'button "Inner"')
  assert.match(await out("click", inner), /clicked button "Inner"/)
  const tabs = await out("tab")
  const shot = path.join(h.dir, "a.png")
  assert.match(await out("screenshot", "--annotate", shot), /button "Delete"/)
  assert.ok(fs.statSync(shot).size > 0)
  assert.equal(await out("tab"), tabs, "the labels were left on the page or a tab opened")
  assert.equal((await h.run("eval", "document.querySelectorAll('[id^=pagehand-labels]').length")).out.trim(), "0")
  const xy = (
    await h.run(
      "eval",
      "(() => { const b = document.querySelector('#re').getBoundingClientRect(); return Math.round(b.x + 5) + ',' + Math.round(b.y + 5) })()",
    )
  ).out.replace(/"/g, "")
  await h.run(
    "eval",
    "document.querySelector('#re').onclick = () => document.querySelector('#out').textContent = 'xy hit'",
  )
  assert.match(await out("click", xy.trim()), /xy hit/)
  assert.match(await out("clik", "#re"), /Did you mean click\?/)
  assert.match(await out("navigate", s.url + "/other"), /^✓ Other/)
  assert.match(await out("key", "Tab"), /pressed Tab/)
})

test("stats sums the run log, which holds no arguments", async () => {
  const r = await h.run("stats")
  assert.match(r.out, /Verbs \(count, failed, middle time, middle answer\):/)
  assert.match(r.out, / {2}fill \d+, \d+ failed, \d+ ms, \d+ bytes/)
  assert.match(r.out, /Answers: \d+ bytes in \d+ commands\./)
  const logs = fs.readdirSync(path.join(h.dir, "runs"))
  const text = logs.map((f) => fs.readFileSync(path.join(h.dir, "runs", f), "utf8")).join("")
  assert.ok(!text.includes("Pin-Secret-4") && !text.includes("private-words") && !text.includes("#del"), text)
})

test("a click that went in on a busy page says so; one that could not says why", async () => {
  await h.run("open", s.url + "/stuck")
  const busy = await out("click", "#busy")
  assert.match(busy, /^✓ clicked #busy \(it went in; the page was still busy \d+ s later/, busy)
  assert.match(await out("get", "text", "#said"), /busy hit/)
  assert.match(
    await out("click", "#off"),
    /Timeout 10000ms exceeded\. It was waiting for locator\('#off'\)\S*, and it is disabled\./,
  )
  const fill = await h.run("--human", "fill", "#slow", "words")
  assert.equal(fill.code, 1, "a fill whose focus click hung said it was done: " + fill.all)
  assert.match(fill.all, /the click on it went in, but the page stayed busy/)
  assert.match(fs.readFileSync(path.join(h.dir, "run", "fresh.log"), "utf8"), /click: went in, then the page held it/)
  assert.match(await out("click", "#nowhere"), /and nothing on the page matches it\./)
  assert.match(await out("click", "#under"), /and <div id="cover"> lies over it and takes the click\./)
})

test("a screenshot does not wait forever for a web font", async () => {
  await h.run("open", s.url + "/font")
  const shot = path.join(h.dir, "font.png")
  assert.match(
    await out("screenshot", shot),
    /✓ Screenshot saved to .*font\.png \(the page's fonts had not loaded in 5 s/,
  )
  assert.ok(fs.statSync(shot).size > 0)
})

test("eval --main sees the page's globals", async () => {
  await h.run("open", s.url + "/stuck")
  assert.equal((await out("eval", "--main", "EDITOR.ready")).trim(), "true")
  // Playwright's own engine runs eval among the page's scripts already, so it does not point to --main.
  assert.doesNotMatch(await out("eval", "NOPE.x"), /--main/)
})
