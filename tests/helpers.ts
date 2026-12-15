// A pagehand of its own for each test file: its own PAGEHAND_HOME in the temp folder, so no real profile or browser is
// touched, and a fake vault on PATH when a test needs one.
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright"

export const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const FAKE = fileURLToPath(new URL("./fake-vault.ts", import.meta.url))

/** The Chromium Playwright installed, else PAGEHAND_CHROMIUM, else the system's. */
export function browserPath(): string | undefined {
  if (fs.existsSync(chromium.executablePath())) return undefined
  for (const p of [process.env.PAGEHAND_CHROMIUM, "/usr/bin/chromium", "/usr/bin/chromium-browser"])
    if (p && fs.existsSync(p)) return p
  return undefined
}

export interface Ran {
  code: number
  out: string
  err: string
  /** stdout and stderr together. */
  all: string
}

export interface Home {
  dir: string
  /** The environment its commands run in. */
  env: NodeJS.ProcessEnv
  run: (...args: string[]) => Promise<Ran>
  /** Sets the fake vault's items, whether it is locked, and a BW_SESSION it requires. */
  vault: (items: any[], locked?: boolean, session?: string) => void
  end: () => Promise<void>
}

export function home(config: Record<string, unknown> = {}, env: Record<string, string> = {}): Home {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-"))
  const exe = browserPath()
  fs.writeFileSync(
    path.join(dir, "config.json"),
    JSON.stringify({ ...(exe ? { executablePath: exe } : {}), ...config }),
  )
  const bin = path.join(dir, "bin")
  fs.mkdirSync(bin)
  for (const name of ["bw", "rbw"])
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${name} "$@"\n`, {
      mode: 0o755,
    })
  const vaultFile = path.join(dir, "vault.json")
  const full: NodeJS.ProcessEnv = {
    ...process.env,
    PAGEHAND_HOME: dir,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    FAKE_VAULT: vaultFile,
    ...env,
  }
  delete full.BW_SESSION
  delete full.PAGEHAND_SESSION
  const run = (...args: string[]) =>
    new Promise<Ran>((ok) => {
      const c = spawn(process.execPath, [CLI, ...args], { env: full, cwd: dir })
      let out = "",
        err = "",
        all = ""
      c.stdout.on("data", (d) => ((out += d), (all += d)))
      c.stderr.on("data", (d) => ((err += d), (all += d)))
      c.on("close", (code) => ok({ code: code ?? 1, out, err, all }))
    })
  return {
    dir,
    env: full,
    run,
    vault: (items, locked = false, session = "") =>
      fs.writeFileSync(vaultFile, JSON.stringify({ items, locked, session }), { mode: 0o600 }),
    async end() {
      // Each server holds its pid in its start lock. SIGTERM stops its browser.
      const runDir = path.join(dir, "run")
      const pids = fs.existsSync(runDir)
        ? fs
            .readdirSync(runDir)
            .filter((f) => f.endsWith(".lock"))
            .map((f) => Number(fs.readFileSync(path.join(runDir, f), "utf8")))
        : []
      // Only a server of this home is signalled: a lock left by one that died may name a pid another process has since.
      const own = pids.filter((pid) => serves(pid, dir))
      for (const pid of own) {
        try {
          process.kill(pid, "SIGTERM")
        } catch {
          /* gone */
        }
      }
      for (const end = Date.now() + 15000; Date.now() < end && own.some((pid) => serves(pid, dir));)
        await new Promise((r) => setTimeout(r, 200))
      for (const pid of own.filter((pid) => serves(pid, dir))) process.kill(pid, "SIGKILL")
      fs.rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** Whether a process is a pagehand of this home: it runs with this PAGEHAND_HOME. Where /proc can't say, whether it lives. */
function serves(pid: number, dir: string): boolean {
  if (!pid || !alive(pid)) return false
  try {
    return fs.readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(`PAGEHAND_HOME=${dir}`)
  } catch (e: any) {
    return e.code === "ENOENT" && !fs.existsSync("/proc/self/environ")
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
