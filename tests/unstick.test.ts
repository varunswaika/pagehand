// unstick: a tab whose navigation never commits is asked to stop, and the browser can then be attached over CDP.
import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { devtoolsPort, unstick } from "../src/unit.ts"
import { browserPath } from "./helpers.ts"

test("unstick leaves a browser with a hanging tab one that connectOverCDP attaches to", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-unstick-"))
  // A page that never answers, so its tab stays in a navigation that never commits.
  const hang = http.createServer(() => {})
  await new Promise<void>((ok) => hang.listen(0, "127.0.0.1", ok))
  const ctx = await chromium.launchPersistentContext(dir, {
    executablePath: browserPath(),
    args: ["--remote-debugging-port=0"],
  })
  try {
    const p = await ctx.newPage()
    void p.goto(`http://127.0.0.1:${(hang.address() as AddressInfo).port}/`).catch(() => {})
    const port = await devtoolsPort(dir)
    assert.match(port, /^\d+$/)
    await unstick(port)
    const b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 15000 })
    assert.ok(b.contexts()[0].pages().length >= 1)
    await b.close()
  } finally {
    await ctx.close().catch(() => {})
    hang.closeAllConnections()
    hang.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
