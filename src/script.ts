// pagehand server: a plain headless Chromium for a script's own Playwright, served by Playwright's own launchServer, so
// a script keeps its page API (one command a step would make every check slower) and this command still owns the start,
// the profile folder and the end. Each server's folder is its TMPDIR, where Playwright makes the profile, with a note
// beside it of who started it. A folder whose server is gone, killed say, goes at the next start.
import fs from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"
import { NAME } from "./addon.ts"
import { RUN } from "./config.ts"

/** Where script servers keep their folders: in the run folder, which is in memory where the system has one. */
export const SCRIPTS = path.join(RUN, "scripts")

const clock = (t: number) => new Date(t).toTimeString().slice(0, 5)

/** server [--playwright <dir>] ['<launch options JSON>']: prints the endpoint, and runs until stdin closes or a signal. */
export async function scriptServer(rest: string[], dir = SCRIPTS): Promise<{ code: number; out: string } | void> {
  rest = [...rest]
  let from = process.cwd()
  if (rest[0] === "--playwright") {
    from = rest[1] || ""
    rest.splice(0, 2)
  }
  let options: object
  try {
    options = rest.length ? JSON.parse(rest.join(" ")) : {}
  } catch {
    return { code: 1, out: `✗ The launch options are one JSON object: ${NAME()} server '{"args":["--disable-gpu"]}'` }
  }
  let pw: any
  const require = createRequire(path.join(path.resolve(from), "x.js"))
  for (const name of ["playwright-core", "playwright"]) {
    try {
      pw = require(require.resolve(name, { paths: [from] }))
      break
    } catch {
      /* the next name */
    }
  }
  if (!pw)
    return {
      code: 1,
      out: `✗ No Playwright found from ${from}. Run it from the script's folder, or name one: ${NAME()} server --playwright <dir>`,
    }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const f of fs.readdirSync(dir)) {
    const pid = Number(f.replace(/\.json$/, ""))
    try {
      process.kill(pid, 0)
    } catch {
      fs.rmSync(path.join(dir, f), { recursive: true, force: true })
    }
  }
  const own = path.join(dir, String(process.pid)),
    note = own + ".json"
  fs.mkdirSync(own, { mode: 0o700 })
  fs.writeFileSync(note, JSON.stringify({ pid: process.pid, cwd: process.cwd(), at: Date.now() }), { mode: 0o600 })
  process.env.TMPDIR = own
  const gone = () => {
    fs.rmSync(own, { recursive: true, force: true })
    fs.rmSync(note, { force: true })
  }
  let server: any
  const end = async () => {
    try {
      await server?.close()
    } catch {
      /* already closed */
    }
    gone()
    process.exit(0)
  }
  process.stdin.on("end", end).on("error", end).resume()
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, end)
  try {
    server = await pw.chromium.launchServer({ headless: true, ...options })
  } catch (e: any) {
    gone()
    return { code: 1, out: `✗ Chromium would not start: ${String(e?.message || e).split("\n")[0]}` }
  }
  process.stdout.write(server.wsEndpoint() + "\n")
}

/** One line per script server still running. */
export function scripts(dir = SCRIPTS): string[] {
  const lines: string[] = []
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json")) : []) {
    try {
      const n = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"))
      process.kill(n.pid, 0)
      lines.push(`script ${n.pid}: started ${clock(n.at)} from ${n.cwd}`)
    } catch {
      /* gone, or not a note */
    }
  }
  return lines
}
