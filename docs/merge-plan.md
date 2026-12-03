# Merge plan: one codebase for pagehand and a private driver

pagehand began as a public port of a private browser driver. The two drifted apart. This plan makes pagehand the one
codebase: the private driver becomes a thin launcher that runs pagehand with an add-on beside it. The add-on holds what
is personal or tied to one machine. Everything generic moves into pagehand.

## Goals

- One page layer, one server and one client, in pagehand.
- The launcher keeps every flag, command, output line and exit code the private driver has today. Agents depend on them.
- pagehand's defaults, wording and tests stay as they are, unless a feature is added.
- Nothing personal in this repository: no names, emails, home paths, profile names or keys.

## The add-on hook

An add-on is a module that exports one object. The launcher passes it to pagehand's `main`; the server it starts loads
the same module, so both sides share it. Every field is optional.

| Field                         | What it does                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------ |
| `name`, `help`                | The program name in messages, and the help text.                                                 |
| `say`                         | A wording table, keyed by message id. pagehand's text is the default.                            |
| `home`, `env`                 | Where data lives, and the environment prefix for the session and test variables.                 |
| `shared`, `session`           | The profile whose sessions each get their own cookies, and the default session name.             |
| `flags`                       | Extra flags, carried to the server in the request.                                               |
| `client`                      | Runs before a command is sent: answers client-side commands, or refuses one with a code.         |
| `start`                       | How the client starts a server (a different start lock, say).                                    |
| `engine`                      | The Playwright-compatible module the server uses.                                                |
| `backend`                     | Starts, attaches to, measures and stops a profile's browser.                                     |
| `contextOptions`              | Options for each new shared-profile context (screen, locale).                                    |
| `before`, `after`             | Run around each command on the server: refuse it, or add to its answer and set its exit code.    |
| `commands`                    | Extra server commands.                                                                           |
| `idle`                        | The idle time for a profile.                                                                     |
| `status`                      | The status line of a running browser.                                                            |

Server hooks get a kit: the session, its page, `go`, `find`, `label`, `receipt`, the human motions (`press`, `keys`,
`glide`, `haul`, `pause`), `log` and `why`. Captcha code then moves to an add-on unchanged.

## Mapping

| Driver feature                                                                       | Goes to                                                   |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------- |
| Page commands, receipts, refs, snapshot, get verbs, forms, dialogs, network, tabs    | pagehand (already there; synced, `get list --all` scroll) |
| `init`, `import`, `export`                                                           | pagehand                                                  |
| `--debug` and `errors`, `--headed`                                                   | pagehand                                                  |
| `server --playwright` (a plain Chromium for a script's own Playwright)               | pagehand                                                  |
| `status`, `sessions`, `profiles`, `stats`, near-verb hints                           | pagehand (format through `status`)                        |
| A window for a person to sign in, with a window class                                | pagehand (`sign-in`, class an option)                     |
| Solver interface: kinds found, an answer line, exit codes for blocked, person, image | pagehand (`after` hook and exit codes)                    |
| Exit codes 2, 3, 4, 5, 6, 7                                                          | pagehand passes the code the hook sets                    |
| Captcha consent file, tiers, the agent's read and answer, drag, memory, log, stats   | add-on                                                    |
| A cloud browser for captchas, with its keys                                          | add-on                                                    |
| The warning governor for listed profiles                                             | add-on                                                    |
| `vault check`                                                                        | add-on                                                    |
| Saved test logins for one private app (`login`, `login save`)                        | add-on, as it is                                          |
| Emailed sign-in codes through a local mail tool                                      | add-on                                                    |
| A capped system Chromium per profile, attached over CDP                              | add-on `backend` (follow-up: make it a pagehand option)   |
| Fingerprint values: screen, locale, time zone                                        | add-on                                                    |
| The desktop's window rule and notification                                          | add-on                                                    |
| Wording that names a person or the program                                           | add-on `say`                                              |
| The driver's shell tests, which hold private names                                   | add-on, run against the launcher                          |

## What stays private

The add-on lives outside this repository, in the owner's dotfiles. It holds the consent rules, the cloud keys (read from
a vault at run time, never stored), profile names, the governor's site list, the private app's logins, the fingerprint
values, and the shell tests.

## Steps

1. Add the hook to pagehand with its defaults unchanged. pagehand's tests stay green.
2. Move the generic features into pagehand, each with a test.
3. Write the add-on and the launcher. Run the driver's eleven shell tests and its captcha test against the launcher.
4. Compare old and new on one command list: stdout, stderr and exit code apart, and the Chromium command line.
5. Swap the launcher in with one atomic link change. Run the tests again; put the old link back on any failure.
6. Grep every commit for personal data before pushing.

## Checks

- `make check` in pagehand.
- The eleven shell tests and the captcha test, through the launcher.
- A `git log -p` grep of every new commit for names, home paths, profile names and keys.
