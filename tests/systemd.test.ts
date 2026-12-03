// A Chromium in a systemd user unit: started, found by its folder, and stopped with nothing left. Skipped where the
// machine runs no user units (most CI runners).
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { chromium } from "playwright"
import { activeUnits, clear, devtoolsPort, hasUnits, holders, launch, unitMB } from "../src/unit.ts"
import { browserPath } from "./helpers.ts"

const skip = process.platform !== "linux" || !hasUnits() ? "no user systemd here" : false
const prefix = `pagehand-test-${process.pid}`

test("launch starts Chromium in its unit, and clear stops it and leaves nothing", { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-unit-"))
  const unit = `${prefix}-one`
  try {
    let prepared = false
    fs.writeFileSync(path.join(dir, "SingletonLock"), "")
    await launch({
      unit,
      dir,
      executable: browserPath() || chromium.executablePath(),
      // As Playwright starts it: CI runners such as Ubuntu's allow no sandbox to a browser they don't know.
      flags: ["--headless=new", "--no-first-run", "--no-sandbox"],
      properties: ["MemoryMax=1G"],
      env: { LANGUAGE: "en" },
      prepare: () => (prepared = !fs.existsSync(path.join(dir, "SingletonLock"))),
    })
    assert.ok(prepared, "the old lock went before prepare ran")
    assert.match(await devtoolsPort(dir), /^\d+$/)
    assert.deepEqual(activeUnits(prefix), ["one"])
    assert.ok(holders(dir).length > 0)
    assert.ok(unitMB(unit) > 0)
    assert.equal(await clear(unit, dir), 0)
    assert.deepEqual(holders(dir), [])
    assert.deepEqual(activeUnits(prefix), [])
  } finally {
    await clear(unit, dir)
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("a Chromium that is not there says why", { skip }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ph-unit-"))
  try {
    await assert.rejects(
      launch({ unit: `${prefix}-two`, dir, executable: "/nonexistent/chromium" }),
      /Chromium would not start: .*nonexistent/,
    )
    assert.deepEqual(activeUnits(prefix), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
