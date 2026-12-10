# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-10

### Added

- An add-on can give its own mouse, wheel and keys for `--human` (its `human` field): `glide`, `haul`, `settle`, `wheel`, `reach`, `press`, `pressAt` and `keys`, each in place of pagehand's of that name.

## [0.2.0] - 2026-12-06

### Added

- `eval --main` runs in the page's own world, where its scripts' globals are. Engines like patchright run `eval` apart from them.
- `screenshot --widths 1440,390` takes one picture at each width (`path-1440.png`, …), then puts the view back. A width may name its height (`390x844`).
- `open` and `screenshot` say the page's HTTP status and first heading, and print a ⚠ line when it looks like an error or not-found page.
- An idle session on the fresh browser is parked after 1 minute (`parkMinutes`), a session on a blank page too: its tabs close, and its next command reopens them with cookies, storage, scroll and refs, and says so in one line on stderr, with whether its sign-in held. What `eval` and `get` meet on the way goes to stderr too, so a script can parse their stdout.
- The fresh browser blocks ads, trackers, pings, video and audio (`blockAds`), except on captcha and sign-in hosts. `--ads` loads them for a session. A heavy news page uses about half the memory and opens up to three times faster.
- The fresh browser stops while every session is parked (`nap`), and starts again for the next command. Parked sessions keep their cookies and storage across an idle stop.

### Changed

- `snapshot -i` gives a button or link whose name repeats the words of the row it is in: `button "Delete" [ref=e4] (in "Old invoice")`.
- `upload` says the files the input now holds, not "no change".
- `screenshot --widths` lays the page out at each width named, even where the browser shows scrollbars, so a 390 picture is 390 wide.
- A `<sel>` in plain words that matches no CSS (`select "Time zone" Perth`) finds the one field or button with that label, placeholder or name, at once rather than after a 10 s wait.
- A fetch the page fires and never reads no longer holds each action to its 3 s settle, and `network <rN> --body` on one fails in 5 s rather than hanging the session.
- A unit's memory, as `status` shows it, is its processes' proportional share plus their swap, not the unit's count, which holds page cache the kernel can take back.
- The reopen line after a park says how long the session sat idle since its last command, in seconds under two minutes, rather than "0 min".
- `fill`, `type`, `select`, and a click on a button or link, first leave the field last typed in, so a form that redraws itself on change redraws before the next field is found.

- Several sessions drive a profile at once, each in its own window, so one session's tabs never hide another's. A tab a session's page opens is its own. A sign-in waits only while another session signs in to the same site. `oneDriver: true` (or an add-on's `oneDriver` hook) keeps one driver with a waiting line.
- A sign-in that did not happen no longer exits 0: needs a person is 6, not found (or several items, unnamed) is 2, any other failure 1. Exit codes 5 and up print to stdout, as answers to act on.

- The run log keeps `close`, and apart from commands the server's own idle closes, stops and restarts. Its classes name a click that went in, a challenge's outcome, and a sign-in's outcome. `stats` lists the events on their own line.

### Fixed

- The first screenshot after a park waits up to 2 s for the reopened page to paint, so it is not blank.
- A click whose page stays busy afterwards (an upload, a slow page) answers ✓ and says it went in, instead of a timeout.
- A click or read that times out says why: nothing matches, or the element is disabled, hidden, moving or covered.
- A command dropped at its deadline no longer goes on acting on the page: it stops before its next step (a key, a click, a scroll, a field), and the next command waits up to 5 s for it to end.
- "Your turn ended" is told only on a one-driver profile, and only within a day. A note left from an old one-driver setup no longer greets a new session of the same name.
- A screenshot no longer fails on a page whose web fonts never load. After 5 s it is taken without them, and says so.
- A screenshot waits until the page is still (500 ms with no requests, element changes, layout shifts or animations; at most 5 s, 8 s for `--full`), so a lazy chart is not caught mid-draw. A full-page shot has 90 s.
- A frame that is slow to answer holds an answer back only when it last held a password field, so a busy chart no longer blocks `eval`.


## [0.1.2] - 2026-12-03

### Changed

- Commands start about four times faster (140 ms to 32 ms against an open browser): only the server loads Playwright.

### Added

- `signin <url>` finds the vault item by the site. Without `--profile` it also finds the profile.
- A profile remembers the item it signed in with. When a site has several items, it picks its own. An account that already has a profile does not get a second one. Only ids and names are kept.
- A hyperfine benchmark, `make bench`, with its numbers in the README.
- Each action answers with what came of it: the field read back (flagged when the page puts an old value back), the lines that changed, a dialog, a new tab, a download or a new page. It waits for the page to settle first.
- Refs that survive redraws: a ref the page redrew is found again by role and name, and one that is gone fails at once.
- `select` opens custom dropdowns as well as native ones, and lists the options when none match. `check`, `uncheck` and `focus`.
- Dialogs are answered and reported. `dialog accept [text]` or `dialog dismiss` answers the next one; `dialog` lists them.
- `snapshot --diff` gives only what changed since the last look; new refs end in `*`.
- `get markdown`, `get links`, `get table`, `get list <rows> <fields> [--all]`, `get attr` and `get count`; `url` and `title`.
- `fill-form '<json>'` (or `--stdin`) fills fields by label, placeholder or name and never submits.
- `network` lists requests and saves a response body to a private file; `errors` lists page errors.
- `screenshot --annotate` labels each ref on the picture; `click <x>,<y>` clicks a point.
- A run log with no arguments in it, and `pagehand stats`. A wrong command suggests the near one.
- Aliases: `navigate` for open, `key` for press, `done` and `stop` for close.

### Fixed

- A password field the page switches to text is still masked.
- A password inside a JSON string that was itself turned into JSON is masked.
- A hidden alert or dialog no longer counts as a warning.

## [0.1.1] - 2026-11-29

### Changed

- Drive Chromium through plain [Playwright](https://playwright.dev) instead of patchright, so pages can tell the browser is automated. Run `npx playwright install chromium` after upgrading.

## [0.1.0] - 2026-11-28

### Added

- One command, `pagehand`, with a server per profile that keeps the browser open between calls.
- Page commands: open, snapshot (`-i` for `@ref`s), click, fill, type, press, hover, select, upload, scroll, wait, get, eval, screenshot, download, tabs, viewport and media.
- Signed-in profiles that persist, one driver at a time, with a waiting line. A fresh browser with a separate set of cookies per session.
- Idle stop and a memory limit.
- `--human` pacing.
- Warning detection: a 429, a challenge page or warning words stop the session with exit code 5.
- Vault sign-in through `rbw` or `bw`: password, authenticator code and passkey (via a virtual authenticator). Secret fields read `••••` in every answer.
- `status` and `profiles`.
