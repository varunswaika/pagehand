# pagehand

A browser command for AI agents and scripts: one command drives a real Chromium, keeps signed-in profiles, and signs in from your vault without the agent ever seeing the secret.

<img src="https://raw.githubusercontent.com/varunswaika/pagehand/main/docs/demo.png" alt="A terminal: pagehand opens a page, lists its controls as refs, fills a box and clicks a button by ref, then stops at an HTTP 429" width="100%">

- **One command.** `pagehand open`, `snapshot -i`, `click @e3`, `fill @e2 text`, `screenshot`. The first call starts the browser; later calls are quick, because a small server per profile keeps it open.
- **Snapshots with refs.** `snapshot -i` lists what you can act on, one line each, with a ref to click or fill.
- **Profiles that stay signed in.** `--profile mail` keeps its cookies between runs. One session drives a profile at a time; the next waits in line.
- **Sessions.** Without a profile, each `--session` gets its own cookies and tabs, so agents working at once do not share state.
- **Vault sign-in.** `signin "Mail"` reads the login from Bitwarden (`rbw` or `bw`) inside the driver and types it into the page. Passwords, authenticator codes and passkeys never appear in the agent's output, and password fields read `••••` in every answer.
- **It stops when a site pushes back.** A 429, a challenge page or "unusual activity" ends the session with exit code 5 and says what it saw, so a person can decide.
- **It cleans up.** An idle browser stops after 10 minutes, and one past its memory limit is stopped and reported.
- **`--human`** moves, types and scrolls at a person's pace, for sites you would rather not hammer.

## Install

You need Node 22.18 or newer, on Linux or macOS.

```sh
npm i -g pagehand
npx patchright install chromium
```

## Quick start

```sh
pagehand open example.com
pagehand snapshot -i
# - link "Learn more" [ref=e13] /url: https://iana.org/help/example-domains
pagehand click @e13
pagehand get title
pagehand screenshot page.png
pagehand close
```

Each session keeps its tabs until `close` or 10 idle minutes. Run `pagehand help` for every command.

## Sign in from your vault

pagehand reads sign-ins from Bitwarden through [rbw](https://github.com/doy/rbw) (the default) or the official [bw](https://bitwarden.com/help/cli/) CLI.

1. Install one and unlock it: `rbw unlock`, or `export BW_SESSION="$(bw unlock --raw)"`.
2. Sign a profile in by naming the vault item. The item's first web address is the sign-in page, or pass one:

   ```sh
   pagehand --profile mail signin "Mail"
   pagehand --profile mail --vault bw signin "Mail" https://mail.example.com/login
   ```

3. Use the profile. It stays signed in:

   ```sh
   pagehand --profile mail open mail.example.com
   ```

pagehand fills the username and password, then the authenticator code if the item has a TOTP key, or its passkey if the site asks for one. Passkeys need `bw`, since `rbw` cannot read them. When a step needs a person (an SMS, a push approval, an emailed code, a security question or a captcha), it stops and says so.

The agent only ever names the item; [SECURITY.md](SECURITY.md) says what that does and does not protect.

`passkey "Mail"` lends the item's passkey to a page for one request, such as a site that asks you to confirm before a settings change.

## Settings

`$XDG_CONFIG_HOME/pagehand/config.json` (usually `~/.config/pagehand/config.json`). Every key is optional:

```json
{
  "vault": "rbw",
  "idleMinutes": 10,
  "memoryMB": 3072,
  "sessions": 12,
  "waitSeconds": 90,
  "abandonMinutes": 3,
  "deadlineSeconds": 60,
  "executablePath": "/usr/bin/chromium"
}
```

Profiles live in `$XDG_DATA_HOME/pagehand/profiles`. Exit codes: 0 done, 1 failed, 3 the profile stayed busy, 5 a site warned.

## What it won't do

- No captcha solving. A captcha stops the session and is reported.
- No evasion code of its own: no fingerprint masking or spoofing. It drives Chromium through [patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright), a patched Playwright that does not flag the page as automated (`navigator.webdriver` reads false).
- Use it on your own accounts only, and within each site's terms.

## Build and test

```sh
npm install
npx patchright install chromium
make check      # types, lint, tests and the build
```

The tests run a fake local site for snapshots, clicks, fills, warnings and sign-in, a throwaway passkey, and the profile lock. They never touch your real profiles. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

MIT licence.
