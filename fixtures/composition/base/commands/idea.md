---
id: idea
description: "Captures a raw idea in an ideas list, without analysis — so that nothing is lost during a session."
tier: fast
capabilities: [read, write]
args:
  - { name: idee, required: false }
---
Idea to capture: {{idee}}

Write the idea as is into `docs/ideas/idea-<slug>.md` (short kebab-case slug,
derived from the subject). Do not analyse it, add no plan or next steps: you capture,
the user stays in charge of what follows.
