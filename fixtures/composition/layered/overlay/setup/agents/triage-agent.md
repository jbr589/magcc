---
id: triage-agent
description: "Triage agent that refines the cheap read-only base agent: the parent is excluded from the emission, the refinement is emitted."
extends: scout-agent
---
## Triage output

Classify each finding as blocking, major or minor, then list the paths
concerned. Never propose a fix: only classify.
