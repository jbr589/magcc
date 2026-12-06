---
id: engineer-agent
description: "Implementation agent, specialised for this project — inherits the `engineer` role FROM THE BASE via `extends` (cross-setup, IR-SPEC §11bis.5), plus one project guardrail. OVERRIDE composition case + fine-grained refinement via `extends`."
extends: engineer
tier: inherit
---
## Guardrails

Never modify a generated file by hand (read the header before editing).
Flag any scope ambiguity rather than guessing. **In addition, for this
project**: any change under `db/migrations/**` must include its
rollback script in the same commit.
