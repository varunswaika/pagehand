// What is typed into a password or one-time-code field should not come back to the agent by accident. Before any
// answer leaves the server, each such field's value, in every frame and open shadow root of the page, reads ••••.
// This guards against slips (a snapshot, a text read, an error that quotes the page). It is not a sandbox: a script
// run with eval could still copy a value somewhere else first. See SECURITY.md.

/** Page script that lists the values of every password and one-time-code field. */
export const SECRET_FIELDS = `(function all(root) {
  return [...root.querySelectorAll('input'), ...[...root.querySelectorAll('*')].filter(e => e.shadowRoot).flatMap(e => all(e.shadowRoot))];
})(document).filter(e => e.type === 'password' ||
  /(^|\\s)(current-password|new-password|one-time-code)(\\s|$)/i.test(e.getAttribute('autocomplete') || '')).map(e => e.value).filter(Boolean)`

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * Replaces each secret in out with ••••. A value of three characters or more goes wherever it appears. A shorter one
 * (half typed, say) only goes where it is clearly the field's value: in quotes, or as the value on a snapshot line.
 */
export function mask(out: string, values: string[]): string {
  for (const v of [...new Set(values)].sort((a, b) => b.length - a.length)) {
    const forms = [v, JSON.stringify(v).slice(1, -1)]
    if (v.length >= 3) for (const f of forms) out = out.split(f).join("••••")
    else
      for (const f of forms) {
        out = out.split(`"${f}"`).join('"••••"').split(`\\"${f}\\"`).join('\\"••••\\"')
        out = out.replace(new RegExp(`^(\\s*- \\w+ [^\\n]*\\]: )${escape(f)}$`, "gm"), "$1••••")
      }
  }
  return out
}

/** Hides known secrets (a password, a code) in a line, for errors raised while signing in. */
export function hide(text: string, secrets: string[]): string {
  return secrets.filter((x) => x && x.length > 2).reduce((a, x) => a.split(x).join("[hidden]"), String(text))
}
