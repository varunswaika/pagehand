# Contributing

Thanks for helping. A bug report with the commands you ran and what came back is the most useful thing you can send.

## Set up

You need Node 22.18 or later. Node runs the TypeScript sources directly, so there is no build step for tests.

```sh
npm install
npx playwright install chromium
npm test
```

Run `make check` before you push: types, ESLint, Prettier, tests and the build. `npm run format` fixes the formatting.

The tests start real browsers, one test file at a time. Each file gets its own `PAGEHAND_HOME` in the temp folder, so your profiles are never touched. Set `PAGEHAND_CHROMIUM` to a Chromium binary if you would rather not download Playwright's.

## Layout

- `src/cli.ts` reads the flags; `src/client.ts` finds or starts the server and sends the command.
- `src/server.ts` holds the browser, the sessions, the waiting line, the idle and memory limits, and the page commands.
- `src/signin.ts`, `src/vault.ts` and `src/passkey.ts` are the vault sign-in.
- `src/warn.ts` spots warning pages; `src/mask.ts` hides secret fields.
- `src/snapshot.ts` parses the `@ref` snapshot; `src/look.ts` takes it, finds refs again after a redraw, and writes each action's receipt.
- `src/forms.ts` is `select` and `fill-form`; `src/read.ts` the `get` verbs; `src/watch.ts` dialogs, requests and page errors; `src/annotate.ts` the labelled screenshot; `src/runlog.ts` the run log and `stats`.
- `tests/site.ts` is the fake site the tests drive (`/actions` for the receipts and read verbs); `tests/fake-vault.ts` stands in for `rbw` and `bw`.

## Release

1. Set the new version in `package.json` and `package-lock.json` (`npm version --no-git-tag-version <version>`), and add it to CHANGELOG.md.
2. Commit, then tag and push: `git tag v<version> && git push origin main v<version>`.
3. The Release workflow checks the tag matches `package.json`, runs `make check` and publishes to npm. npm trusts this workflow directly (trusted publishing), so no token is needed.

## Pull requests

Keep each pull request to one change, with tests. Features that solve captchas or evade bot detection will not be merged. By contributing, you agree that your code is released under the MIT License.
