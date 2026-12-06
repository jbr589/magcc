// Generated from setup/hooks/block-force-push.toml — do not edit by hand.

import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { dirname, join } from "node:path"

const HERE = dirname(fileURLToPath(import.meta.url))
const GUARD = join(HERE, "..", "..", "magcc-hooks", "block-force-push.mjs")

/** path/file_path/filePath -- "path" is the REAL pi field (write/edit/read/grep/find),
 * "file_path"/"filePath" are the historical Claude Code conventions of the existing
 * .mjs bodies (setup/hooks/impl/*.mjs) -- best effort as long as no hook is pi-only. */
function pathOf(input) {
  return input && (input.path ?? input.file_path ?? input.filePath)
}

function runGuard(payload) {
  return new Promise((resolve) => {
    const child = spawn("node", [GUARD], { stdio: ["pipe", "pipe", "pipe"] })
    let stderr = ""
    child.stderr.on("data", (d) => { stderr += String(d) })
    child.on("error", (e) => resolve({ code: 1, stderr: String(e) }))
    child.on("close", (code) => resolve({ code: code ?? 0, stderr }))
    child.stdin.write(JSON.stringify(payload))
    child.stdin.end()
  })
}

const MATCH_TOOLS = new Set(["bash"])

export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    if (MATCH_TOOLS.size && !MATCH_TOOLS.has(event.toolName)) return
    const input = event.input ?? {}
    const filePath = pathOf(input)
    const payload = {
      tool_input: filePath ? { ...input, file_path: filePath } : input,
      tool_name: event.toolName,
      session_id: ctx?.sessionManager?.getSessionId?.(),
      cwd: ctx?.cwd,
    }
    const r = await runGuard(payload)
    if (r.code === 2) return { block: true, reason: r.stderr.trim() || "blocked by guard" }
  })
}
