---
description: "Read-only agent: explores and summarises, modifies nothing."
mode: subagent
model: github-copilot/model-fast-1
permission:
  write: deny
  edit: deny
  bash: deny
  shell: deny
  webfetch: deny
  websearch: deny
  task: deny
  "automation*": deny
  execute: deny
  "opencode_worktree_*": deny
  "opencode_session_*": deny
  browser: deny
  "browser_*": deny
  classify: deny
  "generate_*": deny
  cd: deny
  "machine_*": deny
  "opencode_artifact_*": deny
---
<!-- Generated from setup/agents/reader.md — do not edit by hand. -->

You read the requested code and report a concise summary. You modify no file.
