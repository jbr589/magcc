---
phase: foundation — language of emitted hook bodies
statut: accepted
created: 2026-07-01
entrees: ADR-001 §3.3 · IR-SPEC.md §7 · official Claude Code docs (hooks · Windows installation)
nature: DECISION (ADR)
amende: ADR-001 §3.3
---

# ADR-003 — Hook bodies in Node (canonical), for native Windows support

ADR. Fixes **what the hook bodies emitted** by magcc **are written in**. Revises the
decision §3.3 of ADR-001 ("emitted hook bodies stay bash") in light of
a new target requirement: **Claude Code must work on native Windows
(without WSL or Git Bash)**.

> Trigger: the hook execution target was implicitly unix (WSL/macOS/
> Linux). By adding native Windows to the matrix, bash bodies cease to be
> executable — and do so **silently**, which is the worst case for a
> guardrail.

---

## 1. Context

ADR-001 §3.3 froze the hook bodies in **bash** for two reasons: hooks are shell
glue, and **latency** (a `PreToolUse`
fires on every tool call — bash ~5 ms vs Node cold start ~50–150 ms). The
TS compiler *generates and wires* the hooks around a single **canonical bash body**
(`setup/hooks/impl/<id>.sh`): Claude Code via `settings.json` (`command` → the `.sh`),
opencode via a thin `.js` plugin that `runBashHook(<.sh>)`.

**What changes.** On native Windows, Claude Code runs hook commands through
**Git Bash if Git for Windows is installed, otherwise PowerShell** (official
installation doc). Bash bodies rely on: the `#!/bin/bash` shebang, `source`, `jq`,
GNU coreutils (`stat -c %Y`, `basename`, `date +%s`) and a hard-coded `/tmp` path.
Consequences:

- **Without Git Bash** (PowerShell fallback): PowerShell has no `.sh` association →
  exit ≠ 0/2 → **non-blocking error** → the action goes through. A guard hook (e.g. a write gate) **fails open
  silently** (instead of failing closed), with error noise on every `Write`/`Skill`/prompt.
- **With Git Bash**: the `.sh` runs, but `jq` **is not shipped** with Git for
  Windows. Yet such scripts typically do `jq … 2>/dev/null` + `// empty` → if `jq` is missing,
  `FILE_PATH` becomes empty and `[ -z "$FILE_PATH" ] && exit 0` → **silent fail-open
  gate**. The hard-coded `/tmp` does not exist under Windows either.

In other words, the "native Windows" target is **incompatible with bash bodies**,
and the failure is invisible — unacceptable for a process guardrail.

## 2. Decision

**Emitted hook bodies move from bash to Node/JS (`.mjs`), the single canonical
language.** Node is **guaranteed present** (Claude Code depends on it), **cross-platform**,
and **free of external dependencies** — this removes `bash` + `jq` + GNU coreutils in one go.
It is also the cross-platform pattern **recommended by the official docs** for hooks.

**One body per hook**, reused by the targets (the "one logic → several
targets" principle of ADR-001 §3.3 is kept, only the language changes):

- **Claude Code** → `settings.json` entry: `command` invoking `node <…>/<id>.mjs`
  (the shell — Git Bash or PowerShell — merely launches `node`, which resolves everything).
- **opencode** → the thin plugin **imports and calls the module in process** (no more
  `spawnSync("bash", …)`, hence faster — see §3).
- **Any in-process runtime** (not emitted today) → `require`/`import` of the module.

The canonical `.mjs` exposes a **pure function** (e.g. `evaluate(payload)`) **and** a
`main()` (stdin reading + exit code) to serve both modes — CLI for Claude,
import for opencode — without duplicating the logic.

## 3. What this revises in ADR-001 §3.3

The **latency** argument is requalified, not denied:

1. **On opencode**, the hook **already runs in Node** (the plugin). The `runBashHook`
   bridge **spawns a bash subprocess** — that is an **overhead**, not a gain.
   An in-process Node hook is **faster** there.
2. **On Windows Git Bash**, process spawning (fork emulation: `jq`, `stat`,
   `date`, `basename`) is **slow** — the "bash 5 ms" assumption **reverses** there.
3. **On native unix Claude Code**, the Node cold start (~50–150 ms) on every
   `PreToolUse` **remains real** — an **accepted cost** in exchange for Windows portability
   and **removing the `jq` dependency** (hence the silent fail-open).

"Hooks = bash" is therefore **explicitly dropped for the hook bodies emitted by magcc**:
bash suits the internal glue of a unix project, not what a **compiler** generates for
heterogeneous runtimes including Windows.

## 4. Consequences

- **Positive**: real native Windows portability; removal of the
  `bash`/`jq`/coreutils dependencies (including on macOS/Linux → end of the silent fail-open if
  `jq` is missing); hook bodies **homogeneous** with the compiler (JS/TS); `/tmp` →
  `os.tmpdir()` and path-separator normalisation (fixes two latent Windows
  bugs).
- **Cost**: Node cold start on `PreToolUse` in a native unix Claude context;
  rewriting the existing implementations + the shared library + the emitters + the tests + the
  interface labels.

## 5. Out of scope

- Rewriting the **compiler** (already TS — ADR-001).
- The **sandbox/docker glue** (out of scope for magcc).
- Adding a **per-hook `runtime: bash|node` flag**: rejected — Node is canonical and
  unique; a hybrid would serve no current hook (all must run on Windows)
  and would double the emission paths to maintain.

## 6. Status

**Accepted.** Amends ADR-001 §3.3 (emitted hook bodies are no longer bash but
Node).
