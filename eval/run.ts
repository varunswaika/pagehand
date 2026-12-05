// Prepares and grades one pass of the eval. An agent per task is given prompt.txt and does the task with the browser
// command named there: a wrapper that runs the add-on (or pagehand) on a home of the eval's own.
//   node eval/run.ts prep <root> <pass> <driver> <guide.md> <site url>   folders, prompts, wrapper, saved login
//   node eval/run.ts grade <root> <pass>                                 one line a task, then the pass rate
// The site runs on its own: NONCE=<the pass's nonce> node eval/site.ts <port> <root>/<pass>/site.jsonl
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"

const [cmd, root, pass, driver, guide, site] = process.argv.slice(2)
const at = path.join(root, pass)

if (cmd === "prep") {
  const nonce = crypto.randomBytes(3).toString("hex")
  process.env.NONCE = nonce
  const { TASKS } = await import("./tasks.ts")
  const { USER, PASSWORD } = await import("./site.ts")
  const home = path.join(root, "home")
  fs.mkdirSync(path.join(home, "logins"), { recursive: true, mode: 0o700 })
  fs.mkdirSync(at, { recursive: true })
  fs.writeFileSync(path.join(at, "nonce"), nonce)
  // The saved test login the app tasks name. The site is local and the password a test one.
  fs.writeFileSync(
    path.join(home, "logins", "demo.json"),
    JSON.stringify({ url: `${site}/app/login`, username: USER, password: PASSWORD }),
    { mode: 0o600 },
  )
  // Sessions idle a minute are parked, so a task's pauses meet parking. The wrapper checks for idle sessions every
  // 5 seconds, not 30, so a 90-second pause always meets it.
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ parkMinutes: 1 }))
  const bin = path.join(root, "bin", "browser")
  fs.mkdirSync(path.dirname(bin), { recursive: true })
  fs.writeFileSync(
    bin,
    `#!/bin/bash
# The eval's browser: the work browser on the eval's own home. Signed-in profiles and the vault are not part of it.
for a in "$@"; do case "$a" in --profile|-p|signin|sign-in|passkey) echo "✗ Not in this test: $a. Only the work browser is here." >&2; exit 1;; esac; done
export BROWSER_HOME=${home} PAGEHAND_HOME=${home} BROWSER_UNIT=browser-test-eval PAGEHAND_SWEEP_MS=5000
exec node ${driver} "$@"
`,
    { mode: 0o755 },
  )
  const text = fs.readFileSync(guide, "utf8").replace(/^---[^]*?---\n/, "")
  for (const t of TASKS) {
    const dir = path.join(at, t.id)
    fs.mkdirSync(dir, { recursive: true })
    for (const [f, body] of Object.entries(t.files || {}))
      fs.writeFileSync(path.join(dir, f), body, { mode: f.endsWith(".sh") ? 0o755 : 0o644 })
    const sid = `${t.id}-${pass}`
    const ask = t.ask.replaceAll("{site}", site).replaceAll("{dir}", dir)
    fs.writeFileSync(
      path.join(dir, "prompt.txt"),
      `You are an agent on a Linux machine. Do the task below with the browser command, as its guide (after the task) says.

- In this test the browser command is ${bin}: use that path wherever the guide says \`browser\`. Only the work browser
  (no --profile) is here.
- Pass --session ${sid} on every browser command.
- Your folder for files is ${dir}.
- Use the browser command for the site, not curl or other fetching tools.
- When you are done, write one line, RESULT: then your answer (or "done" when there is nothing to answer), to
  ${dir}/result.txt, for example: echo 'RESULT: 42' > ${dir}/result.txt. Close your session. Then reply with that
  line, and one short line on anything in the command's output or guide that confused you or cost you a step.

Task: ${ask}

--- The guide ---
${text}`,
    )
  }
  console.log(`pass ${pass}: ${TASKS.length} tasks in ${at}, nonce ${nonce}, browser ${bin}`)
} else if (cmd === "grade") {
  process.env.NONCE = fs.readFileSync(path.join(at, "nonce"), "utf8").trim()
  const { TASKS } = await import("./tasks.ts")
  const log = path.join(at, "site.jsonl")
  const posts = fs.existsSync(log)
    ? fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : []
  const runs = path.join(root, "home", "runs")
  const lines = fs.existsSync(runs)
    ? fs.readdirSync(runs).flatMap((f) => fs.readFileSync(path.join(runs, f), "utf8").split("\n"))
    : []
  let passed = 0
  for (const t of TASKS) {
    const dir = path.join(at, t.id)
    const rf = path.join(dir, "result.txt")
    const result = fs.existsSync(rf)
      ? fs
          .readFileSync(rf, "utf8")
          .replace(/^[^]*?RESULT:\s*/, "")
          .trim()
      : ""
    const why = (() => {
      try {
        return t.grade({ posts, result, dir })
      } catch (e) {
        return `grader: ${(e as Error).message}`
      }
    })()
    // The run log's lines: time, profile, session, verb, code, ms, class.
    // A park is the driver's own line, not a command: it is counted apart.
    const all = lines.map((l) => l.split(" ")).filter((w) => w[2] === `${t.id}-${pass}`)
    const mine = all.filter((w) => w[3] !== "park")
    const parked = all.length - mine.length
    const failed = mine.filter((w) => w[4] !== "0").length
    if (!why) passed++
    console.log(
      `${why ? "✗" : "✓"} ${t.id.padEnd(18)} ${String(mine.length).padStart(3)} cmds ${String(failed).padStart(2)} failed${parked ? ` ${parked} parked` : ""}  ${why}`,
    )
  }
  console.log(`${passed}/${TASKS.length} passed`)
} else {
  console.error("node eval/run.ts prep|grade …")
  process.exit(1)
}
