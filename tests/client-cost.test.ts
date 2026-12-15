import assert from "node:assert/strict"
import childProcess, { execFile } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { after, test, type TestContext } from "node:test"
import { setTimeout as pause } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ph-client-"))
after(() => fs.rmSync(home, { recursive: true, force: true }))
process.env.PAGEHAND_HOME = home
process.env.PAGEHAND_SILENCE_MS = "250"
const { send, status } = await import("../src/client.ts")
const sock = path.join(home, "run", "fresh.sock")
fs.mkdirSync(path.dirname(sock))
const run = (cmd: string) => send({ session: "test", args: [cmd], human: false, show: false })

async function mockServer(t: TestContext, reply: (c: net.Socket) => void) {
  const count = { connections: 0, commands: 0 }
  const server = net.createServer((c) => {
    count.connections++
    c.once("data", () => {
      count.commands++
      reply(c)
    })
  })
  server.listen(sock)
  await once(server, "listening")
  t.after(() => server.close())
  return count
}

test("each warm command uses one connection, including close", async (t) => {
  const count = await mockServer(t, (c) => c.end('{"code":0,"out":"ok"}'))
  for (const cmd of ["title", "snapshot", "close", "done", "stop"]) {
    assert.deepEqual(await run(cmd), { code: 0, out: "ok" })
    assert.equal(count.connections, count.commands)
  }
  assert.equal(count.commands, 5)
})

test("closing an absent server never starts it", async () => {
  for (const cmd of ["close", "done", "stop"])
    assert.deepEqual(await run(cmd), { code: 0, out: "✓ Nothing was open on fresh." })
})

test("a cold server that declines the command allows a replacement to run it", async (t) => {
  let commands = 0
  const spawn = t.mock.method(childProcess, "spawn", () => {
    const server = net.createServer((c) => {
      c.once("data", () => {
        if (++commands === 1) {
          server.close()
          c.end('{"code":1,"out":"stopping","again":true}')
        } else c.end('{"code":0,"out":"ok"}')
      })
    })
    t.after(() => {
      if (server.listening) server.close()
    })
    return server.listen(sock)
  })
  syncBuiltinESMExports()
  t.after(() => {
    spawn.mock.restore()
    syncBuiltinESMExports()
  })
  fs.writeFileSync(path.join(home, "run", "fresh.note"), "previous stop")
  assert.deepEqual(await run("title"), { code: 0, out: "previous stop\nok" })
  assert.equal(commands, 2)
  assert.equal(spawn.mock.callCount(), 2)
})

test("heartbeat and a UTF-8 character split across reads", async (t) => {
  const bytes = Buffer.from('{"code":0,"out":"🌻"}')
  const split = bytes.indexOf("🌻") + 2
  await mockServer(t, async (c) => {
    c.write(" ")
    c.write(bytes.subarray(0, split))
    await pause(20)
    c.end(bytes.subarray(split))
  })
  assert.deepEqual(await run("title"), { code: 0, out: "🌻" })
})

test("lost and silent replies never replay the command", async (t) => {
  let silent = false
  const count = await mockServer(t, (c) => (silent ? c.write(" ") : c.end('{"code":')))
  assert.match((await run("click")).out, /stopped before it answered/)
  silent = true
  assert.match((await run("click")).out, /may have run/)
  assert.equal(count.commands, 2)
})

test("a failed status reply leaves the live socket reachable", async (t) => {
  let broken = true
  await mockServer(t, (c) => c.end(broken ? "" : '{"code":0,"out":"running"}'))
  await status()
  broken = false
  assert.equal(await status(), "running")
})

test("the CLI drains large UTF-8 replies to a pipe", async (t) => {
  const out = "🌻".repeat(150000)
  await mockServer(t, (c) => c.end(JSON.stringify({ code: 0, out })))
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "snapshot"], {
    env: { PAGEHAND_HOME: home },
    timeout: 5000,
  })
  assert.equal(stdout.length, out.length + 1)
  assert.equal(stdout, out + "\n")
})

test("signin and passkey receive the client's bw session; other commands do not", async (t) => {
  const previous = process.env.BW_SESSION
  process.env.BW_SESSION = "fixture-only"
  t.after(() => {
    if (previous === undefined) delete process.env.BW_SESSION
    else process.env.BW_SESSION = previous
  })
  const seen: boolean[] = []
  const server = net.createServer((c) =>
    c.once("data", (d) => {
      seen.push(JSON.parse(d.toString()).bwSession === "fixture-only")
      c.end('{"code":0,"out":"ok"}')
    }),
  )
  server.listen(sock)
  await once(server, "listening")
  t.after(() => server.close())
  for (const [cmd, vault] of [
    ["open", "bw"],
    ["signin", "rbw"],
    ["passkey", "bw"],
  ] as const)
    await send({ profile: "fresh", session: "test", args: [cmd], vault, human: false, show: false })
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ vault: "bw" }))
  try {
    await run("passkey")
    await run("snapshot")
  } finally {
    fs.rmSync(path.join(home, "config.json"))
  }
  assert.deepEqual(seen, [false, true, true, true, false])
})
