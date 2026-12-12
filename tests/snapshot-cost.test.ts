import assert from "node:assert/strict"
import { test } from "node:test"
import { snapshot } from "../src/look.ts"
import { diffLines, lineOf, parse, where } from "../src/snapshot.ts"

test("snapshot keeps escaped names, boxes, pointer actions and frame refs", () => {
  const [link, control] = parse(
    [
      '- link "A \\"quote\\"" [ref=f2e1] [active]:',
      "  - /url: /one",
      '  - generic "More" [ref=f4e2] [cursor=pointer] [box=-1,0,3.5,4]',
    ].join("\n"),
  )
  assert.equal(link.name, 'A "quote"')
  assert.equal(lineOf(link), 'link "A \\"quote\\"" [ref=e1] /url: /one')
  assert.equal(control.ref, "f4e2")
  assert.equal(control.act, true)
  assert.deepEqual(control.box, [-1, 0, 3.5, 4])
})

test("repeated buttons share a scan for context, even when the label comes last", () => {
  const buttons = Array.from({ length: 1000 }, (_, i) => `  - button "Edit" [ref=e${i}]`)
  let reads = 0
  const items = parse(["- group:", ...buttons, "  - text: Archive"].join("\n")).map((item) => ({
    ...item,
    get pad() {
      reads++
      return item.pad
    },
  }))
  const near = where(items)
  assert.equal(near.size, buttons.length)
  assert.equal(near.get(items[1]), "Archive")
  assert.equal(near.get(items[buttons.length]), "Archive")
  assert.ok(reads < 12 * items.length)
})

test("context depends on which control repeats and stays inside the nearest group", () => {
  const items = parse(
    [
      '- group "Outer":',
      "  - row:",
      '    - button "Edit" [ref=e1]',
      '    - button "Delete" [ref=e2]',
      '  - group "Edit":',
      '    - button "Edit" [ref=e3]',
      '    - button "Delete" [ref=e4]',
    ].join("\n"),
  )
  assert.deepEqual([...where(items).values()], ["Delete", "Edit", "Outer", "Edit"])
})

test("diff matches the earliest copies and preserves the order of leftover lines", () => {
  const a = ["top", "a", "b", "a", "c", "x", "a"]
  const b = ["top", "x", "a", "x", "y", "a"]
  assert.deepEqual(diffLines(a, b), { gone: ["b", "c", "a"], added: ["x", "y"] })
  assert.deepEqual(diffLines(a, a.slice()), { gone: [], added: [] })
  assert.deepEqual(diffLines(a, [...a, "x"]), { gone: [], added: ["x"] })
})

test("interactive diff tracks only shown controls and refreshes ref uniqueness", async () => {
  const group = ["- group [ref=f2e1]:", '  - button "Edit" [ref=f2e2]', "  - text: A"]
  let raw = [...group, '  - button "Edit" [ref=f2e3]'].join("\n")
  const page = {
    frames: () => [],
    evaluate: async () => "doc",
    ariaSnapshot: async () => raw,
  } as unknown as Parameters<typeof snapshot>[1]
  const s = {} as Parameters<typeof snapshot>[0]
  await snapshot(s, page, ["-i"])
  assert.equal(s.refInfo.get("e2")?.uniq, false)
  assert.equal(s.refInfo.get("e3")?.uniq, false)
  raw = [...group, '  - button "Save" [ref=f5e4]', '  - generic "More" [ref=f2e5] [cursor=pointer]'].join("\n")
  assert.equal(await snapshot(s, page, ["-i", "--diff"]), '- button "Edit" [ref=e3]\n+ button "Save" [ref=f5e4]')
  assert.deepEqual([...s.known], ["e2", "e3", "f5e4"])
  assert.equal(s.refInfo.get("e2")?.uniq, true)
  assert.match(await snapshot(s, page, ["-i"]), /generic "More" \[ref=e5\]\*/)
})
