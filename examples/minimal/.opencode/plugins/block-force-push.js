// Generated from setup/hooks/block-force-push.toml — do not edit by hand.

import { evaluate } from "../hooks/block-force-push.mjs"

const MATCH_TOOLS = new Set(["bash"])

export const BlockForcePushPlugin = async ({ $ }) => {
  return {
    "tool.execute.before": async (input, output) => {
      if (MATCH_TOOLS.size && !MATCH_TOOLS.has(input.tool)) return
      const filePath = output?.args?.file_path || output?.args?.filePath
      if (!filePath) return
      const payload = { tool_input: { file_path: filePath }, session_id: input.sessionID }
      const v = evaluate(payload)
      if (v.block) throw new Error(v.message)
    },
  }
}
