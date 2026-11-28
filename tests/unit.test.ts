import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { slug } from "../src/client.ts"
import { near } from "../src/config.ts"
import { hide, mask } from "../src/mask.ts"
import { rawId } from "../src/passkey.ts"
import { takeLock } from "../src/server.ts"
import { format, isRef } from "../src/snapshot.ts"
import { pick, type Item } from "../src/vault.ts"
import { warning } from "../src/warn.ts"

test("mask hides long values anywhere, short ones only as a field's value", () => {
  assert.equal(mask('typed "Secret-1" here, Secret-1', ["Secret-1"]), 'typed "••••" here, ••••')
  assert.equal(mask('a "b\\"c" d', ['b"c']), 'a "••••" d')
  assert.equal(mask('- textbox "Pin" [ref=e2]: ab\nabout', ["ab"]), '- textbox "Pin" [ref=e2]: ••••\nabout')
  assert.equal(mask("about", ["ab"]), "about")
})

test("hide scrubs secrets from errors", () => {
  assert.equal(hide("bad pw hunter22 for tester", ["hunter22", ""]), "bad pw [hidden] for tester")
})

test("format keeps refs, and -i keeps only what acts", () => {
  const raw = [
    "- generic [ref=f2e1]:",
    '  - heading "Form" [level=1] [ref=f2e2]',
    '  - textbox "Name" [ref=f2e3]',
    '  - button "Greet" [ref=f2e4] [cursor=pointer]',
    '  - link "Next" [ref=f2e5] [cursor=pointer]:',
    "    - /url: /form?next=1",
  ].join("\n")
  const all = format(raw, false)
  assert.equal(all.prefix, "f2")
  assert.deepEqual([...all.refs], ["e1", "e2", "e3", "e4", "e5"])
  assert.match(all.text, /^ {2}- heading "Form" \[level=1\] \[ref=e2\]$/m)
  const acts = format(raw, true)
  assert.equal(
    acts.text,
    '- textbox "Name" [ref=e3]\n- button "Greet" [ref=e4]\n- link "Next" [ref=e5] /url: /form?next=1',
  )
  assert.ok(isRef("@e3") && isRef("e3") && !isRef("#e3"))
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
