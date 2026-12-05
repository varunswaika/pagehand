// After each command: did the site push back? An HTTP 429, a challenge address, a visible challenge widget, or warning
// words in the title, a dialog or alert, or a page so short it is only the warning. Words in a long page are not read,
// so an article that quotes "try again later" is not a warning. pagehand never tries to get past one: it stops the
// session and says what it saw, so a person can decide.
import type { Page } from "playwright"

export const WARN =
  /try again later|unusual activity|suspicious activity|action blocked|blocked by network security|we restrict certain activity|too many requests|rate limit(ed)?\b|temporarily (blocked|restricted|locked)|verify (that )?(you'?re|you are|you’re) (a )?human|are you a robot|not a robot|complete the security check|automated (behaviou?r|activity|queries)|confirm (it'?s|it’s|that it'?s) you/i
export const CHALLENGE = /\/(challenge|checkpoint|captcha|sorry|account\/access|suspended)(\/|\?|$)/i

export interface Seen {
  status?: number
  url: string
  /** The page's title, its short dialogs and alerts, and its body when the body is short. */
  text: string
  /** A challenge widget is on show. */
  widget: boolean
}

/** What a page showed, as words for a person, or "" when nothing warned. Pure, so it is tested on its own. */
export function warning(seen: Seen): string {
  if (seen.status === 429) return "HTTP 429 (too many requests)"
  const bare = seen.url.split("?")[0]
  if (CHALLENGE.test(bare) && !/login|signin|sign-in/i.test(seen.url)) return `a check page, ${bare}`
  const m = seen.text.match(WARN)
  if (m) {
    const at = seen.text.indexOf(m[0])
    return seen.text
      .slice(Math.max(0, at - 40), at + m[0].length + 60)
      .replace(/\s+/g, " ")
      .trim()
  }
  if (seen.widget) return "a challenge (a captcha)"
  return ""
}

/** Reads what warning() needs from the page. */
export async function look(page: Page, status?: { code: number; url: string }): Promise<Seen> {
  const url = status?.code === 429 ? status.url : page.url()
  const found = await page
    .evaluate(() => {
      const shown = (e: Element) => {
        const h = e as HTMLElement
        return h.offsetWidth > 100 && h.offsetHeight > 60 && getComputedStyle(h).visibility !== "hidden"
      }
      // A warning box is short, and on show: a hidden one waiting for its turn (a site's "try again later" kept for
      // later) is not a warning. A long dialog is content opened over the page.
      const boxes = [
        ...document.querySelectorAll(
          "[role=dialog],[role=alertdialog],[role=alert],[aria-modal=true],[aria-live=assertive]",
        ),
      ]
        .filter((e) => e.checkVisibility({ checkVisibilityCSS: true }) && e.getClientRects().length > 0)
        .map((e) => (e as HTMLElement).innerText || "")
        .filter((t) => t.length < 600)
        .join(" \n ")
      const body = document.body ? document.body.innerText : ""
      const widget =
        [...document.querySelectorAll("iframe")].some(
          (f) => /recaptcha|hcaptcha|arkoselabs|funcaptcha|challenges\.cloudflare|captcha/i.test(f.src) && shown(f),
        ) ||
        [...document.querySelectorAll("[id*=captcha i],[class*=captcha i]")].some(
          (e) => (e as HTMLElement).offsetWidth > 250 && (e as HTMLElement).offsetHeight > 150 && shown(e),
        )
      return { text: [document.title, boxes, body.length < 1500 ? body : ""].join(" \n "), widget }
    })
    .catch(() => ({ text: "", widget: false }))
  return { status: status?.code, url, ...found }
}

export const siteOf = (url: string) => url.replace(/^https?:\/\/(www\.)?/, "").split(/[/?#]/)[0]

/** Words in a title or main heading that mean the app shows its error or not-found state, not the page. */
export const BROKEN =
  /not found|\b404\b|can['’]?t (be )?(found|find)|cannot (be )?(found|find)|could ?n['’]?o?t (be )?(found|loaded|load|find)|something went wrong|went wrong|\berror$|\b(an|unexpected|server|internal|application) error\b|\berror (occurred|loading|\d{3})|no access|access denied|forbidden|(does ?n['’]?o?t|does not) exist|unavailable/i

/** Why a page looks like an error state rather than the page asked for, or "". Pure, so it is tested on its own. */
export function broken(i: { code?: number; title: string; h1: string }): string {
  if (i.code && i.code >= 400) return `HTTP ${i.code}`
  if (i.h1 && BROKEN.test(i.h1)) return `its heading says "${i.h1}"`
  if (i.title && BROKEN.test(i.title)) return `its title says "${i.title}"`
  return ""
}
