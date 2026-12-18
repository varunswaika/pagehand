# pagehand

A browser command for AI agents and scripts: one command drives a real Chromium, keeps signed-in profiles, and signs in from your vault without the agent ever seeing the secret.

<img src="https://raw.githubusercontent.com/varunswaika/pagehand/main/docs/demo.png" alt="A terminal: pagehand opens a page, lists its controls as refs, fills a box and clicks a button by ref, then stops at an HTTP 429" width="100%">

- **One command.** `open`, `snapshot -i`, `click @e3`, `fill @e2 text`, `screenshot`. A small server per profile keeps the browser open between calls.
- **Profiles that stay signed in.** `--profile mail` keeps its cookies. Several sessions drive a profile at once, each in its own window and tabs; a sign-in to a site waits while another session signs in to the same site. Set `oneDriver` for one session at a time, with the rest in line. Without a profile, each `--session` gets its own cookies.
- **Vault sign-in.** `signin "Mail"` reads the login from Bitwarden inside the driver: password, authenticator code or passkey. None of them reach the agent, and password fields read `••••` in every answer.
- **Each action says what came of it.** A fill is read back, and a click lists what changed and names any dialog, new tab or download. `get markdown`, `get table` and `get list` read a page without `eval`.
- **It stops when a site pushes back.** A 429, a challenge page or "unusual activity" ends the command with exit code 5 and says what it saw; the session then only reads pages until you close it.
- **It cleans up.** An idle browser stops after 10 minutes, and one past its memory limit is stopped and reported. `--human` moves and types at a person's pace.

## Install

You need Node 22.18 or newer, on Linux or macOS.

```sh
npm i -g pagehand
npx playwright@1.65.1 install chromium
```

## Quick start

```sh
pagehand open example.com
pagehand snapshot -i      # - link "Learn more" [ref=e13]
pagehand click @e13
pagehand screenshot page.png
pagehand close
```

Run `pagehand help` for every command and the exit codes. A script that drives its own Playwright can still let pagehand own the browser: `pagehand server` starts a headless Chromium with the script's Playwright, prints its endpoint for `chromium.connect()`, and stops it and removes its folder when stdin closes.

## Sign in from your vault

One client is enough. For passwords and authenticator codes, unlock [rbw](https://github.com/doy/rbw) (`rbw unlock`, the default) or use the official [bw](https://bitwarden.com/help/cli/) (`export BW_SESSION="$(bw unlock --raw)"`, then pass `--vault bw`). For passkeys, choose `bw`. Then name the vault item:

```sh
pagehand --profile mail signin "Mail"      # or add the sign-in page's address
pagehand signin https://mail.example.com  # finds the item, and its profile, by the site
pagehand --profile mail open mail.example.com
```

It fills the username and password, then the authenticator code or the passkey (passkeys need `bw`). When a step needs a person, such as an SMS or a captcha, it stops and says so. `passkey "Mail"` lends the passkey for one request, such as confirming a settings change. [SECURITY.md](https://github.com/varunswaika/pagehand/blob/main/SECURITY.md) says what this does and does not protect.

Settings go in `$XDG_CONFIG_HOME/pagehand/config.json`, all optional: `vault`, `idleMinutes` (10), `memoryMB` (3072), `sessions` (12), `oneDriver` (false), `waitSeconds` (90), `abandonMinutes` (3), `deadlineSeconds` (60) and `executablePath`. `pagehand stats` sums a run log in `$XDG_STATE_HOME/pagehand/runs`: profile and session names, verbs, exit codes and times, never arguments, kept 90 days.

## What it won't do

- No captcha solving. A captcha stops the session and is reported.
- No bot-detection evasion: no fingerprint masking or spoofing. It drives a stock Chromium through [Playwright](https://playwright.dev), and pages can tell it is automated.
- Use it on your own accounts only, and within each site's terms.

## Speed

A command to an open browser takes 32 ms. A screenshot first waits for the page to be still, so it takes at least 250 ms. The first call, which starts Chromium, takes 382 ms; Playwright's `playwright screenshot`, which starts a new browser each time, takes 442 ms. Measured with hyperfine on a local page, Intel Core Ultra 7 265K, Linux, 3 December 2026 (`make bench`).

## Build and test

```sh
npm install && npx playwright install chromium
make check      # types, lint, tests and the build
```

The tests drive a fake local site, a fake vault and a throwaway passkey, and never touch your real profiles. See [CONTRIBUTING.md](https://github.com/varunswaika/pagehand/blob/main/CONTRIBUTING.md). Releases: [CHANGELOG.md](https://github.com/varunswaika/pagehand/blob/main/CHANGELOG.md). MIT licence.
