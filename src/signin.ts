// signin: signs a profile in from the vault. The username, password and code go from the vault into this process and
// onto the page by keyboard, and nowhere else: not argv, not the log, not the clipboard, and every error is scrubbed
// of them. It stops, and says so, at anything that needs a person: an SMS, a push, an emailed code, a security
// question, a passkey the item lacks, or a captcha.
import type { Locator, Page } from "playwright"
import { atRest } from "./look.ts"
import { hide } from "./mask.ts"
import { keys, pause, press, rnd, type Pointer } from "./human.ts"
import { attach, detach, lend, type WebAuthn } from "./passkey.ts"
import { hold, hostOf, isPasskeySettings, pick, type Item, type Vault } from "./vault.ts"
import { look as lookWarn, warning } from "./warn.ts"

const PERSON: [RegExp, string][] = [
  [/security question|mother'?s maiden|first pet|childhood/i, "a security question"],
  [/passkey|security key|windows hello|touch id|face id/i, "a passkey"],
  [
    /approve (the |this )?(sign|request)|check your (phone|device)|tap (yes|the number)|notification (to|on) your|open the .* app/i,
    "a push approval on a phone",
  ],
  [/text message|\bsms\b|sent .*(to your phone|to \+|ending in)|phone number ending/i, "an SMS code"],
  [/(sent|emailed) (you )?(a |an )?(code|link)|check your (email|inbox)|code to .*@/i, "an emailed code or link"],
]
const SIGNING = /sign.?in|log.?in|verify|challenge|confirm|auth|2fa|mfa|otp|code/i

export interface Ctx {
  pointer: Pointer
  page: Page
  vault: Vault
  go: (url: string) => Promise<string>
  /** Set while a passkey may be lent, so the server can take it back if the command is dropped. */
  hold: (w: WebAuthn | null) => void
  /** The profile signing in; after a sign-in it keeps the item (fresh keeps nothing). */
  profile?: string
  picked?: Item
}

const why = (e: any) => String(e?.message || e).split("\n")[0]

export async function signin(c: Ctx, name?: string, url?: string): Promise<string> {
  if (!(await c.vault.unlocked())) return `✗ needs a person: the vault is locked. Run: ${c.vault.unlockHint}`
  // WebAuthn goes virtual before the first page, so a passkey request the site makes at any step can be answered.
  const w = await attach(c.page).catch(() => null)
  c.hold(w)
  try {
    const out = await steps(c, w, name, url)
    if (/^✓ signed in/.test(out) && c.profile && c.picked) hold(c.profile, c.picked)
    return out
  } finally {
    await detach(w)
    c.hold(null)
  }
}

export async function passkey(c: Ctx, name?: string, trigger?: Locator): Promise<string> {
  if (!(await c.vault.unlocked())) return `✗ needs a person: the vault is locked. Run: ${c.vault.unlockHint}`
  const it = pick(await c.vault.list(), name, c.page.url(), "passkey")
  if (typeof it === "string") return it
  const w = await attach(c.page).catch(() => null)
  if (!w) return "✗ the browser could not lend the page a passkey."
  c.hold(w)
  try {
    const no = await lend(w, c.pointer, c.page, c.vault, it, trigger)
    return no
      ? `✗ passkey not used: ${no}.`
      : `✓ passkey used: ${it.name} on ${hostOf(c.page.url())}\n  ${c.page.url().split("?")[0]}`
  } finally {
    await detach(w)
    c.hold(null)
  }
}

async function steps(c: Ctx, w: WebAuthn | null, name?: string, url?: string): Promise<string> {
  const p = c.page,
    s = c.pointer
  if (url) await c.go(url)
  const it = pick(await c.vault.list(), name, p.url(), "signin", c.profile)
  if (typeof it === "string") return it
  c.picked = it
  if (!/^https?:/.test(p.url())) {
    const to = it.uris.find((u) => /^https?:/.test(u))
    if (!to) return `✗ "${it.name}" has no web address. Pass the sign-in page: signin "${it.name}" <url>`
    await c.go(to)
  }
  // The first site after about:blank comes in a new renderer, which drops WebAuthn, so it goes on again here.
  if (w) await w.cdp.send("WebAuthn.enable", { enableUI: false }).catch(() => {})
  let login
  try {
    login = await c.vault.login(it.id)
  } catch (e) {
    return `✗ ${why(e)}`
  }
  const { username: user, password: pw, totp } = login
  let code = ""
  const scrub = (t: string) => hide(t, [user, pw, code])
  const t = { timeout: 10000 }
  const visible = async (sels: string[]) => {
    for (const sel of sels)
      for (const l of await p.locator(sel).all()) if (await l.isVisible().catch(() => false)) return l
    return null
  }
  const look = async () => {
    const pass = await visible(["input[type=password]"])
    let otp = await visible([
      "input[autocomplete=one-time-code]",
      "input[name*=otp i]",
      "input[id*=otp i]",
      "input[name*=totp i]",
      "input[name*=code i]:not([type=hidden])",
      "input[id*=code i]:not([type=hidden])",
      "input[inputmode=numeric]:not([type=tel]):not([autocomplete*=tel]):not([name*=phone i]):not([id*=phone i]):not([name*=mobile i]):not([id*=mobile i])",
    ])
    const split = !pass
      ? await p
          .locator('input[maxlength="1"]:visible')
          .all()
          .catch(() => [])
      : []
    let otpSplit: Locator[] = []
    if (split.length >= 2 && split.length <= 8) {
      const labels = await Promise.all(
        split.map((l) =>
          l
            .evaluate((e) => {
              const el = e as HTMLInputElement
              return `${el.getAttribute("name") || ""} ${el.id} ${el.getAttribute("aria-label") || ""} ${el.labels?.[0]?.innerText || ""}`
            })
            .catch(() => ""),
        ),
      )
      const body = await p.evaluate(() => (document.body?.innerText || "").slice(0, 400)).catch(() => "")
      if (/otp|one[- ]time|verification|code/i.test(labels.join(" ") + " " + body)) {
        otpSplit = split
        otp = split[0]
      }
    }
    const field = await visible([
      "input[autocomplete=username]",
      "input[type=email]",
      "input[name=email]",
      "input[name=username]",
      "input[name=login]",
      "input[name*=user i]",
      "input[id*=user i]",
      "input[name*=email i]",
      "input[id*=email i]",
      ...(pass ? ["form:has(input[type=password]) input[type=text]"] : []),
    ])
    const text = await p.evaluate(() => (document.body?.innerText || "").slice(0, 4000)).catch(() => "")
    return { pass, otp, otpSplit, field, text }
  }
  const blocked = async () => {
    const seen = warning(await lookWarn(p))
    return seen ? `✗ needs a person: ${hostOf(p.url())} showed "${seen}". pagehand does not solve challenges.` : ""
  }
  const submit = async (l: Locator) => {
    const asked = !!(await look()).otp
    await pause(rnd(300, 900))
    await l.press("Enter")
    const from = Date.now()
    await p.waitForLoadState("domcontentloaded", { timeout: 15000 }).catch(() => {})
    // Done waiting when the box goes, or a code box or an error shows up beside it.
    while (Date.now() - from < 15000) {
      await pause(250)
      if (!(await l.isVisible().catch(() => false)) || (!asked && (await look()).otp)) break
      if (
        await p
          .locator("[role=alert]:visible")
          .count()
          .catch(() => 0)
      )
        break
    }
    await atRest(p, 1500)
  }
  // A floating label can sit over a box and take the click; then the box is focused directly.
  const put = async (l: Locator, v: string) => {
    try {
      await press(s, l, { timeout: 4000 })
    } catch {
      await l.focus().catch(() => {})
    }
    await keys(s, l, v, true, t)
  }
  const said = `${it.name} on ${hostOf(p.url())}`
  // A cookie banner takes the focus from the form. Its "reject" button is pressed (never "accept").
  const banner = async () => {
    await atRest(p, 1500)
    const no = await p
      .getByRole("button", {
        name: /^(reject|decline|refuse)( all| unnecessary| non-essential| optional| additional)?( cookies)?$|^(only|use) (necessary|essential|required)( cookies)?( only)?$|^necessary (cookies )?only$/i,
      })
      .all()
      .catch(() => [])
    for (const l of no)
      if (await l.isVisible().catch(() => false)) {
        await press(s, l, t)
        await l.waitFor({ state: "hidden", timeout: 800 }).catch(() => {})
        return
      }
  }
  try {
    await banner()
    let typed = 0,
      pwIn = false,
      codeIn = false,
      keyed = false,
      clicked = false
    // Each step reads the page and answers what it asks: the code once the password is in, the password, or the
    // username alone on a first page.
    for (let step = 0; step < 6; step++) {
      const stop = await blocked()
      if (stop) return stop
      const v = await look()
      const need = PERSON.find(
        ([rx, kind]) => rx.test(v.text) && !(pwIn && kind === "a passkey" && isPasskeySettings(v.text)),
      )
      // A passkey step: no password box, and no box the item can fill.
      const key =
        need &&
        /passkey/.test(need[1]) &&
        !v.pass &&
        !(v.field && !typed) &&
        !(v.otp && totp) &&
        ((!typed && !clicked) || SIGNING.test(p.url()))
      let btn: Locator | undefined
      if (key) {
        if (keyed) return `✗ did not sign in to ${said}: the page still asks for the passkey.`
        const no = w ? await lend(w, s, p, c.vault, it) : "the browser could not lend it one"
        if (no) return `✗ needs a person: ${said} asks for a passkey, and ${no}.`
        keyed = true
        typed++
      } else if (v.otp && (pwIn || !v.pass)) {
        if (codeIn) return `✗ did not sign in to ${said}: the page still asks for the code.`
        if (!totp)
          return `✗ needs a person: ${said} asks for ${need ? need[1] : "a code"}, and the vault item has no authenticator key.`
        code = await c.vault.code(it.id)
        if (!/^\d{6,8}$/.test(code)) return `✗ could not make an authenticator code for "${it.name}".`
        if (v.otpSplit.length) {
          for (let i = 0; i < v.otpSplit.length && i < code.length; i++) await keys(s, v.otpSplit[i], code[i], true, t)
          typed++
          codeIn = true
          if (await v.otpSplit[0].isVisible().catch(() => false)) await submit(v.otpSplit[0])
        } else {
          await put(v.otp, code)
          typed++
          codeIn = true
          await submit(v.otp)
        }
      } else if (v.pass) {
        if (pwIn) {
          const said2 = await p
            .locator("[role=alert], .error, [aria-live=assertive]")
            .allInnerTexts()
            .catch(() => [])
          return scrub(
            `✗ did not sign in to ${said}: the page still asks for the password. ${said2.join(" ").replace(/\s+/g, " ").slice(0, 160)}`,
          )
        }
        if (!pw) return `✗ "${it.name}" has no password in the vault.`
        if (v.field && (await v.field.inputValue().catch(() => "")) !== user) await put(v.field, user)
        await put(v.pass, pw)
        typed++
        pwIn = true
        await submit(v.pass)
      } else if (v.field && !typed) {
        await put(v.field, user)
        typed++
        await submit(v.field)
      }
      // After the form, words like "passkey" on a settings page are not a question; only a sign-in step's are.
      else if (need && ((!typed && !clicked) || SIGNING.test(p.url())))
        return `✗ needs a person: ${said} asks for ${need[1]}.`
      else if (
        !typed &&
        !clicked &&
        (btn = (await p.getByRole("button", { name: /^(sign in|log in|continue)$/i }).all())[0]) &&
        (await btn.isVisible().catch(() => false))
      ) {
        // A remembered account: one "Sign in" button and no boxes.
        clicked = true
        await press(s, btn, t)
        await p.waitForLoadState("load", { timeout: 10000 }).catch(() => {})
        await atRest(p, 2500)
      } else if (!typed && step < 3) {
        await atRest(p, 2500, 3) // a page that draws its form late, or redirects
      } else if (clicked && !typed) {
        await p.waitForLoadState("load", { timeout: 10000 }).catch(() => {})
        return `✓ signed in: ${said} (a remembered account)\n  ${p.url().split("?")[0]}`
      } else if (!typed)
        return `✓ already signed in, it seems: ${said} shows no sign-in form, at ${p.url().split("?")[0]}. A snapshot will tell.`
      else {
        await p.waitForLoadState("load", { timeout: 10000 }).catch(() => {})
        return `✓ signed in: ${said}\n  ${p.url().split("?")[0]}`
      }
    }
    return `✗ needs a look: ${said} kept asking after six steps. Take a screenshot.`
  } catch (e) {
    return scrub("✗ " + why(e))
  }
}
