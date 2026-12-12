export const HELP = `pagehand: drive a real browser from the command line, for AI agents and scripts.

Usage: pagehand [--profile <name>] [--session <name>] [--show] [--human] [--ads] [--vault rbw|bw] <command> [args]

  <command> --help or <command> -h prints this guide without running the command.
  No --profile is the fresh browser: no sign-ins, no window, and each --session has its own cookies and tabs.
  --profile <name>  a signed-in profile that keeps its cookies. Several sessions drive it at once, each in its own window.
  --session <name>  your session (default: $PAGEHAND_SESSION, else "default").
  --show            give the browser a window (on its first start).
  --human           move, type and scroll at a person's pace.
  --ads             load this session's ads, trackers and video (blocked by default, so pages are lighter and faster).
  --vault rbw|bw    the vault command for signin and passkey (default: rbw, or "vault" in the config).

Page:    open <url> | back | reload | snapshot [-i] [--diff] [-s <sel>] [--max <chars>]
         click <sel>|<x>,<y> | fill <sel> <text> | type <sel> <text> | select <sel> <option> | check|uncheck <sel>
         fill-form '<json>'|--stdin | press <key> | hover <sel> | focus <sel> | upload <sel> <file...>
         scroll [up|down|left|right] [px] | scroll <sel> | eval [--main] <js|--stdin>
         wait <sel> | wait --text <words> | wait --gone <sel> | wait --url [part] | wait --idle | wait <ms>
           waits for the element or words to show, the element to go, the address to change (or hold part), or the
           page to go still; --timeout <ms> (30000) and exit 1 when it does not. open, click, fill and select already
           wait for what the page then loads and draws, 3 s at most, so a wait is for what comes later than that.
         screenshot [sel] [path.png] [--full] [--annotate] [--widths 1440,390]   waits for the page to be still, then
           says its title, HTTP status and h1, with ⚠ when it looks like an error page. --widths: path-1440.png and so on,
           each laid out at that width.
         snapshot -i: a button or link whose name repeats says the row it is in, (in "Old invoice"). fill, type, select,
           and a click on a button, first leave the field typed in, as a person does, so its change runs first.
         download <sel> [path]
Read:    url | title | get text|value|markdown|links|table [sel] | get attr <sel> <name> | get count <sel>
         get list <rows> '{"name": ".", "link": "a@href"}' [--all] | network [words] | errors | dialog
Dialogs: answered at once and said: alerts closed, the rest dismissed. dialog accept [text], then the action, accepts.
Tabs:    tab [list] | tab new [url] | tab <tN> | tab close [tN]
Look:    set viewport <w> <h> | set media [light|dark] [reduced-motion]
Sign-in: signin [<vault item>] [url]   signs the profile in from the vault, inside the driver. The item is named, or
           found by the page's site. Username, password and authenticator code are typed here and never shown; the
           item's passkey answers a passkey step. Without --profile, the profile is the one that signed in with the
           item before, else one named after it. A profile keeps its item, so with several items for a site it picks
           its own. signin <url> alone finds the item, and the profile, by the site.
         passkey [<vault item>] [sel]  lends the page the item's passkey for one request (sel is the button that asks).
Scripts: server [--playwright <dir>] ['<launch options JSON>']   a plain headless Chromium for a script's own
           Playwright: prints its endpoint for chromium.connect(), and stops when stdin closes. Playwright is found
           from the current folder, or <dir>. status lists each one running.
Ending:  close   ends your session, and stops the browser when no one else is on it.
Aliases: goto and navigate are open; key is press; done and stop are close.
Other:   stats [days] | status | profiles | profiles add <name> | profiles remove <name> | help | version

<sel> is @eN from the last snapshot, a CSS selector, text=Save, role=button[name="Save"], or a label in words
("Time zone"). An action answers with what came of it: the field read back, what changed on the page, a dialog, a new
tab or a new page.
Exit codes: 0 done, 1 failed, 2 not found, 3 the profile or a seat stayed busy, 5 a site warned (the session then only
reads), 6 needs a person (a locked vault, an SMS, a push). 0 and 5 and up print to stdout, the rest to stderr.
A reopened session's ↻ line, and what eval and get met on the way, go to stderr, so their stdout is the answer alone.
Time: a command ends within 60 s (deadlineSeconds), an add-on's checks included, or is dropped with exit 1. signin,
passkey, fill-form and get --all have 120 s; screenshot --full 60 s more, and 30 s more a width; wait its own time more.
A command waits up to 90 s (waitSeconds) for its turn, behind the profile's driver or its own session's earlier
command, then exits 3 without running.
Config: $XDG_CONFIG_HOME/pagehand/config.json. See https://github.com/varunswaika/pagehand
`
