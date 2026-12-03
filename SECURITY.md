# Security

Please report a security problem privately: open the Security tab, then **Report a vulnerability**. Don't open a public issue.

I aim to reply within a week. Fixes go to `main` and the latest release.

## How vault secrets are handled

The rule: a vault secret never leaves the driver. The driver is the per-profile server process that holds the browser.

- `signin` and `passkey` run inside the server. It runs `rbw` or `bw` itself and reads the password, the authenticator code and any passkey from their output into memory. The agent's command line carries only the item's name.
- Secrets never go into argv, environment variables, files, the clipboard or the log. They reach the page only as key presses, or through Chromium's virtual authenticator for a passkey.
- A passkey is added to a virtual authenticator for one request, then removed. Only passkeys with a sign count of 0 are used, so the vault's counter is never moved out of step.
- Before any answer leaves the server, the value of every password and one-time-code field on the page, in every frame and open shadow root, is replaced with `••••`. Errors raised while signing in are scrubbed of the username, password and code.
- A field that was a password stays a secret after the page shows it as text (a "show password" button). pagehand remembers it in a set on the page's window, under a symbol, so the page can see and clear that set.
- pagehand's scripts run in the page's own JavaScript world, as Playwright's do, so a page can watch them run.
- `network --body` writes a response to a file readable only by your user and never prints it. Request addresses are listed with their query values cut.
- When you use `bw`, the client passes your `BW_SESSION` to the server with each request, over the socket, so a vault unlocked after the server started still works. The server keeps it only for that request.
- The socket and the profile folders are readable only by your user (modes 0600 and 0700).

## What this does not protect against

The masking is a guard against accidents: a snapshot, a text read or an error that would otherwise quote a field. It is not a sandbox. Anyone who can run commands as your user can read your profiles' cookies, and an agent that can run `eval` can run any script in the page, including one that sends a field's value elsewhere before it is masked. And pagehand cannot stop an agent from asking the vault itself: if it runs as your user while `rbw` is unlocked or `BW_SESSION` is set, it can run `rbw get` or `bw get` directly. To keep secrets from an agent, run it as another user, or in a sandbox that cannot reach your vault agent or see `BW_SESSION`, and give it only the pagehand command. Give agents only the profiles they need.

## Scope

pagehand does no captcha solving or bot-detection evasion. It drives a stock Chromium through Playwright. It stops at a 429, a challenge page or a warning, and reports it. Requests for evasion features are out of scope.
