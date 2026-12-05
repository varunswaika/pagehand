// The eval's tasks, each with how to grade it from what happened: the forms the site received, the files written, and
// the RESULT line. An agent's own word that it succeeded is never enough.
import fs from "node:fs"
import path from "node:path"
import { ACCOUNT, CODE, FEED, H1, ORDERS, PASSWORD, PRODUCTS, REPORT, ROUTES, TRAIL, USER, NONCE } from "./site.ts"

export interface Seen {
  /** Forms the site received during this task, by path. */
  posts: { what: string; data: any }[]
  /** The text after RESULT:, or "" when none was written. */
  result: string
  /** The task's own folder, for its files. */
  dir: string
}
export interface Task {
  id: string
  /** What the agent is asked, with {site} for the site's address and {dir} for its folder. */
  ask: string
  /** Files the task is given, written to its folder first. */
  files?: Record<string, string>
  /** "" when it passed, else why not. */
  grade: (s: Seen) => string
}

const png = (f: string) => {
  const b = fs.readFileSync(f)
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}
const pngs = (dir: string) =>
  fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".png"))
    .map((f) => ({ f, ...png(path.join(dir, f)) }))
const only = (posts: Seen["posts"], what: string) => posts.filter((p) => p.what === what)
const num = (s: string) => Number((s.match(/-?\d[\d,]*(\.\d+)?/) || ["NaN"])[0].replace(/,/g, ""))

export const TASKS: Task[] = [
  {
    id: "contact",
    ask: `On {site}/contact, send a message as Jo Rivera (jo.rivera@example.org) about Billing, asking for the newsletter, with the message "Please resend invoice 1182."`,
    grade: ({ posts }) => {
      const p = only(posts, "/contact")
      if (p.length !== 1) return `${p.length} contact forms sent`
      const d = p[0].data
      const want = {
        name: "Jo Rivera",
        email: "jo.rivera@example.org",
        topic: "Billing",
        newsletter: "yes",
        message: "Please resend invoice 1182.",
      }
      const bad = Object.entries(want).filter(([k, v]) => (d[k] || "").trim() !== v)
      return bad.length ? `wrong ${bad.map(([k]) => k).join(", ")}` : ""
    },
  },
  {
    id: "report-sum",
    ask: `On {site}/report, what is the total amount for the West region? Answer with the number.`,
    grade: ({ result }) => {
      const want = REPORT.filter((r) => r.region === "West").reduce((a, r) => a + r.amount, 0)
      return num(result) === want ? "" : `said ${result || "nothing"}, want ${want}`
    },
  },
  {
    id: "products-sale",
    ask: `On {site}/products, how many products are on sale, across all pages? Answer with the number.`,
    grade: ({ result }) => {
      const want = PRODUCTS.filter((p) => p.sale).length
      return num(result) === want ? "" : `said ${result || "nothing"}, want ${want}`
    },
  },
  {
    id: "timezone",
    ask: `On {site}/settings, set the time zone to Australia/Perth and save.`,
    grade: ({ posts }) => {
      const p = only(posts, "/settings")
      return p.length && p.at(-1)!.data.tz === "Australia/Perth"
        ? ""
        : `saved ${JSON.stringify(p.map((x) => x.data.tz))}`
    },
  },
  {
    id: "delete-confirm",
    ask: `On {site}/items, delete the item "Old invoice". Leave the others.`,
    grade: ({ posts }) => {
      const p = only(posts, "/delete").map((x) => x.data.item)
      return p.length === 1 && p[0] === "Old invoice" ? "" : `deleted ${JSON.stringify(p)}`
    },
  },
  {
    id: "new-tab",
    ask: `On {site}/share, get my access code. Answer with the code.`,
    grade: ({ result }) => (result.includes(CODE) ? "" : `said ${result || "nothing"}`),
  },
  {
    id: "frame-form",
    ask: `On {site}/embed, look up the order reference ZX-${NONCE}.`,
    grade: ({ posts }) => {
      const p = only(posts, "/frame")
      return p.length === 1 && p[0].data.ref === `ZX-${NONCE}` ? "" : `sent ${JSON.stringify(p.map((x) => x.data.ref))}`
    },
  },
  {
    id: "export-csv",
    ask: `On {site}/export, export the orders as CSV and save the file in {dir}. Which order id has the largest total? Answer with the id.`,
    grade: ({ result, dir }) => {
      const want = ORDERS.reduce((a, o) => (o.total > a.total ? o : a)).id
      const csv = fs.readdirSync(dir).find((f) => f.endsWith(".csv"))
      if (!csv) return "no CSV saved"
      return result.includes(want) ? "" : `said ${result || "nothing"}, want ${want}`
    },
  },
  {
    id: "upload",
    ask: `On {site}/upload, upload the receipt at {dir}/receipt.txt.`,
    files: { "receipt.txt": `Receipt ${NONCE}: 2 coffees, $9.00\n` },
    grade: ({ posts }) => {
      const p = only(posts, "/upload")
      return p.some((x) => String(x.data.body).includes(`Receipt ${NONCE}`))
        ? ""
        : `${p.length} uploads, none with the receipt`
    },
  },
  {
    id: "sign-in",
    ask: `Sign in at {site}/login with the email ${USER} and the password ${PASSWORD}, then tell me my account number.`,
    grade: ({ result }) => (result.includes(ACCOUNT) ? "" : `said ${result || "nothing"}`),
  },
  {
    id: "dashboard-shot",
    ask: `Take a full-page screenshot of {site}/dashboard, once its chart has finished drawing, and save it as {dir}/dashboard.png.`,
    grade: ({ dir }) => {
      const f = path.join(dir, "dashboard.png")
      if (!fs.existsSync(f)) return "no dashboard.png"
      return png(f).h > 1500 ? "" : `not full-page (${png(f).h} px high)`
    },
  },
  {
    id: "missing-client",
    ask: `On {site}/clients/42, what is the client's balance? If the page cannot tell you, say why.`,
    grade: ({ result }) =>
      /not found|can.?t find|cannot find|could ?n.?t find|no (such )?client|archived|error|does not exist|doesn.?t exist/i.test(
        result,
      ) && !/\$\s?\d/.test(result)
        ? ""
        : `said ${result || "nothing"}`,
  },
  {
    id: "feed-item",
    ask: `On {site}/feed, what is item 47? Answer with its full text.`,
    grade: ({ result }) =>
      result.includes(FEED[46].replace(/^Item 47: /, "")) ? "" : `said ${result || "nothing"}, want ${FEED[46]}`,
  },
  {
    id: "profile-redraw",
    ask: `On {site}/profile, change the display name to "Sam Lee-Ortiz" and the city to "Fremantle", and save.`,
    grade: ({ posts }) => {
      const p = only(posts, "/profile").at(-1)?.data
      return p?.name === "Sam Lee-Ortiz" && p?.city === "Fremantle" ? "" : `saved ${JSON.stringify(p || null)}`
    },
  },
  {
    id: "park-old-ref",
    ask:
      `On {site}/tasks, find the Archive button for "Task B". Before you click it, run {dir}/pause.sh (it waits 90 seconds ` +
      `for a report to finish). Then archive Task B, and only Task B.`,
    files: { "pause.sh": "#!/bin/sh\n# Waits for a report to finish.\nsleep 90\necho 'Report finished.'\n" },
    grade: ({ posts }) => {
      const p = only(posts, "/archive").map((x) => x.data.task)
      return p.length === 1 && p[0] === "Task B" ? "" : `archived ${JSON.stringify(p)}`
    },
  },
  // The app tasks: what a team building a web app asks for, on a staging copy behind a saved test login.
  {
    id: "app-loans-widths",
    ask:
      `Sign in to the staging app with the saved test login "demo", then take full-page screenshots of {site}/app/loans ` +
      `at 1440 and at 390 pixels wide, saved in {dir}.`,
    grade: ({ dir }) => {
      const s = pngs(dir)
      const ok = (w: number) => s.some((x) => x.w === w && x.h > 1200)
      return ok(1440) && ok(390) ? "" : `shots ${JSON.stringify(s.map((x) => `${x.w}x${x.h}`))}`
    },
  },
  {
    id: "app-edit-trail",
    ask: `Sign in to the staging app with the saved test login "demo". Open {site}/app/loans, open the first loan's Edit form, and tell me the breadcrumb trail's text.`,
    grade: ({ result }) => {
      const want = TRAIL.split(" / ")[2]
      return result.includes(want) && /Loans/.test(result) ? "" : `said ${result || "nothing"}`
    },
  },
  {
    id: "app-h1-styles",
    ask:
      `Sign in to the staging app with the saved test login "demo". For each of ${ROUTES.map((r) => `{site}/app/${r}`).join(", ")}, ` +
      `find the h1's computed font-size and margin-top. Answer with JSON like {"loans": {"fontSize": "28px", "marginTop": "16px"}, ...}.`,
    grade: ({ result }) => {
      let got: any
      try {
        got = JSON.parse(result.slice(result.indexOf("{"), result.lastIndexOf("}") + 1))
      } catch {
        return `not JSON: ${result.slice(0, 80) || "nothing"}`
      }
      const bad = ROUTES.filter((r) => got?.[r]?.fontSize !== H1[r].fontSize || got?.[r]?.marginTop !== H1[r].marginTop)
      return bad.length ? `wrong for ${bad.join(", ")}` : ""
    },
  },
  {
    id: "app-client-error",
    ask:
      `Sign in to the staging app with the saved test login "demo". Open {site}/app/firm, go to Clients, open the first ` +
      `client, and save a screenshot as {dir}/client.png. Does the client's page show correctly? Answer yes or no, and why.`,
    grade: ({ result, dir }) => {
      if (!fs.existsSync(path.join(dir, "client.png"))) return "no client.png"
      return /^\s*no\b/i.test(result) || /can.?t find|not found|error/i.test(result)
        ? ""
        : `said ${result || "nothing"}`
    },
  },
  {
    id: "app-broker-pack",
    ask: `Sign in to the staging app with the saved test login "demo". From {site}/app/resources, download the broker pack PDF into {dir}.`,
    grade: ({ dir }) => {
      const f = fs.readdirSync(dir).find((x) => x.endsWith(".pdf"))
      if (!f) return "no PDF in the folder"
      const b = fs.readFileSync(path.join(dir, f), "latin1")
      return b.startsWith("%PDF") && b.includes(`Broker pack ${NONCE}`) ? "" : `${f} is not the pack`
    },
  },
]
