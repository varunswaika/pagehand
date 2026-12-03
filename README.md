# pagehand

A browser command for AI agents and scripts: one command drives a real Chromium, keeps signed-in profiles, and signs in from your vault without the agent ever seeing the secret.

<img src="https://raw.githubusercontent.com/varunswaika/pagehand/main/docs/demo.png" alt="A terminal: pagehand opens a page, lists its controls as refs, fills a box and clicks a button by ref, then stops at an HTTP 429" width="100%">

- **One command.** `open`, `snapshot -i`, `click @e3`, `fill @e2 text`, `screenshot`. A small server per profile keeps the browser open between calls.
- **Profiles that stay signed in.** `--profile mail` keeps its cookies. One session drives a profile at a time; the next waits in line. Without a profile, each `--session` gets its own cookies.
- **Vault sign-in.** `signin "Mail"` reads the login from Bitwarden inside the driver: password, authenticator code or passkey. None of them reach the agent, and password fields read `••••` in every answer.
- **Each action says what came of it.** A fill is read back, a click lists what changed on the page, and a dialog, new tab, download or new page is named. A ref the page redrew is found again by role and name. `select` works on custom dropdowns, and `fill-form` fills a form from JSON without submitting it.
- **Reads without eval.** `get markdown`, `get table`, `get links` and `get list` (rows to JSON, `--all` scrolls for more), plus `snapshot --diff`, `network`, `errors` and `screenshot --annotate`, which labels each ref on the picture.
- **It stops when a site pushes back.** A 429, a challenge page or "unusual activity" ends the session with exit code 5 and says what it saw.
- **It cleans up.** An idle browser stops after 10 minutes, and one past its memory limit is stopped and reported. `--human` moves and types at a person's pace.

## Install

You need Node 22.18 or newer, on Linux or macOS.

```sh
npm i -g pagehand
npx playwright install chromium
```

## Quick start

```sh
pagehand open example.com
pagehand snapshot -i      # - link "Learn more" [ref=e13]
pagehand click @e13
pagehand screenshot page.png
pagehand close
```

Run `pagehand help` for every command and the exit codes.

## Sign in from your vault

Unlock [rbw](https://github.com/doy/rbw) (`rbw unlock`, the default) or the official [bw](https://bitwarden.com/help/cli/) (`export BW_SESSION="$(bw unlock --raw)"`, then pass `--vault bw`). Then name the vault item:

```sh
pagehand --profile mail signin "Mail"      # or add the sign-in page's address
pagehand --profile mail open mail.example.com
```

It fills the username and password, then the authenticator code or the passkey (passkeys need `bw`). When a step needs a person, such as an SMS or a captcha, it stops and says so. `passkey "Mail"` lends the passkey for one request, such as confirming a settings change. [SECURITY.md](SECURITY.md) says what this does and does not protect.

Settings go in `$XDG_CONFIG_HOME/pagehand/config.json`, all optional: `vault`, `idleMinutes` (10), `memoryMB` (3072), `sessions` (12), `waitSeconds` (90), `abandonMinutes` (3), `deadlineSeconds` (60) and `executablePath`. Each command adds a line to a run log in `$XDG_STATE_HOME/pagehand/runs`: the time, verb, exit code, milliseconds and what kind of failure, never its arguments. `pagehand stats` sums it, and days older than 90 are dropped.

## What it won't do

- No captcha solving. A captcha stops the session and is reported.
- No bot-detection evasion: no fingerprint masking or spoofing. It drives a stock Chromium through [Playwright](https://playwright.dev), and pages can tell it is automated.
- Use it on your own accounts only, and within each site's terms.

## Speed

A command to an open browser takes 32 ms (a screenshot, 55 ms). The first call, which starts Chromium, takes 382 ms; Playwright's `playwright screenshot`, which starts a new browser each time, takes 442 ms. Measured with hyperfine on a local page, Intel Core Ultra 7 265K, Linux, 3 December 2026 (`make bench`).

## Build and test

```sh
npm install && npx playwright install chromium
make check      # types, lint, tests and the build
```

The tests drive a fake local site, a fake vault and a throwaway passkey, and never touch your real profiles. See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licence.
