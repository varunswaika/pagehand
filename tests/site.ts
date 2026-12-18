// A fake local site for the tests: a form to snapshot, click and fill, pages that warn, a password and code sign-in,
// and a password and passkey sign-in. The passkey is a throwaway P-256 key made at start, in Bitwarden's own form, and
// each assertion is checked as a real site would: the signature, the challenge and origin, user present and verified,
// backup-eligible and backed up, and a sign count of 0.
import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"

export const USER = "tester",
  PASSWORD = "Test-Password-9",
  CODE = "123456"

const page = (title: string, body: string) =>
  `<!doctype html><html lang=en><title>${title}</title><body><h1>${title}</h1>${body}</body></html>`

const FONT = `<style>@font-face{font-family:Never;src:url(/never.woff2)}h1{font-family:Never,sans-serif}</style>`
const STUCK = `<button id=busy onclick="document.querySelector('#said').textContent='busy hit';const e=Date.now()+12000;while(Date.now()<e){}">Busy</button>
<button id=off disabled>Off</button><input id=slow aria-label=Slow onclick="const e=Date.now()+11000;while(Date.now()<e){}">
<div style="position:relative;display:inline-block"><button id=under>Under</button><div id=cover style="position:absolute;inset:0"></div></div>
<p id=said></p><script>window.EDITOR = { ready: true }</script>`

const ACTIONS = `<div id=form></div><button id=re>Re-render</button>
<div role=combobox id=cb aria-controls=lb aria-expanded=false tabindex=0>Pronouns: <span id=cbv>none</span></div>
<ul id=lb role=listbox hidden><li role=option>he/him</li><li role=option>they/them</li></ul>
<label>Colour <select id=col><option>Red</option><option value=b>Blue</option></select></label>
<label>Agree <input type=checkbox id=agree></label>
<label>Email <input id=email placeholder="you@example.com"></label>
<label>Pin <input type=password id=pin></label>
<button id=del>Delete</button><button id=ask>Name</button><button id=oops>Break</button><p id=out></p>
<button id=load>Load</button><button id=ping>Ping</button><p id=got></p>
<a href="/other" target=_blank>Other tab</a> <a href="/file.txt">Get file</a>
<table><tr><th>Name</th><th>Qty</th></tr><tr><td>Seeds</td><td>3</td></tr></table>
<iframe srcdoc="<button onclick=&quot;this.textContent='hit'&quot;>Inner</button>"></iframe>
<ul id=feed></ul><div style="height:600px"></div>
<script>
const state = { bio: 'old bio' };
function render() { form.innerHTML = '<label>Bio <input id=bio></label> <button id=save>Save</button>'; bio.value = state.bio; save.onclick = render; }
render(); re.onclick = render;
cb.onclick = () => { lb.hidden = !lb.hidden; cb.setAttribute('aria-expanded', !lb.hidden); };
for (const o of lb.children) o.onclick = () => { cbv.textContent = o.textContent; lb.hidden = true; };
del.onclick = () => { out.textContent = confirm('Delete?') ? 'deleted' : 'kept'; };
ask.onclick = () => { out.textContent = 'hello ' + prompt('Your name?'); };
oops.onclick = () => { setTimeout(() => { throw new Error('page broke') }) };
load.onclick = async () => { got.textContent = 'got ' + (await (await fetch('/data.json?q=private-words')).json()).n; };
ping.onclick = async () => { await fetch('/data.json?ping', { method: 'POST' }); got.textContent = 'pinged'; };
let n = 0; const more = () => { for (let i = 0; i < 10; i++) feed.insertAdjacentHTML('beforeend', '<li class=item><b>' + (++n) + '</b></li>'); };
more(); addEventListener('scroll', () => { if (innerHeight + scrollY > document.body.scrollHeight - 300) setTimeout(() => n < 30 && more(), 100); });
</script>`

export interface Site {
  url: string
  state: { signedIn: boolean; coded: boolean; keyed: boolean; saved: boolean }
  seen: string[]
  /** The throwaway passkey's private key, to check it never comes out. */
  keyValue: string
  /** Vault items in bw's form, for the fake vault. */
  items: any[]
  close: () => Promise<void>
}

export async function site(): Promise<Site> {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
  const keyValue = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url")
  const guid = crypto.randomUUID(),
    rawId = Buffer.from(guid.replace(/-/g, ""), "hex"),
    userHandle = crypto.randomBytes(16).toString("base64url")
  const state = { password: false, signedIn: false, coded: false, keyed: false, saved: false }
  const seen: string[] = []
  let challenge = ""

  // The page's half of a passkey request: asks for the key, posts what the authenticator signed.
  const ask = (then: string) => `<p id=st>waiting</p><script>
const b = x => btoa(String.fromCharCode(...new Uint8Array(x))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '');
const u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function key() {
  document.getElementById('st').textContent = 'asking';
  try {
    const c = await fetch('/pk/nonce').then(r => r.text());
    const a = await navigator.credentials.get({ publicKey: { challenge: u(c), rpId: 'localhost', userVerification: 'preferred',
      timeout: 60000, allowCredentials: [{ type: 'public-key', id: u('${rawId.toString("base64url")}') }] } });
    const r = a.response;
    const ok = await fetch('/pk/verify', { method: 'POST', body: JSON.stringify({ id: b(a.rawId), data: b(r.authenticatorData),
      client: b(r.clientDataJSON), sig: b(r.signature) }) }).then(r => r.text());
    document.getElementById('st').textContent = ok;
    if (ok === 'ok') location.href = '${then}';
  } catch (e) { document.getElementById('st').textContent = 'failed: ' + e.name; }
}
</script>`
  const signForm = (action: string) =>
    `<form method=post action="${action}"><label>Username <input name=username autocomplete=username></label>
     <label>Password <input type=password name=password autocomplete=current-password></label><button>Sign in</button></form>`

  const loads: Record<string, number> = {}
  const server = http.createServer((q, r) => {
    const url = new URL(q.url || "/", "http://localhost")
    const send = (code: number, html: string, head: Record<string, string> = {}) => {
      r.writeHead(code, { "content-type": "text/html; charset=utf-8", ...head })
      r.end(html)
    }
    let body = ""
    q.on("data", (d) => (body += d))
    q.on("end", () => {
      const form = new URLSearchParams(body)
      switch (url.pathname) {
        case "/form":
          return send(
            200,
            page(
              "Form",
              `<label>Name <input id=name></label> <button onclick="out.textContent = 'Hello, ' + document.getElementById('name').value">Greet</button>
               <p id=out></p><a href="/form?next=1">Next</a>`,
            ),
          )
        case "/fields":
          return send(
            200,
            page(
              "Fields",
              `<label>Email <input name=email value="person@example.test"></label>
               <label>Password <input type=password name=pw></label>
               <label>Code <input name=otp autocomplete="one-time-code"></label>
               <label>Short <input type=password name=short></label>
               <label>Note <input name=note value="plain words"></label>
               <button onclick="document.querySelector('input[name=pw]').type = 'text'">Show password</button>
               <iframe srcdoc="<label>Inner <input type=password value='Framed-Secret-77'></label>"></iframe>
               <div id=host></div>
               <script>host.attachShadow({ mode: 'open' }).innerHTML = "<label>Shadow <input type=password value='Shadow-Secret-55'></label>"</script>`,
            ),
          )
        // A form that redraws, a custom dropdown, dialogs, a slow fetch, a new tab, a download, a table, a list that
        // grows as it scrolls and a frame: what each action answers with.
        case "/actions":
          return send(200, page("Actions", ACTIONS))
        // A button whose page stays busy after the click, one that is disabled, one under a cover, and a global of
        // the page's own; and a web font that never loads.
        // A button that shows itself 6 s after the page loads, and counts its clicks.
        // Fast the first time, and ?ms slow each time after: a page that is slow to come back.
        case "/again": {
          const n = (loads[url.search] = (loads[url.search] || 0) + 1)
          return setTimeout(
            () => send(200, page("Again", `<p id=n>load ${n}</p>`)),
            n > 1 ? Number(url.searchParams.get("ms")) : 0,
          )
        }
        // Boxes named from outside: a label beside its box, one around it, and a role that says nothing yet.
        case "/labels":
          return send(
            200,
            page(
              "Labels",
              `<input type=checkbox id=a><label for=a id=la>Alpha</label>
               <label id=lb>Beta <input type=checkbox id=b></label>
               <span role=checkbox id=rc tabindex=0 onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') !== 'true')">Gamma</span>`,
            ),
          )
        case "/late":
          return send(
            200,
            page(
              "Late",
              `<button id=late style="display:none" onclick="this.dataset.n = +(this.dataset.n || 0) + 1">Late</button>
               <script>setTimeout(() => (document.querySelector('#late').style.display = ''), 6000)</script>`,
            ),
          )
        // A page that fetches what it shows: as it loads, a moment after a click, and long after one.
        case "/spa":
        case "/spa/next":
          return send(
            200,
            page(
              "Spa",
              `<p id=n>…</p><p id=spin>Saving</p>
               <button onclick="setTimeout(() => fetch('/data.json').then(r => r.json()).then(d => add('late', 'Loaded ' + d.n)), 250)">Load</button>
               <button onclick="setTimeout(() => { add('done', 'Saved at last'); spin.remove() }, 2500)">Save</button>
               <button onclick="setTimeout(() => history.pushState({}, '', '/spa/next'), 2500)">Go</button>
               <script>const add = (id, text) => { const e = document.createElement('p'); e.id = id; e.textContent = text; document.body.append(e) }
               fetch('/data.json').then(r => r.json()).then(d => { n.textContent = 'Count ' + d.n })</script>`,
            ),
          )
        // Checkboxes as sites draw them: a hidden input under its label's drawn box, an input under a cover, a
        // role=checkbox, a hidden input with no label, and a drawn box that takes no click.
        case "/boxes":
          return send(
            200,
            page(
              "Boxes",
              `<input type=checkbox id=news style="position:absolute;opacity:0;width:0;height:0"><label for=news><span>☐</span> News</label>
               <label style="position:relative;display:block">Terms <input type=checkbox id=terms><span style="position:absolute;inset:0"></span></label>
               <div role=checkbox id=dark aria-checked=false tabindex=0 onclick="this.setAttribute('aria-checked', this.getAttribute('aria-checked') !== 'true')">Dark</div>
               <input type=checkbox id=bare style="display:none">
               <div role=checkbox id=dead aria-checked=false>Dead</div><p id=plain>Plain</p>`,
            ),
          )
        case "/stuck":
          return send(200, page("Stuck", STUCK))
        case "/font":
          return send(200, page("Font", FONT))
        case "/never.woff2":
          return // never answered: the font stays loading
        case "/data.json":
          return setTimeout(() => send(200, '{"n":7}', { "content-type": "application/json" }), 500)
        case "/swap":
          // Two buttons whose order flips at each load, counted in localStorage, so a page reopened after a park
          // gives each ref a different button. A click is kept in the button's data-n.
          return send(
            200,
            page(
              "Swap",
              `<div id=box></div><div style="height:3000px"></div><script>
                 const n = Number(localStorage.loads || 0) + 1; localStorage.loads = n
                 for (const w of n % 2 ? ["Alpha", "Beta"] : ["Beta", "Alpha"]) {
                   const b = document.createElement("button"); b.textContent = w; b.dataset.n = 0
                   b.onclick = () => b.dataset.n++; box.append(b)
                 }</script>`,
            ),
          )
        case "/gone":
          return send(404, page("Clients", "<h1>We can't find that client</h1>").replace("<h1>Clients</h1>", ""))
        case "/oops":
          // An app's error state on a 200, as a single-page app shows one.
          return send(200, page("Something went wrong", ""))
        case "/redraw":
          // A form that keeps its values in script and draws itself again on each field's change, as some apps do.
          return send(
            200,
            page(
              "Redraw",
              `<div id=form></div><p id=out></p><script>const s = { name: 'Sam', city: 'Perth' };
              function draw() { form.innerHTML = '<label>Name <input id=n></label><label>City <input id=c></label><button id=save>Save</button>';
                n.value = s.name; c.value = s.city; n.onchange = (e) => { s.name = e.target.value; draw() }; c.onchange = (e) => { s.city = e.target.value; draw() };
                save.onclick = () => { out.textContent = s.name + ' / ' + s.city } }
              draw()</script>`,
            ),
          )
        case "/rows":
          // Rows whose buttons share a name, a file input, and a page too long to fit, so a browser that shows
          // scrollbars shows one.
          return send(
            200,
            page(
              "Rows",
              `<ul>${["Draft letter", "Old invoice"].map((t) => `<li>${t} <button>Delete</button></li>`).join("")}</ul>
              <label>Receipt <input type=file id=file></label><div style="height:3000px"></div>`,
            ),
          )
        case "/lazy":
          // A chart that draws a bar every 200 ms for 2 s after load, as a lazy chart does.
          return send(
            200,
            page(
              "Lazy",
              `<div id=chart></div><script>let n = 0; const t = setInterval(() => {
                 chart.insertAdjacentHTML("beforeend", "<div style='height:40px;background:#36c;margin:4px'></div>")
                 if (++n === 10) { clearInterval(t); chart.dataset.done = "1" } }, 200)</script>`,
            ),
          )
        case "/paint":
          // Paints late: a web font that answers after 0.3 s, and a green square 1.5 s after load. A field, and a tall page to scroll.
          return send(
            200,
            page(
              "Paint",
              `<style>@font-face{font-family:Slow;src:url(/slowfont)}body{margin:0;font-family:Slow,sans-serif}
               #sq{position:fixed;left:0;top:0;width:60px;height:60px;background:#fff}</style>
               <div id=sq></div><input id=q style="margin:70px 0 0 0"><div style="height:3000px"></div>
               <script>setTimeout(() => { sq.style.background = "rgb(0,200,0)"; sq.dataset.done = "1" }, 1500)</script>`,
            ),
          )
        case "/slowfont":
          return void setTimeout(() => send(404, "no"), 300)
        case "/other":
          return send(200, page("Other", "other"))
        case "/file.txt":
          return send(200, "seeds", {
            "content-type": "text/plain",
            "content-disposition": 'attachment; filename="seeds.txt"',
          })
        case "/cookie":
          return send(200, page("Cookie", ""), { "set-cookie": "kept=yes; Max-Age=3600; Path=/" })
        case "/429":
          return send(429, page("Slow down", "<p>Please wait.</p>"))
        case "/challenge":
          return send(200, page("One moment", "<p>Checking your browser.</p>"))
        case "/unusual":
          return send(200, page("Account", "<p>We noticed unusual activity on your account.</p>"))
        case "/hidden-alert":
          return send(
            200,
            page(
              "Settings",
              `<p>Saved.</p><div role=alert hidden>Too many requests, try again later.</div>
              <div role=dialog style="display:none">Unusual activity on your account.</div>`,
            ),
          )
        case "/article":
          return send(
            200,
            page("An article", `<p>${"Servers that are busy often say to try again later. ".repeat(60)}</p>`),
          )
        // A password, then an authenticator code.
        case "/login":
          if (q.method === "POST") {
            state.password = form.get("username") === USER && form.get("password") === PASSWORD
            return send(303, "", { location: state.password ? "/otp" : "/login?bad=1" })
          }
          return send(
            200,
            page(
              "Sign in",
              (url.searchParams.get("bad") ? "<p role=alert>Wrong password.</p>" : "") + signForm("/login"),
            ),
          )
        case "/otp":
          if (q.method === "POST") {
            state.coded = state.password && form.get("otp") === CODE
            state.signedIn = state.coded
            return send(303, "", { location: state.coded ? "/home" : "/otp" })
          }
          return send(
            200,
            page(
              "Two-step",
              `<form method=post><label>Code from your authenticator <input name=otp autocomplete=one-time-code inputmode=numeric></label><button>Verify</button></form>`,
            ),
          )
        case "/split-otp":
          return send(
            200,
            page(
              "Two-step",
              `<form onsubmit="event.preventDefault(); const v=[...document.querySelectorAll('input[maxlength]')].map(e=>e.value).join(''); document.body.innerHTML = v === '${CODE}' ? '<h1>Welcome</h1><p>Signed in as ${USER}.</p>' : '<p role=alert>Wrong code.</p>'"><label>Verification code <span>
               ${[...CODE].map((_, i) => `<input maxlength=1 aria-label="digit ${i + 1}">`).join("")}
               </span></label><button>Verify</button></form>`,
            ),
          )
        case "/home":
          return send(
            200,
            page(state.signedIn ? "Welcome" : "Not signed in", state.signedIn ? `<p>Signed in as ${USER}.</p>` : ""),
          )
        case "/signinoptions/login":
          if (q.method === "POST") {
            const ok = form.get("username") === USER && form.get("password") === PASSWORD
            return send(303, "", { location: ok ? "/signinoptions/passkeys" : "/signinoptions/login" })
          }
          return send(200, page("Sign in", signForm("/signinoptions/login")))
        case "/signinoptions/passkeys":
          return send(200, page("Settings", "<h1>Passkeys and security keys</h1><button>Create a passkey</button>"))
        // A password, then a passkey.
        case "/pk/login":
          if (q.method === "POST") {
            state.password = form.get("username") === USER && form.get("password") === PASSWORD
            return send(303, "", { location: state.password ? "/pk/2fa" : "/pk/login" })
          }
          return send(200, page("Sign in", signForm("/pk/login")))
        case "/pk/2fa":
          return send(
            200,
            page(
              "Two-step",
              "<p>Use your security key to finish signing in.</p>" + ask("/home") + "<script>key()</script>",
            ),
          )
        case "/pk/settings":
          return send(
            200,
            page(
              "Settings",
              "<p>Confirm with your key before this change.</p><button onclick=key()>Confirm with security key</button>" +
                ask("/pk/saved"),
            ),
          )
        case "/pk/saved":
          state.saved = state.keyed
          return send(200, page(state.saved ? "Saved" : "Not saved", ""))
        case "/pk/nonce":
          challenge = crypto.randomBytes(32).toString("base64url")
          return send(200, challenge, { "content-type": "text/plain" })
        case "/pk/verify":
          try {
            const a = JSON.parse(body),
              data = Buffer.from(a.data, "base64url"),
              client = Buffer.from(a.client, "base64url"),
              cd = JSON.parse(client.toString())
            const flags = data[32],
              count = data.readUInt32BE(33)
            const checks: Record<string, boolean> = {
              id: a.id === rawId.toString("base64url"),
              rp: data.subarray(0, 32).equals(crypto.createHash("sha256").update("localhost").digest()),
              type: cd.type === "webauthn.get",
              challenge: !!challenge && cd.challenge === challenge,
              origin: cd.origin === `http://localhost:${(server.address() as AddressInfo).port}`,
              up: !!(flags & 1),
              uv: !!(flags & 4),
              be: !!(flags & 8),
              bs: !!(flags & 16),
              count: count === 0,
              sig: crypto.verify(
                "sha256",
                Buffer.concat([data, crypto.createHash("sha256").update(client).digest()]),
                publicKey,
                Buffer.from(a.sig, "base64url"),
              ),
            }
            challenge = ""
            const bad = Object.keys(checks).filter((k) => !checks[k])
            seen.push(bad.length ? "bad: " + bad.join(",") : "good")
            if (!bad.length) {
              state.keyed = true
              if (state.password) state.signedIn = true
            }
            return send(200, bad.length ? "bad: " + bad.join(",") : "ok", { "content-type": "text/plain" })
          } catch (e: any) {
            seen.push("error " + e.message)
            return send(400, "error", { "content-type": "text/plain" })
          }
        default:
          return send(404, page("Not found", ""))
      }
    })
  })
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok))
  const port = (server.address() as AddressInfo).port
  const base = `http://localhost:${port}`
  const cred = (counter: number) => ({
    credentialId: guid,
    keyType: "public-key",
    keyAlgorithm: "ECDSA",
    keyCurve: "P-256",
    keyValue,
    rpId: "localhost",
    userHandle,
    userName: USER,
    counter: String(counter),
    rpName: "Test",
    discoverable: "false",
  })
  const item = (id: string, name: string, path: string, extra: Record<string, unknown>) => ({
    id,
    name,
    type: 1,
    login: { username: USER, password: PASSWORD, totp: null, uris: [{ uri: base + path }], ...extra },
  })
  const items = [
    item("11111111-1111-4111-8111-111111111111", "Code site", "/login", { totp: "otpauth://totp/test?secret=ABC" }),
    item("22222222-2222-4222-8222-222222222222", "Key site", "/pk/login", { fido2Credentials: [cred(0)] }),
    item("33333333-3333-4333-8333-333333333333", "Counted site", "/pk/login", { fido2Credentials: [cred(5)] }),
  ]
  return {
    url: base,
    state,
    seen,
    keyValue,
    items,
    close: () =>
      new Promise((ok) => {
        server.closeAllConnections()
        server.close(() => ok())
      }),
  }
}
