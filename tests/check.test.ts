// check and uncheck on boxes as sites draw them, and a receipt that does not wait for a field the page took away.
import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { home, type Home } from "./helpers.ts"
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
const state = async (h: Home, flags: string[] = []) =>
  (
    await h.run(
      ...flags,
      "eval",
      "[news.checked, terms.checked, dark.getAttribute('aria-checked'), bare.checked].join()",
    )
  ).out.trim()

for (const flags of [[], ["--human"]])
  test(`check sets a custom checkbox${flags.length ? ", by hand" : ""}: by its label, under a cover, by its role`, async () => {
    const h = home()
    try {
      assert.equal((await h.run(...flags, "open", s.url + "/boxes")).code, 0)
      // A hidden input under its label's drawn box: the label is clicked, and the answer says so.
      const news = await timed(h, ...flags, "check", "#news")
      assert.equal(news.code, 0, news.all)
      assert.match(news.out, /✓ checked #news: reads checked/)
      assert.match(news.out, /its label was clicked/)
      assert.ok(news.ms < (flags.length ? 8000 : 4000), `took ${news.ms} ms`)
      // An input with something over it: the click cannot reach it, so the label around it is clicked.
      const terms = await timed(h, ...flags, "check", "#terms")
      assert.equal(terms.code, 0, terms.all)
      assert.ok(terms.ms < 9500, `took ${terms.ms} ms`)
      // A role=checkbox is read by its aria-checked.
      const dark = await h.run(...flags, "check", "#dark")
      assert.equal(dark.code, 0, dark.all)
      assert.match(dark.out, /reads checked/)
      assert.equal(await state(h, flags), '"true,true,true,false"')
      // One that already reads as wanted is left alone, and uncheck goes the same ways.
      assert.equal((await h.run(...flags, "check", "#news")).code, 0)
      assert.equal(await state(h, flags), '"true,true,true,false"')
      assert.equal((await h.run(...flags, "uncheck", "#news")).code, 0)
      assert.equal((await h.run(...flags, "uncheck", "#dark")).code, 0)
      assert.equal(await state(h, flags), '"false,true,false,false"')
      // A hidden input with no label: set by its own click event, but never by hand.
      const bare = await h.run(...flags, "check", "#bare")
      if (flags.length) {
        assert.equal(bare.code, 1)
        assert.match(bare.err, /is hidden and has no label to click/)
      } else {
        assert.equal(bare.code, 0, bare.all)
        assert.match(bare.out, /set by a click event of its own/)
      }
      // A click that went in and changed nothing is said at once, and not tried another way.
      const dead = await timed(h, ...flags, "check", "#dead")
      assert.equal(dead.code, 1)
      assert.match(dead.err, /The click on #dead went in, but it still reads not checked/)
      assert.ok(dead.ms < 8000, `took ${dead.ms} ms`)
      assert.match((await h.run(...flags, "check", "#plain")).err, /#plain is not a checkbox/)
      // fill-form sets them the same way.
      const form = await h.run(...flags, "fill-form", JSON.stringify({ "#news": true, "#dark": true }))
      assert.equal(form.code, 0, form.all)
      assert.equal((await state(h, flags)).slice(0, 15), '"true,true,true')
    } finally {
      await h.end()
    }
  })

test("a fill after the page took an earlier field away gets its receipt at once", async () => {
  const h = home()
  try {
    await h.run("open", s.url + "/form")
    await h.run("eval", "document.body.insertAdjacentHTML('beforeend', '<input id=b><input id=c>')")
    assert.match((await h.run("fill", "#name", "Ann")).out, /reads "Ann"/)
    await h.run("eval", "document.getElementById('name').closest('label').remove()")
    for (const [sel, text] of [
      ["#b", "one"],
      ["#c", "two"],
      ["#b", "three"],
    ]) {
      const r = await timed(h, "fill", sel, text)
      assert.match(r.out, new RegExp(`✓ filled ${sel}: reads "${text}"`), r.all)
      assert.doesNotMatch(r.out, /still busy/)
      assert.ok(r.ms < 3000, `took ${r.ms} ms`)
    }
  } finally {
    await h.end()
  }
})

test("check and uncheck take a label beside its box or around it, and a role that says nothing yet", async () => {
  const h = home()
  try {
    assert.equal((await h.run("open", s.url + "/labels")).code, 0)
    const read = async () =>
      (await h.run("eval", "[a.checked, b.checked, rc.getAttribute('aria-checked')].join()")).out.trim()
    for (const sel of ["#la", "#lb", "#rc"]) {
      const r = await h.run("check", sel)
      assert.equal(r.code, 0, sel + ": " + r.all)
    }
    assert.equal(await read(), '"true,true,true"')
    // Already as asked: left alone.
    assert.equal((await h.run("check", "#la")).code, 0)
    assert.equal(await read(), '"true,true,true"')
    for (const sel of ["#la", "#lb", "#rc"]) assert.equal((await h.run("uncheck", sel)).code, 0, sel)
    assert.equal(await read(), '"false,false,false"')
  } finally {
    await h.end()
  }
})
