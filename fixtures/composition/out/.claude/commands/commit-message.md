---
description: "Writes a concise commit message from the currently staged diff."
model: haiku
allowed-tools: Read, Bash
---
<!-- Generated from setup/commands/commit-message.md — do not edit by hand. -->

Analyse the staged diff ($ARGUMENTS) and propose a short commit message (1-2 sentences)
that explains the *why* rather than the *what*. Never run `git commit` yourself.
