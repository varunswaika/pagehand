import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { home } from "./helpers.ts"
import { ask } from "../src/client.ts"

test("concurrent final closes let the browser finish shutting down", async (t) => {
  const h = home()
  t.after(() => h.end())
  const names = ["a", "b", "c", "d"]
  for (const name of names) assert.equal((await h.run("--session", name, "title")).code, 0)
  const sock = path.join(h.dir, "run", "fresh.sock")
  const replies = await Promise.all(names.map((session) => ask(sock, { session, args: ["close"], cwd: h.dir }, 15000)))
  assert.ok(replies.every((r) => r.code === 0))
  assert.equal(replies.filter((r) => r.last).length, 1)
  assert.match(fs.readFileSync(path.join(h.dir, "run", "fresh.log"), "utf8"), /stop: closed/)
})
