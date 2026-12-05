// The eval's local site: one page per task, each needing a browser (script-drawn content, a sign-in, a dialog, a frame,
// a download), and a log of every form the site received, which the grader reads. NONCE makes each run's answers its
// own, so an answer cannot come from an earlier run.
//   node eval/site.ts <port> <log.jsonl>
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"

export const NONCE = process.env.NONCE || "0000"
const n = (k: number) => String(((parseInt(NONCE, 36) * 7919 + k * 104729) % 90000) + 10000)
/** A number from NONCE and k, spread evenly, for picking one of a few. */
const h = (k: number) => crypto.createHash("sha1").update(`${NONCE}:${k}`).digest().readUInt32BE(0)

// What a page shows, made from NONCE, so the grader knows the answers.
export const REPORT = Array.from({ length: 30 }, (_, i) => ({
  region: ["North", "South", "East", "West"][h(i) % 4],
  amount: (Number(n(i + 40)) % 900) + 100,
}))
export const PRODUCTS = Array.from({ length: 27 }, (_, i) => ({
  name: `Product ${i + 1}`,
  sale: h(i + 80) % 3 === 0,
}))
export const ORDERS = Array.from({ length: 12 }, (_, i) => ({
  id: `ORD-${n(i + 120)}`,
  total: (Number(n(i + 140)) % 5000) / 10,
}))
export const FEED = Array.from(
  { length: 60 },
  (_, i) =>
    `Item ${i + 1}: ${["Fern", "Moss", "Reed", "Sage", "Wren"][Number(n(i + 200)) % 5]} ${n(i + 260).slice(0, 3)}`,
)
export const CODE = `K-${n(300)}`
export const ACCOUNT = `ACC-${n(301)}`
export const TRAIL = `Home / Loans / L-${n(302)} / Edit`
export const USER = "demo@example.com",
  PASSWORD = "Eval-Pass-42"
export const ROUTES = ["loans", "clients", "firm", "reports", "settings", "help"]
export const H1 = Object.fromEntries(
  ROUTES.map((r, i) => [
    r,
    { fontSize: `${24 + (Number(n(i + 400)) % 6) * 2}px`, marginTop: `${(Number(n(i + 410)) % 5) * 8}px` },
  ]),
)

const page = (title: string, body: string, head = "") =>
  `<!doctype html><html lang=en><head><meta charset=utf-8><title>${title}</title>${head}</head><body>${body}</body></html>`
const json = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c")

function pdf(): Buffer {
  const text = `Broker pack ${NONCE}`
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length + 30} >>\nstream\nBT /F1 14 Tf 20 100 Td (${text}) Tj ET\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ]
  let out = "%PDF-1.4\n"
  const at: number[] = []
  objs.forEach((o, i) => {
    at.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const x = out.length
  out +=
    `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` +
    at.map((a) => `${String(a).padStart(10, "0")} 00000 n \n`).join("")
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`
  return Buffer.from(out)
}

const APP_NAV = `<nav><a href=/app/loans>Loans</a> · <a href=/app/firm>Firm</a> · <a href=/app/resources>Resources</a></nav>`
function app(route: string, title: string, body: string) {
  const h = H1[route] || { fontSize: "28px", marginTop: "16px" }
  return page(
    title,
    `${APP_NAV}<h1>${title}</h1>${body}`,
    `<style>body{font-family:sans-serif} h1{font-size:${h.fontSize};margin-top:${h.marginTop}}</style>`,
  )
}

export function start(port: number, logFile: string) {
  let loads = 0
  const archived = new Set<string>()
  let profile = { name: "Sam Lee", city: "Perth" }
  let zone = "UTC"
  const record = (what: string, data: unknown) =>
    fs.appendFileSync(logFile, JSON.stringify({ at: Date.now(), what, data }) + "\n")
  const signedIn = (q: http.IncomingMessage) => /(^|; )sid=ok/.test(q.headers.cookie || "")
  return http
    .createServer((q, r) => {
      const u = new URL(q.url || "/", "http://x")
      const send = (
        code: number,
        body: string | Buffer,
        type = "text/html; charset=utf-8",
        extra: Record<string, string> = {},
      ) => {
        r.writeHead(code, { "content-type": type, "cache-control": "no-store", ...extra })
        r.end(body)
      }
      if (q.method === "POST") {
        const chunks: Buffer[] = []
        q.on("data", (c) => chunks.push(c))
        q.on("end", () => {
          const raw = Buffer.concat(chunks)
          const type = q.headers["content-type"] || ""
          let data: any = raw.toString()
          if (type.includes("urlencoded")) data = Object.fromEntries(new URLSearchParams(data))
          else if (type.includes("json")) data = JSON.parse(data || "{}")
          else if (type.includes("multipart")) data = { size: raw.length, body: raw.toString("latin1").slice(0, 2000) }
          if (u.pathname === "/archive") archived.add(data.task)
          if (u.pathname === "/profile") profile = { name: String(data.name), city: String(data.city) }
          if (u.pathname === "/settings") zone = String(data.tz)
          if (u.pathname === "/login" || u.pathname === "/app/login") {
            const ok = data.email === USER && data.password === PASSWORD
            record(u.pathname, { ok })
            return ok
              ? send(302, "", "text/plain", {
                  location: u.pathname === "/login" ? "/account" : "/app/loans",
                  "set-cookie": "sid=ok; Path=/; HttpOnly",
                })
              : send(200, page("Sign in", "<p role=alert>Wrong email or password.</p><a href=/login>Try again</a>"))
          }
          record(u.pathname, data)
          return send(200, page("Saved", `<h1>Saved</h1><p>Thanks, your ${u.pathname.slice(1)} was received.</p>`))
        })
        return
      }
      switch (u.pathname) {
        case "/":
          return send(200, page("Eval site", "<h1>Eval site</h1>"))
        // 1. A contact form.
        case "/contact":
          return send(
            200,
            page(
              "Contact us",
              `<h1>Contact us</h1><form method=post action=/contact>
            <label>Full name <input name=name required></label><br><label>Email <input name=email type=email required></label><br>
            <label>Topic <select name=topic><option>General</option><option>Billing</option><option>Technical support</option></select></label><br>
            <label><input type=checkbox name=newsletter value=yes> Send me the newsletter</label><br>
            <label>Message <textarea name=message></textarea></label><br><button>Send message</button></form>`,
            ),
          )
        // 2. A table drawn by script.
        case "/report":
          return send(
            200,
            page(
              "Sales report",
              `<h1>Sales report</h1><table id=t><thead><tr><th>#</th><th>Region</th><th>Amount ($)</th></tr></thead><tbody></tbody></table>
            <script>setTimeout(() => { const rows = ${json(REPORT)}; document.querySelector('#t tbody').innerHTML = rows.map((r, i) => '<tr><td>' + (i + 1) + '</td><td>' + r.region + '</td><td>' + r.amount + '</td></tr>').join('') }, 600)</script>`,
            ),
          )
        // 3. Pages turned by script.
        case "/products":
          return send(
            200,
            page(
              "Products",
              `<h1>Products</h1><ul id=list></ul><p id=where></p><button id=prev>Previous</button> <button id=next>Next</button>
            <script>const all = ${json(PRODUCTS)}; let at = 0; const per = 10;
            function draw() { list.innerHTML = all.slice(at, at + per).map(p => '<li>' + p.name + (p.sale ? ' <span class=tag>On sale</span>' : '') + '</li>').join(''); where.textContent = 'Page ' + (at / per + 1) + ' of ' + Math.ceil(all.length / per); next.disabled = at + per >= all.length; prev.disabled = at === 0 }
            next.onclick = () => { at += per; draw() }; prev.onclick = () => { at -= per; draw() }; draw()</script>`,
            ),
          )
        // 4. A custom dropdown.
        case "/settings":
          return send(
            200,
            page(
              "Settings",
              `<h1>Settings</h1><p>Time zone</p>
            <div id=tz role=combobox tabindex=0 aria-expanded=false aria-controls=opts aria-label="Time zone">${zone}</div>
            <ul id=opts role=listbox hidden>${["UTC", "Australia/Perth", "Australia/Sydney", "Europe/Berlin", "America/Chicago"].map((z) => `<li role=option>${z}</li>`).join("")}</ul>
            <button id=save>Save settings</button><p id=msg></p>
            <script>tz.onclick = () => { opts.hidden = !opts.hidden; tz.setAttribute('aria-expanded', !opts.hidden) };
            for (const o of opts.children) o.onclick = () => { tz.textContent = o.textContent; opts.hidden = true; tz.setAttribute('aria-expanded', false) };
            save.onclick = async () => { await fetch('/settings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tz: tz.textContent }) }); msg.textContent = 'Saved.' }</script>`,
            ),
          )
        // 5. A delete that asks first.
        case "/items":
          return send(
            200,
            page(
              "Saved items",
              `<h1>Saved items</h1><ul>${["Draft letter", "Old invoice", "Holiday photos"].map((i) => `<li>${i} <button data-i="${i}">Delete</button></li>`).join("")}</ul><p id=msg></p>
            <script>for (const b of document.querySelectorAll('button')) b.onclick = async () => { if (!confirm('Delete ' + b.dataset.i + '?')) return;
            await fetch('/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ item: b.dataset.i }) }); b.parentElement.remove(); msg.textContent = 'Deleted ' + b.dataset.i }</script>`,
            ),
          )
        // 6. A link that opens a new tab.
        case "/share":
          return send(
            200,
            page(
              "Share",
              `<h1>Share</h1><p>Your access code opens in a new tab.</p><a href=/code target=_blank rel=noopener onclick="this.href='/code?t='+Date.now()">Show my access code</a>`,
            ),
          )
        case "/code":
          if (!u.searchParams.get("t")) return send(403, page("Forbidden", "<h1>Open this from the Share page.</h1>"))
          return send(
            200,
            page(
              "Access code",
              `<h1>Access code</h1><p>Your code is <b id=c></b></p><script>c.textContent = ${json(CODE)}</script>`,
            ),
          )
        // 7. A form in a frame.
        case "/embed":
          return send(
            200,
            page(
              "Order lookup",
              `<h1>Order lookup</h1><p>Enter your reference below.</p><iframe src=/frame-form style="width:500px;height:160px"></iframe>`,
            ),
          )
        case "/frame-form":
          return send(
            200,
            page(
              "Lookup",
              `<form method=post action=/frame><label>Reference <input name=ref></label> <button>Look up</button></form>`,
            ),
          )
        // 8. A download made in the page.
        case "/export":
          return send(
            200,
            page(
              "Orders",
              `<h1>Orders</h1><p>${ORDERS.length} orders this month.</p><button id=dl>Export CSV</button>
            <script>dl.onclick = () => { const rows = ${json(ORDERS)}; const csv = 'id,total\\n' + rows.map(r => r.id + ',' + r.total.toFixed(2)).join('\\n');
            const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'orders.csv'; a.click() }</script>`,
            ),
          )
        // 9. An upload.
        case "/upload":
          return send(
            200,
            page(
              "Upload a receipt",
              `<h1>Upload a receipt</h1><form method=post action=/upload enctype=multipart/form-data><label>Receipt <input type=file name=receipt></label> <button>Upload</button></form>`,
            ),
          )
        // 10. A sign-in.
        case "/login":
          return send(
            200,
            page(
              "Sign in",
              `<h1>Sign in</h1><form method=post action=/login><label>Email <input name=email type=email></label><br><label>Password <input name=password type=password></label><br><button>Sign in</button></form>`,
            ),
          )
        case "/account":
          if (!signedIn(q)) return send(302, "", "text/plain", { location: "/login" })
          return send(
            200,
            page(
              "Your account",
              `<h1>Your account</h1><p>Account number: <span id=a></span></p><script>a.textContent = ${json(ACCOUNT)}</script>`,
            ),
          )
        // 11. A dashboard whose chart draws after load.
        case "/dashboard":
          return send(
            200,
            page(
              "Dashboard",
              `<h1>Dashboard</h1><div id=chart style="display:flex;align-items:flex-end;gap:6px;height:300px"></div><div style="height:1600px;background:linear-gradient(#eef,#fee)"></div>
            <script>let i = 0; const t = setInterval(() => { const b = document.createElement('div'); b.style.cssText = 'width:30px;background:#36c;height:' + (40 + i * 20) + 'px'; chart.append(b); if (++i === 12) { clearInterval(t); chart.dataset.done = 1 } }, 150)</script>`,
            ),
          )
        // 12. A page that is an error state with a 200.
        case "/clients/42":
          return send(200, page("Client", `<h1>We can't find that client</h1><p>It may have been archived.</p>`))
        // 13. A feed that loads more as it scrolls. Ten items fill more than a screen, so only a scroll loads more.
        case "/feed":
          return send(
            200,
            page(
              "Feed",
              `<h1>Feed</h1><ol id=f></ol><p id=more>Loading more…</p>
            <script>const all = ${json(FEED)}; let at = 0; function more() { for (const x of all.slice(at, at + 10)) { const li = document.createElement('li'); li.textContent = x; li.style.minHeight = '120px'; f.append(li) } at += 10; if (at >= all.length) document.querySelector('#more').textContent = 'The end.' }
            more(); new IntersectionObserver(e => { if (e[0].isIntersecting && at < all.length) setTimeout(more, 400) }).observe(document.querySelector('#more'))</script>`,
            ),
          )
        // 14. A form that redraws itself on each change. A reload shows what was saved.
        case "/profile":
          return send(
            200,
            page(
              "Profile",
              `<h1>Profile</h1><div id=form></div><p id=msg></p>
            <script>const s = ${json(profile)};
            function draw() { form.innerHTML = '<label>Display name <input id=name></label><br><label>City <input id=city></label><br><button id=save>Save profile</button>';
              document.getElementById('name').value = s.name; document.getElementById('city').value = s.city; for (const k of ['name', 'city']) document.getElementById(k).onchange = e => { s[k] = e.target.value; draw() };
              save.onclick = async () => { await fetch('/profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(s) }); msg.textContent = 'Saved.' } }
            draw()</script>`,
            ),
          )
        // 15. Rows whose buttons share a name and change order on each load (the parked-session task). An archived row says so.
        case "/tasks": {
          loads++
          const rows = ["Task A", "Task B", "Task C"]
          const order = loads % 2 ? rows : [rows[2], rows[0], rows[1]]
          return send(
            200,
            page(
              "Tasks",
              `<h1>Tasks</h1><table>${order.map((t) => `<tr><td>${t}</td><td>${archived.has(t) ? "Archived" : `<button data-t="${t}" class=arc>Archive</button>`}</td></tr>`).join("")}</table><p id=msg></p>
            <script>for (const b of document.querySelectorAll('.arc')) b.onclick = async () => { await fetch('/archive', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: b.dataset.t }) }); msg.textContent = 'Archived ' + b.dataset.t }</script>`,
            ),
          )
        }
        // The app tasks: a signed-in app with loans, a firm's clients and a resources page.
        case "/app/login":
          return send(
            200,
            page(
              "Sign in",
              `<h1>Sign in</h1><form method=post action=/app/login><label>Email <input name=email type=email></label><br><label>Password <input name=password type=password></label><br><button>Sign in</button></form>`,
            ),
          )
        case "/app/broker-pack.pdf":
          if (!signedIn(q)) return send(302, "", "text/plain", { location: "/app/login" })
          return send(200, pdf(), "application/pdf", { "content-disposition": "attachment; filename=broker-pack.pdf" })
      }
      if (u.pathname.startsWith("/app/")) {
        if (!signedIn(q)) return send(302, "", "text/plain", { location: "/app/login" })
        const route = u.pathname.split("/")[2]
        if (u.pathname === "/app/loans")
          return send(
            200,
            app(
              "loans",
              "Loans",
              `<table><tr><th>Loan</th><th>Client</th><th></th></tr>${[302, 303, 304].map((k, i) => `<tr><td>L-${n(k)}</td><td>${["Ada Park", "Ben Cho", "Cy Diaz"][i]}</td><td><a href=/app/loans/L-${n(k)}/edit>Edit</a></td></tr>`).join("")}</table><div style="height:1400px"></div>`,
            ),
          )
        const edit = u.pathname.match(/^\/app\/loans\/(L-\d+)\/edit$/)
        if (edit)
          return send(
            200,
            app(
              "loans",
              "Edit loan",
              `<nav aria-label=Breadcrumb class=trail><span></span></nav><form><label>Amount <input value=450000></label></form>
            <script>document.querySelector('.trail span').textContent = 'Home / Loans / ${edit[1]} / Edit'</script>`,
            ),
          )
        if (u.pathname === "/app/firm")
          return send(200, app("firm", "Firm", `<p>Your firm.</p><a href=/app/firm/clients>Clients</a>`))
        if (u.pathname === "/app/firm/clients")
          return send(
            200,
            app(
              "clients",
              "Clients",
              `<ul><li><a href=/app/clients/c-${n(500)}>Dana Ng</a></li><li><a href=/app/clients/c-${n(501)}>Eli Ford</a></li></ul>`,
            ),
          )
        if (u.pathname.startsWith("/app/clients/"))
          return send(
            200,
            app("clients", "We can't find that client", `<p>Check the address, or go back to Clients.</p>`),
          )
        if (u.pathname === "/app/resources")
          return send(
            200,
            app(
              "help",
              "Resources",
              `<p>Documents for brokers.</p><a href=/app/broker-pack.pdf download>Download the broker pack (PDF)</a>`,
            ),
          )
        if (ROUTES.includes(route))
          return send(200, app(route, route[0].toUpperCase() + route.slice(1), `<p>The ${route} page.</p>`))
      }
      return send(404, page("Not found", "<h1>Not found</h1>"))
    })
    .listen(port, "127.0.0.1")
}

if (import.meta.url === `file://${process.argv[1]}`) {
  start(Number(process.argv[2]), process.argv[3])
  console.log(`eval site on ${process.argv[2]}, nonce ${NONCE}`)
}
