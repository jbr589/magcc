// @jbr589/emitter-pi — body of the pi extension that runs the subagents.
//
// pi has NO native subagent: the capability comes from a TS extension
// (`.pi/extensions/<name>/index.ts`, auto-discovered after trust). The choice is
// to emit OUR extension rather than depend on the third-party npm package
// `pi-subagents` — an unpinned dependency would weaken the 0-drift parity and
// add an unaudited third party to the agents' execution path.
//
// ORIGIN: MINIMAL rewrite of the official example of the installed package
// (`@earendil-works/pi-coding-agent` 0.82.1) —
//   <pi package>/examples/extensions/subagent/index.ts   (1015 lines)
//   <pi package>/examples/extensions/subagent/agents.ts  (126 lines)
// We keep ONLY what is strictly necessary:
//   - a single invocation mode (agent + task), no parallel/chain/user·project scope;
//   - agent discovery restricted to ".pi/agents" (the PROJECT directory emitted by
//     `emitPiAgents`, see `./agents.ts`) — no "user"/"both" scope;
//   - NO TUI rendering (formatToolCall, themes, `pi-tui` components): raw text output;
//   - NO JSON mode (`--mode json` + parsing of `message_end`/`tool_result_end` events,
//     ~150 lines in the example): plain print mode (`-p`), stdout IS the final
//     response (`docs/usage.md`: "-p, --print | Print response and exit").
// ZERO npm dependency added: `typebox` and `@earendil-works/pi-coding-agent` (TYPE-only
// import, erased at compile time) are resolved by pi ITSELF for any extension through
// its `VIRTUAL_MODULES`/jiti aliases (`dist/core/extensions/loader.js`, checked on the
// 0.82.1 installation) — the target project needs NO additional `node_modules` entry
// for these two imports.
//
// SHAPE: this file exports a STRING LITERAL — `emit()` NEVER reads an asset from disk
// at emission time (BACKEND-CONTRACT: an emitter is pure), which guarantees bit-for-bit
// reproducibility (0-drift parity).
//
// Provider hard-coded ('deepseek', literally — NOT interpolated): MUST stay in sync
// with `PROVIDER` in `./index.ts` (the same provider that resolves the `model:` values
// emitted in the agent definitions, `./agents.ts`); both are constants of THIS module,
// changed together if the reference provider ever changes.
//
// `.pi/agents/<id>.md` format consumed (contract private to this extension, NOT the
// official example's format): FLAT frontmatter (one key/value pair per line, scalar
// values, JSON-quoted string for `description` — exactly what `piAgentFile` emits in
// `./agents.ts`), `name`/`description` required, `tools` (CSV), `model`, `thinking`
// (`off|minimal|low|medium|high|xhigh|max`, IR → pi mapping = IDENTITY) optional. The
// body is the agent's system prompt; the "generated" header (HTML block comment,
// `generatedHeader`) is stripped before it is sent to the model — it is a traceability
// artefact of the repository, not content useful to the prompt.
//
// HARDENING (measured on a real pi 0.83.0): two defects measured in the original
// extension, fixed below.
//
//   (a) Mandatory timeout — AND kill of the GROUP, not of the child alone. The
//       `pi -p` spawn was bounded by nothing: ~3 start-ups out of 12 measured froze
//       before `session_start`, and a subagent could then hang INDEFINITELY and block
//       the caller. Pattern: `setTimeout` + a `settled` guard + a rejection quoting the exceeded
//       duration. REVISION: a first draft killed only the child `pi` process via
//       `proc.kill("SIGKILL")` — measured end to end: a grandchild launched BY the
//       child's bash tool (e.g. a long command) SURVIVES the kill of the child alone,
//       keeping the stdio pipes open — the `close` event then NEVER fires and every
//       expired subagent leaves an open handle in pi (leak). Fix: spawn with
//       `detached: process.platform !== "win32"` (precondition — without it,
//       pgid(child)==pgid(host pi process), and killing the group would kill pi
//       itself); kill via the `killGroup(pid, signal)` helper: POSIX →
//       `process.kill(-pid, signal)` (the WHOLE group, the same group-kill pattern as the
//       project's own process-supervision tooling), `win32` → declared fallback to killing the child
//       alone (no POSIX process group on Windows). `killGroup` itself absorbs the ESRCH
//       exception that `process.kill(-pid, …)` raises on an already-dead group (a single
//       absorption point, never a `console.log` — an exception in a `setTimeout`
//       callback would fall INTO the host pi process, not into a cleanly rejected
//       promise). Source of the timeout value: an EMITTED constant
//       (`DEFAULT_TIMEOUT_MS`, deterministic, 0-drift parity), overridable AT RUN TIME
//       by the environment variable `MAGCC_SUBAGENT_TIMEOUT_MS` — never a read of a
//       machine-local registry (BACKEND-CONTRACT boundary rule): same pattern as the
//       emitted hooks, which read their configuration from the environment. Closed
//       vocabulary (CLAUDE.md "WARN + drop, never a silent cast"): an invalid
//       environment value (non-finite, <= 0) is dropped in favour of the default, and
//       the decision is traced in `details.timeoutSource`. The original `AbortSignal`
//       wiring (cancellation triggered BY pi) is KEPT in addition to the timeout — two
//       different cases (clean cancellation vs a frozen process that listens to
//       nothing) — and REINFORCED likewise: the abort path also kills the GROUP
//       (`killGroup(pid, "SIGTERM")`, same guarded helper), and removes its own
//       listener when the promise settles (close/error/timeout) — measured: a
//       `{once:true}` listener left in place stays armed after resolution, and a late
//       abort would kill an already-dead group; `killGroup` already absorbs the ESRCH,
//       but leaving the listener dangling is an avoidable leak — the cause is removed
//       in addition to the safety net.
//
//   (a bis) RETRY (end-to-end proof on a real pi 0.84.0): killing the group alone is
//       NOT enough. pi's bash tool spawns EVERY command with `detached: true`
//       (`<pi package>/dist/core/tools/bash.js:56`): the grandchild launched by the
//       CHILD AGENT's bash tool therefore lives in a SESSION separate from that child
//       (sid measured as distinct: child pgid=sid=196476, grandchild pgid=sid=196623) —
//       `process.kill(-childPid, …)` STRUCTURALLY cannot reach it, whatever the signal.
//       Replay of the proof on the literal emitted before this fix: the tracer
//       grandchild SURVIVED the timeout (1 survivor in the /proc sweep). Fix: a second
//       helper `killDescendants(pid, signal)` that walks down the process tree via
//       `/proc` (Linux — parent→children map from `/proc/<pid>/stat`, ppid field, BFS
//       from the root), called BEFORE `killGroup` at both call sites (timeout SIGKILL,
//       abort SIGTERM) — MEASURED ORDER, NOT an arbitrary choice: a group SIGKILL that
//       kills the "pi" process CAUSES the IMMEDIATE reparenting (kernel side, as soon as
//       the parent exits, not only after a `wait()`) of the grandchildren in a separate
//       session, which then lose their ppid→rootPid link BEFORE `/proc` is swept —
//       tested in the reverse order (killGroup then killDescendants): 0 descendants
//       found, survivor confirmed (see the inline comment on `runPi`). `/proc` missing
//       (non-Linux): declared fallback to 0 killed — a narrower guarantee, same doctrine
//       as `killGroup`'s win32 fallback. Killing the group remains a proven gain in
//       itself (A/B with a shim: a grandchild that stayed IN the group dies as soon as
//       `killGroup` runs, handle leak closed); the /proc walk covers the case
//       structurally out of the group's reach.
//
//   (b) Tool result contract. `AgentToolResult<T>` (0.83.0,
//       @earendil-works/pi-agent-core/dist/types.d.ts) requires `content` AND `details`,
//       and admits NO third status field — the pi runtime (`agent-loop.js`) decides on
//       failure from a `throw`, never from a returned field: the former
//       `{content, <failure status>}` left that field SILENTLY IGNORED by tsc as well as
//       by the runtime, so a failing agent came back as a success. Pattern: `throw new Error(...)` for an unknown agent, spawn failure, exit code ≠ 0 and
//       timeout; a structured `{content, details}` for success. The explicit return
//       annotation `Promise<AgentToolResult<unknown>>` on `execute` is NON-NEGOTIABLE
//       (measured): without it, that surplus field silently passes the typecheck
//       (structural checking, not nominal); with it, `tsc` rejects it (excess property on
//       a direct return literal).
//
//       Do NOT confuse it with `ToolResultEventResult` (dist/core/extensions/types.d.ts):
//       that type, used by the post-tool hook wrapper emitted by `./hooks.ts`, has an
//       optional failure-status field that is perfectly LEGITIMATE for that contract —
//       THIS file does not touch it, doing so would be a regression.
//
// Verification: this literal is a string, therefore invisible to `tsc`; it was materialised
// and typechecked once against pi's real `.d.ts`.

export const PI_SUBAGENT_EXTENSION = `import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Reference provider, hard-coded here on purpose: it is the same provider that resolves
// the \`model:\` values written in the generated agent definitions (.pi/agents/*.md), so
// that the model an agent declares and the provider this extension launches always agree.
// It is a literal, not an interpolation, so that this file stays a fixed, reproducible
// artefact; if the reference provider ever changes, this value changes with the agent
// definitions, in the same regeneration.
const PROVIDER = "deepseek";

/** Timeout of the \`pi -p\` child process. EMITTED constant (deterministic, zero-drift parity);
 * overridable AT RUN TIME by MAGCC_SUBAGENT_TIMEOUT_MS — never a read of a
 * machine-local registry: the file stays identical on every machine, and only the
 * environment of the running process can change the value (same pattern as the
 * generated hooks, which read their configuration from the environment). */
const DEFAULT_TIMEOUT_MS = 900000;

/** Resolves the effective timeout. Closed vocabulary: an invalid value (non-finite, <= 0)
 * is dropped in favour of the default, never cast silently — the decision is traced in
 * details.timeoutSource, never via console.log (TUI pollution). */
function resolveTimeoutMs(): { timeoutMs: number; source: string } {
  const raw = process.env.MAGCC_SUBAGENT_TIMEOUT_MS;
  if (raw === undefined || raw === "") return { timeoutMs: DEFAULT_TIMEOUT_MS, source: "default" };
  const parsed = Number(raw);
  if (Number.isFinite(parsed) && parsed > 0) {
    return { timeoutMs: parsed, source: "env:MAGCC_SUBAGENT_TIMEOUT_MS" };
  }
  return { timeoutMs: DEFAULT_TIMEOUT_MS, source: \`default (MAGCC_SUBAGENT_TIMEOUT_MS invalid: \${raw})\` };
}

interface AgentDef {
  name: string;
  tools?: string[];
  model?: string;
  thinking?: string;
  systemPrompt: string;
}

/** Strips the "generated file" header (HTML block comment) placed on the generated agent files. */
function stripGeneratedHeader(body: string): string {
  return body.replace(/^<!--[^\\n]*-->\\n\\n?/, "").trim();
}

/** Parses a FLAT frontmatter (one key/value pair per line, see piAgentFile). */
function parseAgentMd(content: string): AgentDef | null {
  const m = content.match(/^---\\n([\\s\\S]*?)\\n---\\n([\\s\\S]*)$/);
  if (!m) return null;
  const [, fm, rawBody] = m;
  const fields: Record<string, string> = {};
  for (const line of fm.split("\\n")) {
    const kv = line.match(/^([a-zA-Z][\\w-]*):\\s?(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        // badly quoted value: kept as is rather than failing the parse.
      }
    }
    fields[kv[1]] = value;
  }
  const { name, description } = fields;
  if (!name || !description) return null;
  const { tools } = fields;
  return {
    name,
    tools: tools ? tools.split(",").map((t) => t.trim()).filter(Boolean) : undefined,
    model: fields.model || undefined,
    thinking: fields.thinking || undefined,
    systemPrompt: stripGeneratedHeader(rawBody),
  };
}

/** Discovers the project agents under .pi/agents (generated next to this extension — no user/both scope). */
function discoverAgents(cwd: string): AgentDef[] {
  const dir = path.join(cwd, ".pi", "agents");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const agents: AgentDef[] = [];
  for (const entry of entries) {
    const { name } = entry;
    if (!name.endsWith(".md")) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    let content: string;
    try {
      content = fs.readFileSync(path.join(dir, name), "utf-8");
    } catch {
      continue;
    }
    const parsed = parseAgentMd(content);
    if (parsed) agents.push(parsed);
  }
  return agents;
}

// The task is NEVER pushed into argv: it travels on the child's stdin (see runPi). As a last
// argument, pi would read it as an option (\`--tools=write,bash\` widens the child's tool list, \`-x\`
// is rejected) or as a file to attach (an \`@...\` task), and the \`--\` separator does not help:
// pi does not recognise it (installed version 0.84.2, \`dist/cli/args.js\`: the \`--\` is swallowed
// as an unknown flag and the message is lost). pi applies \`trim()\` to what it reads on stdin, so
// leading and trailing blanks of the task are dropped; an empty or blank task is refused by the
// caller BEFORE any spawn (pi would reduce it to \`undefined\`).
function buildArgs(agent: AgentDef): string[] {
  const args = ["-p", "--no-session"];
  if (agent.model) args.push("--provider", PROVIDER, "--model", agent.model);
  if (agent.thinking) args.push("--thinking", agent.thinking);
  const { tools } = agent;
  if (tools && tools.length > 0) args.push("--tools", tools.join(","));
  if (agent.systemPrompt) args.push("--append-system-prompt", agent.systemPrompt);
  return args;
}

/** Sends \`signal\` to the process GROUP of \`pid\` (negative pid — precondition: spawn with
 * \`detached: true\`, see runPi): a \`pi -p\` child can spawn grandchildren (the agent's bash
 * tool) that do NOT receive a signal sent to the child alone, as measured when hardening
 * this extension. \`win32\` has no POSIX process group:
 * declared fallback to killing the child alone, left to the caller (returns \`false\`). A
 * single point where the exception is absorbed (ESRCH on an already-dead group — \`process.kill(-pid, …)\`
 * THROWS where a kill on the child alone is a silent no-op): never a \`console.log\` here,
 * an exception in a \`setTimeout\` callback or \`abort\` listener would fall into the host pi
 * process rather than into a cleanly rejected promise. */
function killGroup(pid: number, signal: NodeJS.Signals): boolean {
  if (process.platform === "win32") return false;
  try {
    process.kill(-pid, signal);
    return true;
  } catch {
    // Group already terminated (ESRCH) — harmless, absorbed here.
    return false;
  }
}

/** Kills the TRANSITIVE DESCENDANTS of \`rootPid\` by sweeping \`/proc\` (Linux only):
 * \`killGroup\` is not enough when a grandchild is spawned in a SESSION separate from the
 * group targeted by \`process.kill(-pid, …)\` — measured end to end:
 * pi's bash tool spawns EACH command with \`detached: true\` (\`<pi package>/dist/core/
 * tools/bash.js:56\`), so the grandchild launched by the child agent lives in a group AND a
 * session distinct from that child. \`/proc\` absent (non-Linux): declared fallback to 0 killed — same
 * doctrine as the win32 fallback of \`killGroup\` (narrower guarantee, never an error). Anti-
 * race: re-scan + re-kill until stable (no descendant left), capped at 3 passes
 * — a process can spawn another between two sweeps. */
function killDescendants(rootPid: number, signal: NodeJS.Signals): number {
  if (!fs.existsSync("/proc")) return 0;
  let killed = 0;
  for (let pass = 0; pass < 3; pass++) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync("/proc", { withFileTypes: true });
    } catch {
      return killed;
    }
    // Parent→children map rebuilt ON EACH pass (anti-race) from
    // /proc/<pid>/stat: ppid is the 4th field, but comm (2nd field, in parentheses) can
    // itself contain spaces and parentheses — we parse from the LAST ')' rather than
    // naively splitting the line on spaces.
    const childrenOf = new Map<number, number[]>();
    for (const entry of entries) {
      const { name } = entry;
      if (!entry.isDirectory() || !/^[0-9]+$/.test(name)) continue;
      try {
        const stat = fs.readFileSync(path.join("/proc", name, "stat"), "utf-8");
        const afterComm = stat.slice(stat.lastIndexOf(")") + 1).trim().split(/\\s+/);
        const ppid = Number(afterComm[1]); // [state, ppid, pgrp, session, ...] after comm
        if (!Number.isFinite(ppid)) continue;
        const list = childrenOf.get(ppid);
        if (list) list.push(Number(name));
        else childrenOf.set(ppid, [Number(name)]);
      } catch {
        // process vanished between readdir and read (normal race) — ignored.
      }
    }
    const descendants: number[] = [];
    const seen = new Set<number>([rootPid]);
    const queue = [rootPid];
    while (queue.length > 0) {
      const pid = queue.shift()!;
      for (const child of childrenOf.get(pid) ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        descendants.push(child);
        queue.push(child);
      }
    }
    if (descendants.length === 0) break;
    for (const pid of descendants) {
      try {
        process.kill(pid, signal);
        killed++;
      } catch {
        // already dead (ESRCH) — harmless, absorbed here.
      }
    }
  }
  return killed;
}

/** Spawn of \`pi -p\` with an explicit timeout (/proc descent of the descendants THEN kill of the
 * GROUP — \`killDescendants\` then \`killGroup\`, MEASURED ORDER: reversing it would lose the
 * grandchildren in a separate session to the kernel reparenting triggered by the group's SIGKILL,
 * see the ORDER comment in the timeout callback below; rejection quoting the elapsed duration, fallback to
 * the child alone if killGroup fails) and AbortSignal wiring (cancellation triggered by pi, same
 * pair in the same order): the two cover different cases (frozen process vs clean cancellation:
 * a frozen process listens to nothing, a clean cancellation is requested by pi itself). \`detached: true\` (outside win32) is the precondition
 * of the group kill: without it, pgid(child) == pgid(host pi process), and \`killGroup\` would
 * kill the host. The /proc descent, for its part, does not depend on \`detached\` — it covers the
 * case where a grandchild is in a DIFFERENT group/session from the child, structurally out of
 * reach of \`killGroup\` (see \`killDescendants\`). */
function runPi(
  args: string[],
  task: string,
  cwd: string,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn("pi", args, {
      cwd,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    // The task goes to stdin, written then closed (pi reads stdin to EOF). A pi that exits
    // without reading it raises EPIPE on the stdin socket: absorbed here (an unhandled 'error'
    // event would crash the host pi process) — the result follows pi's exit code, as for
    // every other failure of the child.
    proc.stdin.on("error", () => {});
    proc.stdin.end(task);
    let stdout = "";
    let stderr = "";
    let settled = false;
    let onAbort: (() => void) | undefined;
    const cleanupAbort = () => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupAbort();
      // ORDER: killDescendants BEFORE killGroup — measured end to end:
      // a group SIGKILL that kills the "pi" process CAUSES the IMMEDIATE reparenting (kernel
      // side, as soon as the parent exits — not only after a wait()) of the grandchildren
      // spawned in a separate session, which then lose their ppid→rootPid link before /proc
      // is even swept: in the reverse order (killGroup THEN killDescendants), the tracer
      // grandchild stayed invisible to the sweep (0 descendants found, survivor
      // confirmed by an end-to-end test with a grandchild in a separate session). Sweeping /proc FIRST,
      // while the parent link is still intact, is therefore required for the
      // "no survivor" guarantee — not a matter of taste.
      const { pid } = proc;
      killDescendants(pid!, "SIGKILL");
      if (!killGroup(pid!, "SIGKILL")) proc.kill("SIGKILL");
      reject(
        new Error(
          \`subagent: timeout after \${Math.round(timeoutMs / 1000)}s (\${timeoutMs}ms) — "pi" process killed (cwd=\${cwd}).\`,
        ),
      );
    }, timeoutMs);
    proc.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    proc.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupAbort();
      resolve({ stdout, stderr, exitCode: code ?? 0 });
    });
    proc.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanupAbort();
      reject(err instanceof Error ? err : new Error(String(err)));
    });
    if (signal) {
      onAbort = () => {
        if (settled) return;
        // ORDER: killDescendants BEFORE killGroup — see runPi above (same reparenting
        // race).
        const { pid } = proc;
        killDescendants(pid!, "SIGTERM");
        if (!killGroup(pid!, "SIGTERM")) proc.kill("SIGTERM");
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

const SubagentParams = Type.Object({
  agent: Type.String({ description: "Name of the agent to delegate to (file .pi/agents/<id>.md)" }),
  task: Type.String({ description: "Task to hand to the agent, isolated context (--no-session)" }),
});

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "subagent",
    label: "Subagent",
    description:
      "Delegates a task to a subagent defined under .pi/agents/*.md, in an isolated context " +
      "(child pi process, --no-session). One agent per call.",
    parameters: SubagentParams,
    async execute(_toolCallId, params, signal, _onUpdate, ctx: ExtensionContext): Promise<AgentToolResult<unknown>> {
      const agents = discoverAgents(ctx.cwd);
      const agent = agents.find(({ name }) => name === params.agent);
      if (!agent) {
        const available = agents.map(({ name }) => name).join(", ") || "none";
        throw new Error(\`subagent: unknown agent "\${params.agent}". Available: \${available}.\`);
      }
      if (params.task.trim() === "") {
        throw new Error(\`subagent: empty task for agent "\${params.agent}" — pass a non-blank task.\`);
      }
      const { timeoutMs, source } = resolveTimeoutMs();
      const { stdout, stderr, exitCode } = await runPi(buildArgs(agent), params.task, ctx.cwd, signal, timeoutMs);
      if (exitCode !== 0) {
        throw new Error(
          \`subagent: agent "\${params.agent}" exited with code \${exitCode}. \${stderr.trim() || stdout.trim() || "(no output)"}\`,
        );
      }
      return {
        content: [{ type: "text", text: stdout.trim() || "(no output)" }],
        details: { agent: params.agent, exitCode, timeoutMs, timeoutSource: source },
      };
    },
  });
}
`;
