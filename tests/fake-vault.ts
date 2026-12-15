// A stand-in for bw and rbw, enough for pagehand's adapters: it reads its items from $FAKE_VAULT.
//   node fake-vault.ts bw|rbw <args>
import fs from "node:fs"

const [which, ...args] = process.argv.slice(2)
const {
  items = [],
  locked = false,
  session = "",
} = JSON.parse(fs.readFileSync(process.env.FAKE_VAULT!, "utf8")) as {
  items: any[]
  locked: boolean
  session?: string
}
const byId = (id: string) => items.find((i) => i.id === id || i.name === id)
const say = (x: unknown) => process.stdout.write(typeof x === "string" ? x + "\n" : JSON.stringify(x))
const no = (msg: string) => {
  process.stderr.write(msg + "\n")
  process.exit(1)
}

if (which === "bw") {
  const [a, b, id] = args
  if (a === "status") say({ status: locked || (session && process.env.BW_SESSION !== session) ? "locked" : "unlocked" })
  else if (locked || (session && process.env.BW_SESSION !== session)) no("Vault is locked.")
  else if (a === "list" && b === "items") say(items)
  else if (a === "get" && b === "item") say(byId(id) || no("Not found."))
  else if (a === "get" && b === "totp") say(byId(id)?.login?.totp ? "123456" : no("No TOTP."))
  else no("fake bw: " + args.join(" "))
} else {
  const [a, b, c] = args
  if (a === "unlocked") process.exit(locked ? 1 : 0)
  else if (locked) no("rbw is locked")
  else if (a === "list" && b === "--raw")
    say(items.map((i) => ({ id: i.id, name: i.name, uris: (i.login?.uris || []).map((u: any) => u.uri) })))
  else if (a === "get" && b === "--raw") {
    const i = byId(c) || no("no entry")
    say({ id: i.id, name: i.name, data: i.login })
  } else if (a === "code") say(byId(b)?.login?.totp ? "123456" : no("no totp"))
  else no("fake rbw: " + args.join(" "))
}
