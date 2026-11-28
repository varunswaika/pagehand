export const HELP = `pagehand: drive a real browser from the command line, for AI agents and scripts.

Usage: pagehand [--profile <name>] [--session <name>] [--show] [--human] [--vault rbw|bw] <command> [args]

  No --profile is the fresh browser: no sign-ins, no window, and each --session has its own cookies and tabs.
  --profile <name>  a signed-in profile that keeps its cookies. One session drives it at a time; others wait in line.
  --session <name>  your session (default: $PAGEHAND_SESSION, else "default").
  --show            give the browser a window (on its first start).
  --human           move, type and scroll at a person's pace.
  --vault rbw|bw    the vault command for signin and passkey (default: rbw, or "vault" in the config).

Page:    open <url> | back | reload | snapshot [-i] | click <sel> | fill <sel> <text> | type <sel> <text>
         press <key> | hover <sel> | select <sel> <value...> | upload <sel> <file...>
         scroll [up|down|left|right] [px] | wait <ms|sel> | get url|title|text [sel] | eval <js|--stdin>
         screenshot [sel] [path.png] [--full] | download <sel> [path]
Tabs:    tab [list] | tab new [url] | tab <tN> | tab close [tN]
Look:    set viewport <w> <h> | set media [light|dark] [reduced-motion]
Sign-in: signin [<vault item>] [url]   signs the profile in from the vault, inside the driver. The item is named, or
           found by the page's site. Username, password and authenticator code are typed here and never shown; the
           item's passkey answers a passkey step. Without --profile, the profile is named after the item.
         passkey [<vault item>] [sel]  lends the page the item's passkey for one request (sel is the button that asks).
Ending:  close   ends your session, and stops the browser when no one else is on it.
Other:   status | profiles | profiles add <name> | profiles remove <name> | help | version

<sel> is @eN from the last snapshot, a CSS selector, text=Save, or role=button[name="Save"].
Exit codes: 0 done, 1 failed, 3 the profile or a seat stayed busy, 5 a site warned (the session then only reads).
Config: $XDG_CONFIG_HOME/pagehand/config.json. See https://github.com/varunswaika/pagehand
`
