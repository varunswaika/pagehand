// Ads, trackers and video: a fresh-browser session does not load them. They cost memory and time, and no
// agent reads them. `--ads` lets a session load them.
import type { BrowserContext, Request, Route } from "playwright"
import { EXTRA, HOSTS } from "./blocklist.ts"

const CAPTCHA = /recaptcha|hcaptcha|challenges\.cloudflare|arkoselabs|funcaptcha|geetest|captcha/i
const LIST = new Set(`${HOSTS} ${EXTRA}`.split(" "))

/** Whether a host, or a parent domain of it, is on the list. */
export function listed(host: string): boolean {
  const p = host.toLowerCase().split(".")
  for (let i = 0; i < p.length - 1; i++) if (LIST.has(p.slice(i).join("."))) return true
  return false
}

const host = (u: string) => {
  try {
    return new URL(u).hostname
  } catch {
    return ""
  }
}

/** Why a request is not worth loading, or "". */
export function why(r: Request): string {
  const url = r.url()
  if (!/^https?:/.test(url)) return ""
  if (listed(host(url))) return "tracker"
  const type = r.resourceType()
  if (type === "ping") return "ping"
  // Video and audio, unless a captcha asks (its audio challenge). A page's own video is one of the heaviest things
  // it holds, and no agent watches it.
  if (type === "media" && !CAPTCHA.test(r.frame().url())) return "media"
  return ""
}

const handler = (route: Route) =>
  why(route.request()) ? route.abort("blockedbyclient").catch(() => {}) : route.fallback().catch(() => {})

/** Starts blocking in a context. */
export const block = (c: BrowserContext) => c.route("**/*", handler)

/** Stops it. */
export const unblock = (c: BrowserContext) => c.unroute("**/*", handler).catch(() => {})
