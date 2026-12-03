// The vault: where sign-ins come from. Two adapters, one shape. rbw (the unofficial Bitwarden client, with an agent
// that keeps the vault unlocked) and bw (Bitwarden's own CLI, unlocked with BW_SESSION). Every value is read from the
// command's output into this process's memory: never argv, never a file, never the log.
import { execFile } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { HELD } from "./config.ts"

export interface Item {
  id: string
  name: string
  uris: string[]
}

export interface Login {
  username: string
  password: string
  totp: boolean
}

/** A passkey in Bitwarden's own form (login.fido2Credentials). */
export interface Passkey {
  credentialId: string
  rpId: string
  keyValue: string
  userHandle?: string
  counter?: string
}

export interface Vault {
  name: "rbw" | "bw"
  unlocked(): Promise<boolean>
  list(): Promise<Item[]>
  login(id: string): Promise<Login>
  code(id: string): Promise<string>
  passkeys(id: string): Promise<Passkey[]>
  /** The line a person runs to unlock it. */
  unlockHint: string
}

interface Ran {
  code: number
  out: string
}

function run(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<Ran> {
  return new Promise((ok) => {
    execFile(cmd, args, { env, timeout: 30000, maxBuffer: 64 * 1024 * 1024, encoding: "utf8" }, (e, out) => {
      ok({ code: e ? (typeof e.code === "number" ? e.code : 127) : 0, out: out || "" })
    })
  })
}

const uriOf = (u: any): string => (typeof u === "string" ? u : u?.uri || "")

export function bw(env: NodeJS.ProcessEnv = process.env): Vault {
  const item = async (id: string) => {
    const r = await run("bw", ["get", "item", id], env)
    if (r.code) throw new Error("bw could not read the item")
    try {
      return JSON.parse(r.out)
    } catch {
      throw new Error("bw gave an item it could not read")
    }
  }
  return {
    name: "bw",
    unlockHint: 'export BW_SESSION="$(bw unlock --raw)"',
    async unlocked() {
      const r = await run("bw", ["status"], env)
      try {
        return JSON.parse(r.out).status === "unlocked"
      } catch {
        return false
      }
    },
    async list() {
      const r = await run("bw", ["list", "items"], env)
      if (r.code) return []
      // The whole vault comes back. Only names and addresses are kept; the rest is dropped at once.
      return (JSON.parse(r.out) as any[]).map((i) => ({
        id: i.id,
        name: i.name,
        uris: (i.login?.uris || []).map(uriOf).filter(Boolean),
      }))
    },
    async login(id) {
      const l = (await item(id)).login || {}
      return { username: l.username || "", password: l.password || "", totp: !!l.totp }
    },
    async code(id) {
      return (await run("bw", ["get", "totp", id], env)).out.trim()
    },
    async passkeys(id) {
      return (await item(id)).login?.fido2Credentials || []
    },
  }
}

export function rbw(env: NodeJS.ProcessEnv = process.env): Vault {
  return {
    name: "rbw",
    unlockHint: "rbw unlock",
    async unlocked() {
      return (await run("rbw", ["unlocked"], env)).code === 0
    },
    async list() {
      const r = await run("rbw", ["list", "--raw"], env)
      if (r.code) return []
      return (JSON.parse(r.out) as any[]).map((i) => ({
        id: i.id,
        name: i.name,
        uris: (i.uris || []).map(uriOf).filter(Boolean),
      }))
    },
    async login(id) {
      const r = await run("rbw", ["get", "--raw", id], env)
      if (r.code) throw new Error("rbw could not read the item")
      const d = JSON.parse(r.out).data || {}
      return { username: d.username || "", password: d.password || "", totp: !!d.totp }
    },
    async code(id) {
      return (await run("rbw", ["code", id], env)).out.trim()
    },
    // rbw does not read passkeys, so they come from bw, which must be unlocked too.
    async passkeys(id) {
      const other = bw(env)
      if (!(await other.unlocked())) throw new Error("passkeys need bw unlocked as well (rbw does not read them)")
      return other.passkeys(id)
    },
  }
}

export const vaultOf = (name: "rbw" | "bw", env: NodeJS.ProcessEnv) => (name === "bw" ? bw(env) : rbw(env))

const hostOf = (u: string) => {
  try {
    return new URL(/^[a-z]+:/.test(u) ? u : "https://" + u).hostname.replace(/^www\./, "")
  } catch {
    return ""
  }
}
export { hostOf }

// Profile memory: the item a profile last signed in with, so a site with several items picks the profile's own, and an
// account that has a profile never gets a second one.
type Held = Record<string, { id: string; name: string }[]>
function readHeld(): Held {
  try {
    return JSON.parse(fs.readFileSync(HELD, "utf8"))
  } catch {
    return {}
  }
}

/** Remembers that a profile signs in with an item. */
export function hold(profile: string, it: Item): void {
  const m = readHeld()
  m[profile] = [{ id: it.id, name: it.name }, ...(m[profile] || []).filter((x) => x.id !== it.id)]
  fs.mkdirSync(path.dirname(HELD), { recursive: true, mode: 0o700 })
  fs.writeFileSync(HELD + ".tmp", JSON.stringify(m, null, 1) + "\n", { mode: 0o600 })
  fs.renameSync(HELD + ".tmp", HELD)
}

/** The profile, among those that still exist, that signs in with an item (by id, or by name), or "". */
export function holderOf(it: { id?: string; name: string }, profiles: string[]): string {
  const m = readHeld()
  return (
    Object.keys(m).find(
      (p) => profiles.includes(p) && m[p].some((x) => (it.id ? x.id === it.id : x.name === it.name)),
    ) || ""
  )
}

const holds = (profile: string | undefined, it: Item) =>
  !!profile && (readHeld()[profile] || []).some((x) => x.id === it.id)

// An item that is an extra secret for an account, not its sign-in. It is passed over when a sign-in item fits too.
const EXTRA = /backup codes?|recovery codes?|app password|api key|\btoken\b/i

/** The items for a page's site: the exact host first, then the same base domain. */
export function forSite(items: Item[], url: string): { host: string; found: Item[] } {
  const host = hostOf(url)
  if (!host || !/^https?:/.test(url)) return { host, found: [] }
  const base = (h: string) =>
    h
      .split(".")
      .slice(/\.(com|net|org|edu|gov|co|ac)\.[a-z]{2}$/.test(h) ? -3 : -2)
      .join(".")
  const sites = (i: Item) => i.uris.map(hostOf).filter(Boolean)
  const exact = items.filter((i) => sites(i).includes(host))
  const close = items.filter((i) => sites(i).some((h) => base(h) === base(host)))
  const found = exact.length ? exact : close
  const main = found.filter((i) => !EXTRA.test(i.name))
  return { host, found: main.length ? main : found }
}

/** The item named, or the one for a page's site (the profile's own, when several fit). A string is the reason there is none. */
export function pick(
  items: Item[],
  name: string | undefined,
  url: string,
  verb: string,
  profile?: string,
): Item | string {
  if (name)
    return (
      items.find((i) => i.name === name) ||
      items.find((i) => i.name.toLowerCase() === name.toLowerCase()) ||
      `✗ not found: no vault item named "${name}".`
    )
  if (!/^https?:/.test(url) || !hostOf(url))
    return `✗ not found: open the page first, or name the item: ${verb} "<vault item>"`
  const { host, found } = forSite(items, url)
  if (!found.length) return `✗ not found: no vault item for ${host}.`
  const mine = found.filter((i) => holds(profile, i))
  if (found.length > 1 && mine.length !== 1) return several(host, found, `${verb} "<vault item>"`)
  return found.length > 1 ? mine[0] : found[0]
}

export const several = (host: string, found: Item[], how: string) =>
  `✗ ${found.length} vault items match ${host}: ${found.map((i) => `"${i.name}"`).join(", ")}. Name one once: ${how}. The profile keeps it.`
