#!/usr/bin/env node
// pagehand: the command. Reads the flags, then hands the command to the profile's server (see server.ts).
import fs from "node:fs"
import { fileURLToPath } from "node:url"
import { addon } from "./addon.ts"
import { profiles, send, status } from "./client.ts"

function fail(msg: string, code = 1): never {
  process.stderr.write(msg + "\n")
  process.exit(code)
}

export async function main(argv: string[]) {
  // Only the server loads Playwright, so each command starts quickly.
  if (argv[0] === "__serve")
    return (await import("./server.ts")).serve(argv[1], argv[2] === "show", argv[3] ? { tag: argv[3] } : {})
  // A launcher's add-on may run the command line its own way.
  if (addon.cli) return addon.cli(argv)
  let profile: string | undefined,
    session = process.env.PAGEHAND_SESSION || "default",
    show = false,
    human = false,
    ads = false,
    vault: "rbw" | "bw" | undefined
  const args: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    // Flags come before the command; after it, everything is the command's own.
    if (args.length) args.push(a)
    else if (a === "--profile" || a === "-p") profile = argv[++i] || fail("--profile <name>")
    else if (a === "--session" || a === "-s") session = argv[++i] || fail("--session <name>")
    else if (a === "--vault") {
      const v = argv[++i]
      if (v !== "rbw" && v !== "bw") fail("--vault rbw|bw")
      vault = v
    } else if (a === "--show") show = true
    else if (a === "--human") human = true
    else if (a === "--ads") ads = true
    else if (a === "-h" || a === "--help") args.push("help")
    else if (a === "-v" || a === "--version") args.push("version")
    else if (a.startsWith("-")) fail(`Unknown flag: ${a}. Run pagehand help.`)
    else args.push(a)
  }
  // Names other browser tools use for the same verb.
  const ALIAS: Record<string, string> = { goto: "open", navigate: "open", key: "press", done: "close", stop: "close" }
  if (args[0] && ALIAS[args[0]]) args[0] = ALIAS[args[0]]
  const cmd = args[0]
  // Reserve only the first argument. Later positions can contain literal text.
  if (!cmd || cmd === "help" || args[1] === "--help" || args[1] === "-h")
    return void process.stdout.write((await import("./help.ts")).HELP)
  if (cmd === "version") {
    const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"))
    return void process.stdout.write(version + "\n")
  }
  if (cmd === "status") return void process.stdout.write((await status()) + "\n")
  if (cmd === "server") {
    const r = await (await import("./script.ts")).scriptServer(args.slice(1))
    if (r) fail(r.out, r.code)
    return
  }
  if (cmd === "stats") {
    const { stats } = await import("./runlog.ts")
    return void process.stdout.write(stats(Math.max(1, Number(args[1]) || 7)) + "\n")
  }
  if (cmd === "profiles") {
    const r = await profiles(args.slice(1))
    ;(r.code ? process.stderr : process.stdout).write(r.out + "\n")
    process.exit(r.code)
  }
  if (!/^[\w.-]{1,64}$/.test(session)) fail("--session <name>: letters, digits, dots and dashes.")
  // A script for eval, or fill-form's JSON, can come on stdin, so it needs no quoting.
  const at = cmd === "eval" && args[1] === "--main" ? 2 : 1
  if ((cmd === "eval" || cmd === "fill-form") && args[at] === "--stdin")
    args.splice(at, args.length, fs.readFileSync(0, "utf8"))
  const r = await send({ profile, session, show, human, ads, vault, args })
  if (r.aside) process.stderr.write(r.aside.replace(/\n?$/, "\n"))
  // 0 and 5 and up are answers to act on, so they go to stdout; a failure (1 to 3) goes to stderr.
  if (r.out) (r.code === 0 || r.code >= 5 ? process.stdout : process.stderr).write(r.out + "\n")
  // Let piped output drain before exiting.
  process.exitCode = r.code
}

// Run as the command, not loaded by a launcher.
if (import.meta.main ?? (!!process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)))
  main(process.argv.slice(2)).catch((e) => fail("✗ " + (e?.message || e)))
