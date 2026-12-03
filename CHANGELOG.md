# Changelog

All notable changes are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Changed

- Commands start about four times faster (140 ms to 32 ms against an open browser): only the server loads Playwright.

### Added

- A hyperfine benchmark, `make bench`, with its numbers in the README.

### Fixed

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
