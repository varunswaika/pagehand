// Vault sign-in on the fake site, with a fake vault on PATH: password and code through rbw, password and a throwaway
// passkey through bw. No secret may come out in an answer or the log.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { after, before, test } from "node:test"
import { isPasskeySettings } from "../src/vault.ts"
import { home, type Home } from "./helpers.ts"
import { PASSWORD, USER, site, type Site } from "./site.ts"

let h: Home, s: Site
before(async () => {
  s = await site()
  h = home()
  h.vault(s.items)
})
after(async () => {
  await h.end()
  await s.close()
})

const secrets = () => [PASSWORD, "123456", s.keyValue, Buffer.from(s.keyValue, "base64url").toString("base64")]
function clean(text: string) {
  for (const x of secrets()) assert.ok(!text.includes(x), `a secret came out:\n${text}`)
}

test("a locked vault needs a person", async () => {
  h.vault(s.items, true)
  await h.run("profiles", "add", "code")
  const r = await h.run("--profile", "code", "signin", "Code site", s.url + "/login")
  assert.equal(r.code, 6, r.all)
  assert.match(r.out, /needs a person: the vault is locked\. Run: rbw unlock/)
  h.vault(s.items)
})

test("signin with rbw: password, then an authenticator code", async () => {
  const r = await h.run("--profile", "code", "signin", "Code site", s.url + "/login")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, /✓ signed in: Code site on localhost/)
  assert.ok(s.state.signedIn && s.state.coded)
  assert.match((await h.run("--profile", "code", "get", "title")).out, /Welcome/)
  clean(r.all)
  await h.run("--profile", "code", "close")
})

test("two sessions signing in to one site on a profile take turns; each ends signed in", async () => {
  const both = await Promise.all(
    ["a", "b"].map((n) => h.run("--profile", "code", "--session", n, "signin", "Code site", s.url + "/login")),
  )
  for (const r of both) assert.equal(r.code, 0, r.all)
  const log = fs.readFileSync(path.join(h.dir, "run", "code.log"), "utf8")
  assert.match(log, /[ab]: waiting for [ab]'s sign-in to localhost/)
  for (const n of ["a", "b"]) await h.run("--profile", "code", "--session", n, "close")
})

test("signin with bw and a passkey; no --profile makes one named after the item", async () => {
  s.state.signedIn = s.state.keyed = false
  const r = await h.run("--vault", "bw", "signin", "Key site", s.url + "/pk/login")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, /✓ signed in: Key site/)
  assert.deepEqual(s.seen, ["good"], "the site checked the assertion")
  assert.ok(s.state.signedIn)
  assert.match((await h.run("profiles")).out, /^key-site {2}\(running\)$/m)
  clean(r.all)
})

test("passkey: lent for one request, then taken back", async () => {
  const P = ["--vault", "bw", "--profile", "key-site"]
  await h.run(...P, "open", s.url + "/pk/settings")
  const r = await h.run(...P, "passkey", "Key site", "text=Confirm with security key")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, /✓ passkey used: Key site/)
  assert.ok(s.state.saved)
  assert.deepEqual(s.seen, ["good", "good"])
  // The key is gone afterwards: a new request finds no authenticator.
  await h.run(...P, "open", s.url + "/pk/settings")
  await h.run(...P, "click", "text=Confirm with security key")
  await h.run(...P, "wait", "1500")
  assert.match((await h.run(...P, "get", "text", "#st")).out, /failed|asking/)
  assert.deepEqual(s.seen, ["good", "good"])
  clean(r.all)
})

test("a passkey whose vault keeps a counter is refused", async () => {
  const P = ["--vault", "bw", "--profile", "key-site"]
  await h.run(...P, "open", s.url + "/pk/settings")
  const r = await h.run(...P, "passkey", "Counted site")
  assert.equal(r.code, 1, r.all)
  assert.match(r.err, /keeps a sign count/)
  await h.run(...P, "close")
})

test("signin <url>: the item by the site, the profile its own; several items need a name", async () => {
  // Three items share localhost. Code site is held by the profile code, Key site by key-site.
  let r = await h.run("signin", s.url + "/login")
  assert.equal(r.code, 2, r.all)
  assert.match(r.err, /3 vault items match localhost: "Code site", "Key site", "Counted site"\. Name one once/)
  s.state.signedIn = s.state.coded = false
  r = await h.run("--profile", "code", "signin", s.url + "/login")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, /✓ signed in: Code site on localhost/)
  await h.run("--profile", "code", "close")
  // One item for the site: no --profile goes to the profile that holds it, and makes no second one.
  h.vault([s.items[0]])
  s.state.signedIn = s.state.coded = false
  r = await h.run("signin", s.url + "/login")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, /✓ signed in: Code site/)
  r = await h.run("signin", "Code site", s.url + "/login")
  assert.equal(r.code, 0, r.all)
  assert.doesNotMatch((await h.run("profiles")).out, /code-site/)
  await h.run("--profile", "code", "close")
  h.vault(s.items)
  clean(r.all)
  const held = JSON.parse(fs.readFileSync(path.join(h.dir, "profiles", ".vault-items.json"), "utf8"))
  assert.deepEqual(Object.keys(held).sort(), ["code", "key-site"])
  assert.ok(!JSON.stringify(held).includes(PASSWORD))
})

test("signin fills split one-time-code boxes", async () => {
  const extra = {
    id: "44444444-4444-4444-8444-444444444444",
    name: "Split site",
    type: 1,
    login: {
      username: USER,
      password: PASSWORD,
      totp: "otpauth://totp/test?secret=ABC",
      uris: [{ uri: s.url + "/split-otp" }],
    },
  }
  h.vault([...s.items, extra])
  try {
    const r = await h.run("--profile", "code", "signin", "Split site", s.url + "/split-otp")
    assert.equal(r.code, 0, r.all)
    assert.match(r.out, /✓ signed in: Split site/)
    clean(r.all)
  } finally {
    await h.run("--profile", "code", "close")
    h.vault(s.items)
  }
})

test("a verification prompt still counts on the settings page", () => {
  const settings = "Passkeys and security keys\nCreate a passkey"
  assert.equal(isPasskeySettings(settings + "\nVerify it's you"), false)
  assert.equal(isPasskeySettings(settings + "\nUse your security key"), false)
})

test("passkey settings after a password do not require a second vault", async () => {
  const r = await h.run("--profile", "code", "signin", "Code site", s.url + "/signinoptions/login")
  assert.equal(r.code, 0, r.all)
  assert.match(r.out, /✓ signed in: Code site/)
  assert.match(r.out, /signinoptions\/passkeys/)
  clean(r.all)
  await h.run("--profile", "code", "close")
})

test("a sign-in that did not happen does not exit 0: not found is 2", async () => {
  const r = await h.run("--profile", "code", "signin", "No such item")
  assert.equal(r.code, 2, r.all)
  assert.match(r.err, /✗ not found: no vault item named "No such item"/)
  await h.run("--profile", "code", "close")
})

test("an unknown profile fails at once, naming near ones", async () => {
  const r = await h.run("--profile", "key-sites", "open", s.url)
  assert.equal(r.code, 1)
  assert.match(r.err, /No profile named key-sites\. Near: key-site/)
})

test("passkeys with rbw use the client's BW_SESSION", async () => {
  s.state.signedIn = s.state.keyed = false
  const before = s.seen.length
  h.vault(s.items, false, "test-bw-session")
  const was = h.env.BW_SESSION
  h.env.BW_SESSION = "test-bw-session"
  try {
    const r = await h.run("--profile", "key-site", "signin", "Key site", s.url + "/pk/login")
    assert.equal(r.code, 0, r.all)
    assert.match(r.out, /✓ signed in: Key site/)
    assert.equal(s.seen[before], "good")
    clean(r.all)
  } finally {
    if (was === undefined) delete h.env.BW_SESSION
    else h.env.BW_SESSION = was
    h.vault(s.items)
    await h.run("--profile", "key-site", "close")
  }
})

test("no secret reached the logs", () => {
  const run = path.join(h.dir, "run")
  for (const f of fs.readdirSync(run).filter((f) => f.endsWith(".log")))
    clean(fs.readFileSync(path.join(run, f), "utf8"))
})
