<!-- Generated from shared-base:memory/guardrails/ — do not edit by hand. -->

<!-- from shared-base:memory/guardrails/delegation-cap.md -->
## Explicit delegation cap

> severity: important · applies_to: **

A subagent **multiplies** cost and latency: it re-establishes its context,
re-explores, reports, and the caller re-reads that report. Delegating is justified for
work that is genuinely **independent and parallelisable** (broad
multi-file investigation, disjoint leads) — not for what one would do oneself in
a few tool calls, nor for **verifying one's own work**.
Prefer **one** well-briefed subagent the first time to several badly briefed ones,
and never redo a subagent's work once it has reported.
The subagents of one independent batch are launched **in parallel**, in a
single message.
