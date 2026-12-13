// Generated from setup/hooks/block-force-push.toml — do not edit by hand.

import { evaluate } from "../hooks/block-force-push.mjs"

const MATCH_TOOLS = new Set(["bash", "shell"])

export const BlockForcePushPlugin = async ({ $ }) => {
  return {
    "tool.execute.before": async (input, output) => {
      if (MATCH_TOOLS.size && !MATCH_TOOLS.has(input.tool)) return
      const args = output?.args ?? {}
      const filePath = args.file_path || args.filePath
      const payload = {
        tool_input: filePath ? { ...args, file_path: filePath } : { ...args },
        tool_name: input.tool,
        session_id: input.sessionID,
      }
      const v = evaluate(payload)
      if (v.block) throw new Error(v.message || v.reason || "blocked by hook block-force-push")
    },
  }
}
