// Generated from setup/hooks/block-force-push.toml — do not edit by hand.

import { evaluate } from "../hooks/block-force-push.mjs"

const MATCH_TOOLS = new Set(["bash", "shell"])

export default {
  id: "magcc-block-force-push",
  setup(ctx) {
    ctx.tool.hook("execute.before", async (e) => {
      if (MATCH_TOOLS.size && !MATCH_TOOLS.has(e.tool)) return
      const args = e.input && typeof e.input === "object" ? e.input : {}
      const filePath = args.file_path || args.filePath
      const payload = {
        tool_input: filePath ? { ...args, file_path: filePath } : { ...args },
        tool_name: e.tool,
        session_id: e.sessionID,
      }
      const v = await evaluate(payload)
      if (v.block) throw new Error(v.message || v.reason || "blocked by hook block-force-push")
    })
  },
}
