import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { HELP } from "../src/help.ts"

test("help after the command never opens a profile or dispatches the command", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pagehand-help-"))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  for (const flags of [["--help"], ["open", "--help"], ["--session", "demo", "close", "-h"], ["profiles", "--help"]]) {
    const result = spawnSync(process.execPath, [cli, ...flags], {
      env: { ...process.env, HOME: home, PAGEHAND_HOME: home },
      encoding: "utf8",
      timeout: 5000,
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, HELP)
    assert.deepEqual(fs.readdirSync(home), [])
  }
})
