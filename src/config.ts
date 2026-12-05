// Where pagehand keeps things, and the settings a user may change.
//   config:   $XDG_CONFIG_HOME/pagehand/config.json
//   profiles: $XDG_DATA_HOME/pagehand/profiles/<name>
//   sockets:  $XDG_RUNTIME_DIR/pagehand (or the temp folder), with one log per browser
//   run log:  $XDG_STATE_HOME/pagehand/runs, one file a day
// PAGEHAND_HOME puts all four in one folder, which the tests use.
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { addon } from "./addon.ts"

export interface Config {
  /** Which vault command signs in: rbw or bw. */
  vault: "rbw" | "bw"
  /** A browser no one has used for this long stops. Its profile keeps its sign-ins. */
  idleMinutes: number
  /** A browser whose processes pass this much memory is stopped. */
  memoryMB: number
  /** A fresh-browser session idle this long is parked: its tabs close, and its next command reopens them where they
   * were, with its cookies and storage. 0 keeps every session open. */
  parkMinutes: number
  /** A fresh-browser session does not load ads, trackers and video, unless run with --ads. */
  blockAds: boolean
  /** The fresh browser stops while every session is parked, and starts again for the next command. */
  nap: boolean
  /** A few seconds after a fresh-browser session's command its pages give back script memory they are done with. */
  /** How many sessions the fresh browser holds open at once. Parked sessions don't count. */
  sessions: number
  /** One session drives a profile at a time, and the rest wait in line. Off: each session on a profile has its own window. */
  oneDriver: boolean
  /** How long a session waits for a profile, a seat or another's sign-in on the same site, before it gives up. */
  waitSeconds: number
  /** With oneDriver, a holder with no command for this long, while someone waits, loses its turn. */
  abandonMinutes: number
  /** How long one command may take. */
  deadlineSeconds: number
  /** A Chromium or Chrome to use instead of the one Playwright installs. */
  executablePath?: string
}

export const DEFAULTS: Config = {
  vault: "rbw",
  idleMinutes: 10,
  memoryMB: 3072,
  parkMinutes: 1,
  blockAds: true,
  nap: true,
  sessions: 12,
  oneDriver: false,
  waitSeconds: 90,
  abandonMinutes: 3,
  deadlineSeconds: 60,
}

const xdg = (name: string, fallback: string) => process.env[name] || path.join(os.homedir(), fallback)
const home = process.env.PAGEHAND_HOME

export const CONFIG_FILE = home
  ? path.join(home, "config.json")
  : path.join(xdg("XDG_CONFIG_HOME", ".config"), "pagehand", "config.json")
export const PROFILES = home
  ? path.join(home, "profiles")
  : path.join(xdg("XDG_DATA_HOME", ".local/share"), "pagehand", "profiles")
/** One line a command, for pagehand stats: never an argument or the page's words. */
export const RUNS = home
  ? path.join(home, "runs")
  : path.join(xdg("XDG_STATE_HOME", ".local/state"), "pagehand", "runs")
export const RUN = home
  ? path.join(home, "run")
  : process.env.XDG_RUNTIME_DIR
    ? path.join(process.env.XDG_RUNTIME_DIR, "pagehand")
    : path.join(os.tmpdir(), `pagehand-${os.userInfo().uid}`)

/** Which vault item each profile signs in with: ids and names only. A dot file, so it is never taken for a profile. */
export const HELD = path.join(PROFILES, ".vault-items.json")

/** The browser with no profile: no sign-ins, and each session has its own cookies. */
export const FRESH = "fresh"
/** The profile whose sessions each get their own context: an add-on's, or the fresh browser. */
export const shared = () => addon.shared || FRESH

export function loadConfig(): Config {
  let file: Partial<Config> = {}
  try {
    file = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"))
  } catch (e: any) {
    if (e.code !== "ENOENT") throw new Error(`${CONFIG_FILE} is not valid JSON: ${e.message}`, { cause: e })
  }
  const config = { ...DEFAULTS, ...file, ...addon.config }
  if (config.vault !== "rbw" && config.vault !== "bw") throw new Error(`vault in ${CONFIG_FILE} is rbw or bw`)
  return config
}

export function ensureDirs(): void {
  for (const d of [PROFILES, RUN]) fs.mkdirSync(d, { recursive: true, mode: 0o700 })
}

export const socketOf = (profile: string) => path.join(RUN, `${profile}.sock`)
export const lockOf = (profile: string) => path.join(RUN, `${profile}.lock`)
export const logOf = (profile: string) => path.join(RUN, `${profile}.log`)
export const noteOf = (profile: string) => path.join(RUN, `${profile}.note`)
export const profileDir = (profile: string) => path.join(PROFILES, profile)

export function profileNames(): string[] {
  try {
    return fs.readdirSync(PROFILES).filter((n) => !n.startsWith("."))
  } catch {
    return []
  }
}

/** The names in a list that share the most word starts with a name, best first, for a hint when a name is wrong. */
export function near(name: string, list: string[]): string[] {
  const split = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/)
  const words = split(name).filter((w) => w.length > 2)
  return list
    .map((n) => [n, words.filter((w) => split(n).some((t) => t.startsWith(w))).length] as const)
    .filter(([, k]) => k > 0)
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, 5)
    .map(([n]) => n)
}
