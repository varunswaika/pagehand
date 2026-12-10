// A launcher with an add-on, for the tests: each hook does what hooks.json in PAGEHAND_HOME says, for the verb it names.
//   { "on": "click", "before": "hang", "after": 5000, "answered": "hang", "more": 10000, "moreLast": 10000, "solo": true }
import fs from "node:fs"
import path from "node:path"
import { use } from "../src/addon.ts"

const plan = (): Record<string, any> => {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.PAGEHAND_HOME!, "hooks.json"), "utf8"))
  } catch {
    return {}
  }
}
// "hang" never answers; a number answers after that many milliseconds.
const act = (what: unknown, verb: string): Promise<void> =>
  !what || (plan().on && plan().on !== verb)
    ? Promise.resolve()
    : new Promise((ok) => (what === "hang" ? 0 : setTimeout(ok, Number(what))))

use({
  oneDriver: () => !!plan().solo,
  async before(kit, s, req) {
    await act(plan().before, req.args[0])
  },
  async after(kit, s, req, out) {
    if (plan().more && (!plan().on || plan().on === req.args[0])) kit.more(s, plan().more)
    await act(plan().after, req.args[0])
    return { code: 0, out }
  },
  async answered(kit, s, req, r) {
    if (plan().moreLast && (!plan().on || plan().on === req.args[0])) kit.more(s, plan().moreLast)
    await act(plan().answered, req.args[0])
    return r
  },
})
const { main } = await import("../src/cli.ts")
await main(process.argv.slice(2))
