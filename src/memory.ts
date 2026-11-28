// How much memory a browser uses: the resident size of every process under the server (Chromium and its renderers,
// GPU and utility processes), from ps, which Linux and macOS both have.
import { execFileSync } from "node:child_process"

/** Megabytes held by the processes below root, not counting root itself. */
export function treeMB(root: number = process.pid): number {
  let out: string
  try {
    out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,rss="], { encoding: "utf8", timeout: 5000 })
  } catch {
    return 0
  }
  const kids = new Map<number, number[]>(),
    rss = new Map<number, number>()
  for (const line of out.split("\n")) {
    const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number)
    if (!pid) continue
    rss.set(pid, kb || 0)
    if (!kids.has(ppid)) kids.set(ppid, [])
    kids.get(ppid)!.push(pid)
  }
  let kb = 0
  const todo = [...(kids.get(root) || [])]
  while (todo.length) {
    const pid = todo.pop()!
    kb += rss.get(pid) || 0
    todo.push(...(kids.get(pid) || []))
  }
  return Math.round(kb / 1024)
}
