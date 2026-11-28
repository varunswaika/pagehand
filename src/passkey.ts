// Passkeys through Chromium's virtual authenticator (CDP's WebAuthn domain). The vault item's passkey is read into this
// process, lent to the page for one request, and taken out again. It is never in an answer, the log or on disk.
//
// The forms are Bitwarden's own: a credentialId is a GUID whose 16 bytes, in the order written, are the id the site
// holds, or "b64." and the id in base64url; keyValue is a PKCS#8 P-256 key in base64url. Bitwarden's passkeys are
// synced, so they are backup-eligible and backed up, and a counter of 0 stays 0, which CDP's signCount -1 gives.
import type { CDPSession, Locator, Page } from "patchright"
import { pause, press, type Pointer } from "./human.ts"
import type { Item, Passkey, Vault } from "./vault.ts"

export interface WebAuthn {
  cdp: CDPSession
  auth: string | null
}

export async function attach(p: Page): Promise<WebAuthn> {
  const cdp = await p.context().newCDPSession(p)
  await cdp.send("WebAuthn.enable", { enableUI: false })
  return { cdp, auth: null }
}

export async function detach(w: WebAuthn | null | undefined) {
  if (!w) return
  if (w.auth) await w.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: w.auth }).catch(() => {})
  w.auth = null
  await w.cdp.send("WebAuthn.disable").catch(() => {})
  await w.cdp.detach().catch(() => {})
}

export const rawId = (id: string): Buffer | null =>
  /^b64\./.test(id)
    ? Buffer.from(id.slice(4), "base64url")
    : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
      ? Buffer.from(id.replace(/-/g, ""), "hex")
      : null

/**
 * Lends the page the item's passkey for its site, starts the page's request if none is waiting (trigger, or the page's
 * own passkey button), waits for the browser to sign with it, and takes it back. Answers "" when it was used, else why not.
 */
export async function lend(
  w: WebAuthn,
  s: Pointer,
  p: Page,
  vault: Vault,
  it: Item,
  trigger?: Locator,
): Promise<string> {
  let host = ""
  try {
    host = new URL(p.url()).hostname
  } catch {
    /* no page yet */
  }
  let keys: Passkey[]
  try {
    keys = await vault.passkeys(it.id)
  } catch (e: any) {
    return e.message
  }
  keys = keys.filter((k) => k.rpId && rawId(k.credentialId || "") && (host === k.rpId || host.endsWith("." + k.rpId)))
  if (!keys.length) return `"${it.name}" holds no passkey for ${host}`
  // The vault keeps a counter above 0 itself; one moved here would leave the two apart.
  keys = keys.filter((k) => !(Number(k.counter) > 0))
  if (!keys.length) return `the passkey in "${it.name}" keeps a sign count, which only the vault may move`
  let used = false
  const saw = () => {
    used = true
  }
  const until = async (ms: number) => {
    for (const end = Date.now() + ms; !used && Date.now() < end;) await pause(250)
    return used
  }
  w.cdp.on("WebAuthn.credentialAsserted", saw)
  try {
    try {
      await w.cdp.send("WebAuthn.enable", { enableUI: false })
      w.auth = (
        await w.cdp.send("WebAuthn.addVirtualAuthenticator", {
          options: {
            protocol: "ctap2",
            ctap2Version: "ctap2_1",
            transport: "internal",
            hasResidentKey: true,
            hasUserVerification: true,
            isUserVerified: true,
            automaticPresenceSimulation: true,
            defaultBackupEligibility: true,
            defaultBackupState: true,
          },
        })
      ).authenticatorId
      // With its user handle it goes in as a resident key, so it answers a request that names it and one that does not.
      for (const k of keys.splice(0))
        await w.cdp.send("WebAuthn.addCredential", {
          authenticatorId: w.auth!,
          credential: {
            credentialId: rawId(k.credentialId)!.toString("base64"),
            rpId: k.rpId,
            privateKey: Buffer.from(k.keyValue, "base64url").toString("base64"),
            isResidentCredential: !!k.userHandle,
            ...(k.userHandle ? { userHandle: Buffer.from(k.userHandle, "base64url").toString("base64") } : {}),
            signCount: -1,
            backupEligibility: true,
            backupState: true,
          },
        })
    } catch {
      return "the browser would not take the passkey"
    }
    const button = async () => {
      for (const role of ["button", "link"] as const)
        for (const l of await p
          .getByRole(role, { name: /passkey|security key|use (a |your )?key|try again/i })
          .all()
          .catch(() => []))
          if (await l.isVisible().catch(() => false)) return l
      return null
    }
    if (trigger) await press(s, trigger, { timeout: 10000 }).catch(() => {})
    // A request the page made before the key went in saw an empty authenticator, and waits on. So the page asks again:
    // by its own button, or by loading its address afresh (a plain GET, not a reload, which could post a form again).
    else if (!(await until(5000))) {
      const b = await button()
      if (b) await press(s, b, { timeout: 10000 }).catch(() => {})
      else await p.goto(p.url(), { waitUntil: "domcontentloaded", timeout: 20000 }).catch(() => {})
    }
    if (!(await until(25000))) return `${host} did not ask for it in 30 seconds`
    await pause(1500)
    await p.waitForLoadState("load", { timeout: 15000 }).catch(() => {})
    return ""
  } finally {
    w.cdp.off("WebAuthn.credentialAsserted", saw)
    if (w.auth) await w.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: w.auth }).catch(() => {})
    w.auth = null
  }
}
