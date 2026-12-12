// The client: finds or starts the browser's server, sends one command, prints the answer, and exits with its code.
import fs from "node:fs"
import net from "node:net"
import { setTimeout as pause } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import {
  ensureDirs,
  FRESH,
  loadConfig,
  logOf,
  near,
  noteOf,
  profileDir,
  profileNames,
  RUN,
  socketOf,
} from "./config.ts"
import type { Reply, Request } from "./server.ts"

/**
 * Sends one request and waits for its reply. Rejects when no server listens. silence: a server that has shown it is
 * alive (it writes a space every few seconds) and then writes nothing for this long is given up on, with code SILENT.
 */
export function ask(sock: string, req: Request, timeout = 0, silence = 0): Promise<Reply> {
  return new Promise((ok, no) => {
    const c = net.connect(sock).setEncoding("utf8")
    let data = "",
      sent = false,
      quiet: NodeJS.Timeout | undefined
    // Once the request is sent, a lost connection is not retried: the command may have run.
    const lost = () => Object.assign(new Error("The browser stopped before it answered."), { code: "LOST" })
    if (timeout) c.setTimeout(timeout, () => c.destroy(new Error("timeout")))
    c.on("connect", () => {
      sent = true
      c.write(JSON.stringify(req) + "\n")
    })
    c.on("data", (d) => {
      data += d
      if (!silence) return
      clearTimeout(quiet)
      quiet = setTimeout(() => {
        const secs = Math.round(silence / 1000)
        no(Object.assign(new Error(`The browser's server gave no sign of life for ${secs} s.`), { code: "SILENT" }))
        c.destroy()
      }, silence)
    })
    c.on("error", (e) => no(sent ? lost() : e))
    c.on("close", () => clearTimeout(quiet))
    c.on("end", () => {
      try {
        ok(JSON.parse(data))
      } catch {
        no(lost())
      }
    })
  })
}

const listening = (sock: string) =>
  new Promise<boolean>((ok) => {
    const c = net.connect(sock)
    c.on("connect", () => {
      c.destroy()
      ok(true)
    })
    c.on("error", () => ok(false))
  })

// How long a server that has shown it is alive may then write nothing before its client gives up.
const SILENCE = Number(process.env.PAGEHAND_SILENCE_MS) || 90000

/** A note the server left for the next command: why it stopped, or why it would not start. */
function readNote(profile: string): string {
  try {
    const note = fs.readFileSync(noteOf(profile), "utf8")
    fs.rmSync(noteOf(profile), { force: true })
    return note
  } catch {
    return ""
  }
}

async function start(profile: string, show: boolean): Promise<string> {
  const { spawn } = await import("node:child_process")
  const CLI = fileURLToPath(new URL("./cli" + (import.meta.url.endsWith(".ts") ? ".ts" : ".js"), import.meta.url))
  const sock = socketOf(profile)
  const log = fs.openSync(logOf(profile), "a", 0o600)
  const child = spawn(process.execPath, [CLI, "__serve", profile, show ? "show" : ""], {
    detached: true,
    env: { ...process.env, BW_SESSION: undefined },
    stdio: ["ignore", log, log],
  })
  child.unref()
  fs.closeSync(log)
  let exited = false
  child.on("exit", () => (exited = true))
  for (const end = Date.now() + 60000; Date.now() < end;) {
    if (await listening(sock)) return ""
    if (exited && !(await listening(sock))) {
      // Another client's server may have won the start lock; give it a moment to listen.
      await pause(500)
      if (await listening(sock)) return ""
      return readNote(profile) || `✗ The ${profile} browser did not start. Its log: ${logOf(profile)}`
    }
    await pause(150)
  }
  return `✗ The ${profile} browser did not start in 60 seconds. Its log: ${logOf(profile)}`
}

/** Profile names are folder names: letters, digits, dot, dash and underscore. */
export const slug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|-+$/g, "")

export interface Run {
  profile?: string
  session: string
  show: boolean
  human: boolean
  ads?: boolean
  vault?: "rbw" | "bw"
  args: string[]
}

export async function send(o: Run): Promise<Reply> {
  let profile = o.profile
  // signin <url> with no profile: the item is the site's, and the profile the one that signs in with it (or is named after it).
  if (!profile && o.args[0] === "signin" && /^https?:/.test(o.args[1] || "")) {
    const { forSite, holderOf, several, vaultOf } = await import("./vault.ts")
    const url = o.args[1]
    const vault = vaultOf(o.vault || loadConfig().vault, process.env)
    if (!(await vault.unlocked()))
      return { code: 1, out: `✗ needs a person: the vault is locked. Run: ${vault.unlockHint}` }
    const { host, found } = forSite(await vault.list(), url)
    if (!found.length)
      return { code: 1, out: `✗ not found: no vault item for ${host}. Name it: pagehand signin "<vault item>" ${url}` }
    const names = profileNames()
    const held = found.filter((i) => holderOf(i, names))
    const it = found.length === 1 ? found[0] : held.length === 1 ? held[0] : null
    if (!it) return { code: 2, out: several(host, found, `pagehand signin "<vault item>" ${url}`) }
    profile = holderOf(it, names) || slug(it.name)
    o = { ...o, args: ["signin", it.name, url] }
  }
  // signin with no profile: one profile per account, the one that signs in with the item, or one named after it, made on first use.
  if (!profile && o.args[0] === "signin" && o.args[1]) {
    const { holderOf } = await import("./vault.ts")
    profile = holderOf({ name: o.args[1] }, profileNames()) || slug(o.args[1])
    if (!profile) return { code: 1, out: `✗ "${o.args[1]}" makes no profile name. Pass --profile.` }
  }
  profile ||= FRESH
  if (profile !== FRESH) {
    if (slug(profile) !== profile || profile === FRESH)
      return { code: 1, out: `✗ "${profile}" is not a profile name: use lower-case letters, digits, dots and dashes.` }
    // A profile that does not exist fails here at once, naming the near ones, unless signin is making it.
    const names = profileNames()
    if (!names.includes(profile) && o.args[0] !== "signin") {
      const close = near(profile, names)
      return {
        code: 1,
        out:
          `✗ No profile named ${profile}.` +
          (close.length ? ` Near: ${close.join(", ")}.` : names.length ? ` Profiles: ${names.join(", ")}.` : "") +
          ` To make it: pagehand profiles add ${profile}`,
      }
    }
  }
  const sock = socketOf(profile)
  const req: Request = {
    session: o.session,
    args: o.args,
    cwd: process.cwd(),
    human: o.human,
    ads: o.ads,
    show: o.show,
    vault: o.vault,
    // Only this request can use the client's temporary Bitwarden session.
    bwSession:
      /^(signin|passkey)$/.test(o.args[0]) && (o.vault || loadConfig().vault) === "bw"
        ? process.env.BW_SESSION
        : undefined,
  }
  const closing = /^(close|done|stop)$/.test(o.args[0])
  let note = "",
    starts = 0,
    stops = 0
  for (;;) {
    let r: Reply
    try {
      r = await ask(sock, req, 0, SILENCE)
    } catch (e: any) {
      // A reply lost once the request went is not asked for again: the command may have run.
      if (e.code === "LOST" || e.code === "SILENT") {
        const why =
          e.code === "LOST"
            ? readNote(profile)
            : `The command may have run: check with snapshot. Its log: ${logOf(profile)}`
        return { code: 1, out: [note, "✗ " + e.message, why].filter(Boolean).join("\n") }
      }
      // Only a failed connect proves there was no listener and nothing was sent.
      if (e.code !== "ECONNREFUSED" && e.code !== "ENOENT") throw e
      if (closing) return { code: 0, out: `✓ Nothing was open on ${profile}.` }
      if (++starts > 3) break
      ensureDirs()
      note ||= readNote(profile)
      const from = Date.now()
      const failed = await start(profile, o.show)
      if (failed) return { code: 1, out: (note ? note + "\n" : "") + failed }
      req.started = Date.now() - from
      continue
    }
    if (r.again !== true) return note ? { ...r, out: note + "\n" + r.out } : r
    // The stopping server explicitly said it ran nothing. Wait for it to leave.
    if (++stops === 3) break
    for (const end = Date.now() + 20000; Date.now() < end && (await listening(sock));) await pause(200)
  }
  return { code: 1, out: `✗ Could not reach the ${profile} browser. Its log: ${logOf(profile)}` }
}

/** One line per running browser. */
export async function status(): Promise<string> {
  ensureDirs()
  const socks = fs.readdirSync(RUN).filter((f) => f.endsWith(".sock"))
  const results = await Promise.all(
    socks.map(async (f) => {
      const profile = f.slice(0, -5)
      try {
        return (await ask(socketOf(profile), { session: "", args: ["status"], cwd: "/" }, 5000)).out
      } catch {
        // Only the server can safely remove its socket.
        return undefined
      }
    }),
  )
  const lines = results.filter((line) => line !== undefined)
  const { scripts } = await import("./script.ts")
  return [...lines, ...scripts()].join("\n") || "No browser is running."
}

export async function profiles(args: string[]): Promise<Reply> {
  ensureDirs()
  const [op, name] = args
  if (op === "add" || op === "remove") {
    if (!name || slug(name) !== name || name === FRESH)
      return { code: 1, out: `✗ profiles ${op} <name>: lower-case letters, digits, dots and dashes.` }
    if (op === "add") {
      fs.mkdirSync(profileDir(name), { recursive: true, mode: 0o700 })
      return {
        code: 0,
        out: `✓ Profile ${name} is ready. Sign it in: pagehand --profile ${name} signin "<vault item>"`,
      }
    }
    if (!profileNames().includes(name)) return { code: 1, out: `✗ No profile named ${name}.` }
    if (await listening(socketOf(name))) return { code: 1, out: `✗ ${name} is running. Close it first.` }
    fs.rmSync(profileDir(name), { recursive: true, force: true })
    return { code: 0, out: `✓ Removed profile ${name} and its sign-ins.` }
  }
  if (op) return { code: 1, out: "✗ profiles | profiles add <name> | profiles remove <name>" }
  const names = profileNames()
  if (!names.length) return { code: 0, out: "No profiles yet. Make one: pagehand profiles add <name>" }
  const out: string[] = []
  for (const n of names) out.push(n + ((await listening(socketOf(n))) ? "  (running)" : ""))
  return { code: 0, out: out.join("\n") }
}
