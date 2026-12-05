// What a fresh-browser session does not load: ad and tracker hosts, pings, and video, but not a captcha's audio.
import assert from "node:assert/strict"
import { test } from "node:test"
import { listed, why } from "../src/block.ts"

const req = (url: string, type: string, frame = "https://news.example/") =>
  ({ url: () => url, resourceType: () => type, frame: () => ({ url: () => frame }) }) as any

test("a host is listed by itself or a parent domain", () => {
  assert.ok(listed("doubleclick.net"))
  assert.ok(listed("securepubads.g.doubleclick.net"))
  assert.ok(listed("api.permutive.app"))
  assert.ok(!listed("news.example"))
  assert.ok(!listed("notdoubleclick.net"))
})

test("a script, image or page from an ad host is blocked, and a site's own are not", () => {
  assert.equal(why(req("https://ad.doubleclick.net/x.js", "script")), "tracker")
  assert.equal(why(req("https://news.example/a.js", "script")), "")
  assert.equal(why(req("https://news.example/a.jpg", "image")), "")
})

test("captcha and sign-in hosts are never blocked", () => {
  for (const u of [
    "https://www.google.com/recaptcha/api.js",
    "https://www.gstatic.com/recaptcha/x.js",
    "https://hcaptcha.com/1/api.js",
    "https://challenges.cloudflare.com/turnstile/v0/api.js",
    "https://accounts.google.com/o/oauth2",
  ])
    assert.equal(why(req(u, "script")), "", u)
})

test("video and audio are blocked, except in a captcha's frame", () => {
  assert.equal(why(req("https://news.example/v.mp4", "media")), "media")
  assert.equal(
    why(
      req(
        "https://www.google.com/recaptcha/api2/payload/audio.mp3",
        "media",
        "https://www.google.com/recaptcha/api2/bframe",
      ),
    ),
    "",
  )
  assert.equal(why(req("https://news.example/p", "ping")), "ping")
})

test("only web addresses are judged", () => {
  assert.equal(why(req("data:image/png;base64,AAAA", "image")), "")
  assert.equal(why(req("blob:https://news.example/1", "media")), "")
})
