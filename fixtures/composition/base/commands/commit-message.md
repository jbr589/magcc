---
id: commit-message
description: "Writes a concise commit message from the currently staged diff."
tier: fast
capabilities: [read, shell]
args:
  - { name: scope, required: false, default: "" }
---
Analyse the staged diff ({{scope}}) and propose a short commit message (1-2 sentences)
that explains the *why* rather than the *what*. Never run `git commit` yourself.
