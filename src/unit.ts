// A system Chromium in a systemd user unit of its own, for an add-on's backend on Linux. The unit caps its memory and
// outlives the server that started it, and the server drives the browser over the DevTools port. Every value that makes
// the browser one machine's own (its flags, the unit's limits, the environment) comes from the caller.
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { pause } from "./human.ts"

export const systemctl = (...a: string[]) =>
  (spawnSync("systemctl", ["--user", ...a], { encoding: "utf8" }).stdout || "").trim()

/** Whether this machine runs user units at all. */
export const hasUnits = () => spawnSync("systemctl", ["--user", "show-environment"], { stdio: "ignore" }).status === 0

/** The names after `<prefix>-` of the active units that start so. */
export const activeUnits = (prefix: string) =>
  systemctl("list-units", `${prefix}-*.service`, "--state=active", "--no-legend", "--plain")
    .split("\n")
    .filter(Boolean)
    .map((l) => l.split(".service")[0].slice(prefix.length + 1))

/**
 * The memory a unit holds now, in MB: each process's proportional share (PSS) plus what it has in swap. The unit's own
 * count also holds the page cache, which the kernel gives back when it needs to, so it says more than the browser costs.
 */
export function unitMB(unit: string): number {
  let kb = 0
  try {
    const group = systemctl("show", unit, "-p", "ControlGroup", "--value")
    for (const pid of fs.readFileSync(`/sys/fs/cgroup${group}/cgroup.procs`, "utf8").split("\n").filter(Boolean))
      try {
        for (const m of fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8").matchAll(/^(?:Pss|SwapPss):\s+(\d+)/gm))
          kb += Number(m[1])
      } catch {
        // gone since the list was read
      }
  } catch {
    // no unit: the count below
  }
  return (
    Math.round(kb / 1024) ||
    Math.round(Number(systemctl("show", unit, "-p", "MemoryCurrent", "--value")) / 1048576) ||
    0
  )
}

/** Every process of a Chromium on this profile folder. */
export function holders(dir: string): number[] {
  const flag = `--user-data-dir=${dir}`,
    out: number[] = []
  for (const pid of fs.readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue
    // Chromium rewrites its title, so its arguments are parted by spaces as often as by NULs. A profile's path has neither.
    try {
      if (` ${fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ")} `.includes(` ${flag} `))
        out.push(Number(pid))
    } catch {
      /* gone */
    }
  }
  return out
}

/** Stops every Chromium on the profile folder, in whatever unit or scope holds it, kills what is still there after five
 * seconds, and returns how many processes would not go. Chromium moves its main process out of the unit it starts in,
 * into a scope of its own, so stopping the unit alone can leave the browser running. And the unit waits for all of its
 * own: a crash handler that ignores SIGTERM keeps it stopping, and a new start under its name failing, for 90 seconds. */
export async function clear(unit: string, dir: string): Promise<number> {
  const units = new Set([`${unit}.service`])
  for (const pid of holders(dir)) {
    let u = ""
    try {
      u = fs.readFileSync(`/proc/${pid}/cgroup`, "utf8").trim().split("/").pop() || ""
    } catch {
      /* gone */
    }
    if (u === `${unit}.service` || /^app-org\.chromium\.Chromium-\d+\.scope$/.test(u)) units.add(u)
  }
  const up = () =>
    holders(dir).length > 0 ||
    /^(active|activating|deactivating|reloading)$/.test(
      systemctl("show", `${unit}.service`, "-p", "ActiveState", "--value"),
    )
  const gone = async () => {
    for (let i = 0; i < 100 && up(); i++) await pause(50)
    return !up()
  }
  for (const u of units) systemctl("stop", "--no-block", u)
  if (await gone()) return 0
  for (const u of units) systemctl("kill", "--signal=SIGKILL", u)
  for (const pid of holders(dir))
    try {
      process.kill(pid, "SIGKILL")
    } catch {
      /* gone */
    }
  await gone()
  return holders(dir).length
}

export interface Launch {
  /** The unit's name, without .service. */
  unit: string
  /** The profile folder. */
  dir: string
  /** The Chromium to run, by path or by name on PATH. */
  executable: string
  /** Chromium's flags, past the profile folder and the DevTools port. */
  flags?: string[]
  /** Addresses to open. */
  urls?: string[]
  /** The unit's properties, such as MemoryMax=2G. */
  properties?: string[]
  /** The browser's environment. */
  env?: Record<string, string>
  /** Starts from an empty folder: what was in it goes, once its browser has stopped. */
  empty?: boolean
  /** Runs once the folder is ready and before the browser starts: to write its settings, say. */
  prepare?: () => void
}

/** A free loopback port, not 0: Chrome marks a browser driven over port 0 or a pipe as automated. */
async function freeLoopbackPort(): Promise<number> {
  for (let i = 0; i < 20; i++) {
    const port = await new Promise<number>((ok) => {
      const s = net.createServer()
      s.on("error", () => ok(0))
      s.listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port
        s.close(() => ok(p))
      })
    })
    if (port > 0) return port
  }
  return 0
}

/** Starts Chromium in its unit, first stopping any still on the folder. Throws when it will not start. */
export async function launch(o: Launch) {
  const left = await clear(o.unit, o.dir)
  if (left) throw new Error(`${left} Chromium processes on ${o.dir} would not stop.`)
  if (o.empty) fs.rmSync(o.dir, { recursive: true, force: true })
  fs.mkdirSync(o.dir, { recursive: true, mode: 0o700 })
  // With their browser gone, its lock files would only make the next one think the folder is in use.
  for (const f of fs.readdirSync(o.dir))
    if (/^Singleton|^DevToolsActivePort$|^\.devtools-port$/.test(f)) fs.rmSync(path.join(o.dir, f), { force: true })
  o.prepare?.()
  const port = await freeLoopbackPort()
  const flags = [`--user-data-dir=${o.dir}`, `--remote-debugging-port=${port || 1}`, ...(o.flags || [])]
  const r = spawnSync(
    "systemd-run",
    [
      "--user",
      "--collect",
      "--quiet",
      `--unit=${o.unit}`,
      ...(o.properties || []).flatMap((x) => ["-p", x]),
      ...Object.entries(o.env || {}).flatMap(([k, v]) => ["-E", `${k}=${v}`]),
      o.executable,
      ...flags,
      ...(o.urls || []),
    ],
    { encoding: "utf8" },
  )
  if (r.status) throw new Error(`Chromium would not start: ${(r.stderr || r.error?.message || "").trim()}`)
  // A fixed port leaves no DevToolsActivePort file behind, so keep the chosen one beside it.
  if (port) fs.writeFileSync(path.join(o.dir, ".devtools-port"), String(port), { mode: 0o600 })
}

/** The DevTools port of the browser on the folder, once it is up; "" after `ms`. */
export async function devtoolsPort(dir: string, ms = 30000): Promise<string> {
  for (const end = Date.now() + ms; Date.now() < end;) {
    try {
      const port = fs.readFileSync(path.join(dir, "DevToolsActivePort"), "utf8").split("\n")[0]
      if (port) return port
    } catch {
      /* not yet */
    }
    try {
      const port = fs.readFileSync(path.join(dir, ".devtools-port"), "utf8").trim()
      if (
        port &&
        (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(500) })
          .then((r) => r.ok)
          .catch(() => false))
      )
        return port
    } catch {
      /* not yet */
    }
    await pause(25)
  }
  return ""
}

/** Asks each tab of the browser on a DevTools port to stop loading if it does not answer, as a person presses Esc. A tab
 * stuck in a navigation that never commits answers nothing, and connectOverCDP waits on every tab, so it would time out
 * while the browser itself answers. Call it before connecting. */
export async function unstick(port: string | number): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(5000) })
  const ws = new WebSocket(((await res.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl)
  const waiting = new Map<number, (r: any) => void>()
  let id = 0
  await new Promise((ok, no) => {
    ws.onopen = ok
    ws.onerror = no
  })
  ws.onmessage = (m) => {
    const r = JSON.parse(String(m.data))
    waiting.get(r.id)?.(r)
  }
  // An answer, or null after three seconds.
  const send = (method: string, params = {}, sessionId?: string) =>
    new Promise<any>((ok) => {
      const i = ++id
      const timer = setTimeout(() => ok(null), 3000)
      waiting.set(i, (r) => {
        clearTimeout(timer)
        ok(r)
      })
      ws.send(JSON.stringify({ id: i, method, params, sessionId }))
    })
  try {
    const all: { type: string; targetId: string }[] = (await send("Target.getTargets"))?.result?.targetInfos || []
    for (const t of all.filter((t) => t.type === "page")) {
      const sid = (await send("Target.attachToTarget", { targetId: t.targetId, flatten: true }))?.result?.sessionId
      if (!sid) continue
      if (!(await send("Page.getFrameTree", {}, sid))) await send("Page.stopLoading", {}, sid)
      await send("Target.detachFromTarget", { sessionId: sid })
    }
  } finally {
    ws.close()
  }
}
