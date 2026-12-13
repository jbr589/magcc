// @jbr589/cli — project loading, emission, parity (`build`, `check`, `deps`).
// Orchestration + I/O: the core (`@jbr589/core`) stays pure, all disk reads/writes live HERE.
//
// The project directory (optional command argument, default = cwd) allows several setups in a
// single repository. Base + overlay composition and decoupled emission (IR-SPEC §11bis): if
// `<dir>/setup.toml` exists, it is read as an INPUT MANIFEST (never emitted):
//   [setup] extends = "<path>"     → BASE setup (content directory) to compose with the
//                                     overlay `<dir>/setup` via `composeSetups` (@jbr589/core)
//   [emit]  out     = "<path>"     → OUTPUT directory (relative to setup.toml, or absolute;
//                                     missing → `<dir>`)
//   [emit]  targets = [...]        → emitter ids to restrict to (missing → the 3 current targets)
//   [emit]  options = "<path>"     → emit options file (see `loadEmitOptions`)
// Without `setup.toml`: a single setup (`<dir>/setup`), output `<dir>` (invariant §11bis.6).
// `composeSetups`/`resolveSetupInheritance`/`resolveMemoryKnowledge` are PURE core functions,
// orchestrated here but not recoded.
//

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve, relative, basename, extname, isAbsolute, sep } from 'node:path';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import {
  parseAgent, parseCommand, parsePolicy, parseHook, parseMcp, parsePipeline,
  parseGuardrail, parseMemory, resolveMemoryKnowledge,
  resolveSetupInheritance, composeSetups, validatePipeline, emitPipelineDriver,
  setupFeatureDemands, supportsHookMatch, isRecognizedPipelineCondition,
  projectDependencyGraph, dependencyTargetGaps,
  orphanCandidates, gitattributesContents, GITATTRIBUTES_PATH, InvalidEntityIdError,
  guardrailSymbolCandidates, readOnlyIntentGap, parseEntryRefs, parseBaseLabel,
  type Setup, type SetupRaw, type Agent, type Command, type Hook, type HookLib, type McpServer,
  type Pipeline, type Memory, type ModelPolicy, type Emitter, type EmitterOptions, type EmittedFile,
  type DepRef, type Guardrail, type EntryRef, type Layering,
} from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';
import { piEmitter } from '@jbr589/emitter-pi';

const EMITTERS: Emitter[] = [claudeEmitter, opencodeEmitter, piEmitter];

/**
 * Checks that `id`s are unique within a collection loaded from `dir`: two files
 * declaring the SAME `id` (via the frontmatter/TOML, regardless of their file name)
 * would emit the SAME target path and silently overwrite each other on write (last one
 * wins). Fail-fast error naming the two source files involved.
 */
function assertUniqueIds(items: { id: string }[], files: string[], dir: string): void {
  const seen = new Map<string, string>(); // id → first source file seen
  items.forEach((it, i) => {
    const prevFile = seen.get(it.id);
    if (prevFile) {
      throw new Error(
        `${dir}: id "${it.id}" declared by both "${prevFile}" and "${files[i]}" ` +
        `— collision, they would emit the same file, silently overwriting each other.`,
      );
    }
    seen.set(it.id, files[i]);
  });
}

/**
 * Reads a setup SOURCE, with line endings normalised to LF at the I/O edge.
 *
 * Counterpart of the emitted `.gitattributes` (`gitattributesContents`) and an essential part
 * of the same fix — the two cover different halves of parity: the `.gitattributes` protects
 * the OUTPUTS on disk, this helper protects the INPUTS whose content is copied VERBATIM into
 * an output (`impl/*.mjs` hook body, libs, agent/command body, guardrails). Without it, a
 * Windows checkout (`core.autocrlf=true`) delivers these sources as CRLF, emission copies them
 * as is, and `check` diverges from the committed outputs — MEASURED DEFECT: a Windows clone of
 * this repository reported 16 files out of sync although all the outputs were byte-for-byte
 * identical.
 *
 * Normalising on READ rather than extending the `.gitattributes` scope to the inputs is the
 * stronger fix: it makes emission independent of how the sources were checked out, including
 * for a composed base that lives in ANOTHER repository (`[setup] extends =
 * "../other-repo/profiles/…"`), which no `.gitattributes` of this project could cover.
 *
 * Handles `\r\n` only — not the UTF-8 BOM, not observed and deserving its own diagnostic (a
 * BOM source is an anomaly to report, not to absorb silently).
 */
function readSource(path: string): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}

/**
 * Parses every `<dir>/*<ext>` source with `build(file, fallbackId)` (`fallbackId` = file name
 * without the extension). A source whose id is outside the id vocabulary AND whose file name is
 * no valid id either makes the pure parser throw `InvalidEntityIdError`: this loader catches
 * THAT error only (anything else stays fatal), warns and DROPS the entity. Nothing derived from
 * the id (an `impl/<id>.mjs` read, an emitted path) happens before the id is validated.
 */
function loadEntities<T extends { id: string }>(
  dir: string,
  ext: string,
  build: (file: string, fallbackId: string) => T,
): T[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(ext));
  const items: T[] = [];
  const kept: string[] = [];
  for (const f of files) {
    try {
      items.push(build(f, f.slice(0, -ext.length)));
      kept.push(f);
    } catch (e) {
      if (!(e instanceof InvalidEntityIdError)) throw e;
      console.warn(`WARN: ${e.message} → entity dropped (explicit loss, P2).`);
    }
  }
  assertUniqueIds(items, kept, dir);
  return items;
}

function loadAgents(dir: string): Agent[] {
  if (!existsSync(dir)) return [];
  return loadEntities(dir, '.md', (f, id) => parseAgent(readSource(join(dir, f)), id));
}

function loadCommands(dir: string): Command[] {
  if (!existsSync(dir)) return [];
  return loadEntities(dir, '.md', (f, id) => parseCommand(readSource(join(dir, f)), id));
}

/**
 * Loads the hooks: each `hooks/<id>.toml` (neutral declaration) + the sibling Node module
 * body `impl/<id>.mjs` read into `impl` (the core stays pure). A missing `.mjs` → empty
 * `impl` + explicit WARN (an empty body is a silent fail-open — a "blocking" hook emitted
 * without a body no longer blocks anything, and the opencode plugin crashes on import; we
 * report it instead of silently losing it).
 */
function loadHooks(dir: string, legacyVendor: boolean): Hook[] {
  if (!existsSync(dir)) return [];
  return loadEntities(dir, '.toml', (f, fallbackId) => {
    let source = readSource(join(dir, f));
    // The pinned base predates the closed match vocabulary. Migrate just its two adopted
    // declarations until the upstream base uses neutral selectors; keep the vendor tree intact.
    const legacy = legacyVendor ? VENDOR_HOOK_MATCH.get(f) : undefined;
    if (legacy) {
      const declaration = parseToml(source);
      if (Array.isArray(declaration.match) && declaration.match.includes(legacy[0])) {
        declaration.match = declaration.match.map((selector) => selector === legacy[0] ? legacy[1] : selector);
        console.warn(`WARN: vendored hook "${f}": legacy match "${legacy[0]}" → "${legacy[1]}".`);
        source = stringifyToml(declaration);
      }
    }
    // The parsed hook id is validated first, so it is safe to build the `impl/` path from.
    const hook = parseHook(source, fallbackId, KNOWN_EMITTER_IDS);
    const { id: hookId } = hook;
    const implPath = join(dir, 'impl', `${hookId}.mjs`);
    if (existsSync(implPath)) {
      hook.impl = readSource(implPath);
    } else {
      hook.impl = '';
      console.warn(
        `WARN: hook "${hookId}": body not found (impl/${hookId}.mjs) → hook emitted ` +
        `with an EMPTY body (no gate logic; broken import on the opencode plugin side). ` +
        `Check the impl file name.`,
      );
    }
    return hook;
  });
}

const VENDOR_HOOK_MATCH = new Map([
  ['agent-budget-guard.toml', ['Agent', 'launch-agent']],
  ['plan-skill-detect.toml', ['Skill', 'invoke-skill']],
]);

/**
 * Loads the shared Node libraries `setup/hooks/impl/lib/*.mjs` (sourced by several hooks).
 * Emitted as is under `.claude/hooks/lib/<name>`.
 */
function loadHookLibs(dir: string): HookLib[] {
  const libDir = join(dir, 'impl', 'lib');
  if (!existsSync(libDir)) return [];
  return readdirSync(libDir)
    .filter((f) => f.endsWith('.mjs'))
    .map((f) => ({ name: f, contents: readSource(join(libDir, f)) }));
}

/** Loads the MCP servers: each `mcp/<id>.toml` (neutral declaration §8.2). */
function loadMcp(dir: string): McpServer[] {
  if (!existsSync(dir)) return [];
  return loadEntities(dir, '.toml', (f, id) => parseMcp(readSource(join(dir, f)), id));
}

/** Loads the pipelines: each `pipeline/<id>.toml` (neutral source, PIPELINE-IR §8). */
function loadPipelines(dir: string): Pipeline[] {
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((f) => f.endsWith('.toml'));
  const items = files.map((f) => parsePipeline(readSource(join(dir, f)), f.replace(/\.toml$/, '')));
  assertUniqueIds(items, files, dir);
  return items;
}

/**
 * Loads the compiled tiered memory (§8.3): T1 `memory/guardrails/*.md` (one file = one
 * guardrail, via `parseGuardrail` — same style as `loadAgents`) + T4 `memory/knowledge.toml`
 * (the knowledge MCP server, via `parseMcp` — taken AS IS here; it is `resolveMemoryKnowledge`,
 * applied by `loadSetup` just before returning the `Setup`, that folds it into `Setup.mcp`).
 * Memory is OPTIONAL: `setup/memory/` missing → `undefined`, NEVER an error.
 */
function loadMemory(dir: string): Memory | undefined {
  if (!existsSync(dir)) return undefined;
  const guardrailsDir = join(dir, 'guardrails');
  const guardrails = existsSync(guardrailsDir)
    ? loadEntities(guardrailsDir, '.md', (f, id) => parseGuardrail(readSource(join(guardrailsDir, f)), id))
    : [];
  // The knowledge server's file-derived id is the constant "knowledge" (always valid): a declared
  // `id` outside the vocabulary falls back to it with a WARN, so `parseMcp` cannot throw here.
  const knowledgePath = join(dir, 'knowledge.toml');
  const knowledge = existsSync(knowledgePath)
    ? parseMcp(readSource(knowledgePath), 'knowledge')
    : undefined;
  return parseMemory(guardrails, knowledge);
}

/**
 * Loads a content setup (`<SETUP>` = a directory carrying `model-policy.toml`, `agents/`, …)
 * in its RAW form (IR-SPEC §11bis.5, step 1): `agents` still carries the UNRESOLVED
 * `extends`, `memory.knowledge` is NOT folded into `mcp`, and the `bases` collection (the
 * `extends` pool, previously discarded by `loadSetup`) is EXPOSED — it is the only level where
 * `composeSetups` (pure, core) needs it to merge two pools of bases. Each collection is sorted
 * (determinism), as the former `loadSetup` already did for everything except `bases` — now
 * sorted too (harmless: `bases` is never compared nor emitted, only indexed by `id`
 * downstream).
 *
 * `policyOptional` (§11bis.2, `policy` merge): the BASE ALWAYS provides a valid
 * `model-policy.toml` (as the former `loadSetup` already requires, unconditionally —
 * non-regression, `readFileSync` throws if missing); the OVERLAY, when composed over a base,
 * MAY do without it → an "empty" policy (`{ tiers: {} }`, without `default_provider`), which
 * `composeSetups`/`mergePolicy` absorbs verbatim from the base. `policyOptional` is true ONLY
 * for the overlay of the composed pipeline (never for the non-composed case, where that same
 * directory IS the single setup and `model-policy.toml` stays required).
 */
function loadSetupRaw(SETUP: string, opts: { policyOptional?: boolean; legacyVendor?: boolean } = {}): SetupRaw {
  const policyPath = join(SETUP, 'model-policy.toml');
  const policy: ModelPolicy = (!opts.policyOptional || existsSync(policyPath))
    ? parsePolicy(readSource(policyPath)) // missing + not optional → ENOENT (current behaviour)
    : ({ tiers: {} } as unknown as ModelPolicy); // overlay without a policy (§11bis.2): absorbed by the base
  const bases = loadAgents(join(SETUP, 'bases'))
    .sort((a, b) => a.id.localeCompare(b.id));
  const agents = loadAgents(join(SETUP, 'agents'))
    .sort((a, b) => a.id.localeCompare(b.id));
  const commands = loadCommands(join(SETUP, 'commands'))
    .sort((a, b) => a.id.localeCompare(b.id));
  const hooks = loadHooks(join(SETUP, 'hooks'), opts.legacyVendor ?? false)
    .sort((a, b) => a.id.localeCompare(b.id));
  const hookLibs = loadHookLibs(join(SETUP, 'hooks'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const mcp = loadMcp(join(SETUP, 'mcp'))
    .sort((a, b) => a.id.localeCompare(b.id));
  const pipelines = loadPipelines(join(SETUP, 'pipeline'))
    .sort((a, b) => a.id.localeCompare(b.id));
  const memory = loadMemory(join(SETUP, 'memory'));
  return { agents, bases, commands, policy, hooks, hookLibs, mcp, pipelines, memory };
}

/**
 * Resolves a `SetupRaw` (composed or not) into a FLAT `Setup`, ready for emission
 * (IR-SPEC §11bis.5, steps 3-4): resolves `extends` over the `bases` pool — MERGED if
 * composed, that of the single side otherwise — then folds `memory.knowledge` into `mcp` ONCE.
 * `resolveSetupInheritance` and `resolveMemoryKnowledge` are PURE core functions, orchestrated
 * here (never recoded). Non-composed case: it is EXACTLY the former `loadSetup` split in two —
 * same order, same data → bit-for-bit identical result.
 */
function resolveComposed(raw: SetupRaw): Setup {
  const agents = resolveSetupInheritance(raw.agents, raw.bases)
    .sort((a, b) => a.id.localeCompare(b.id));
  const { bases: _bases, ...flat } = raw;
  // Fold (§8.3): the knowledge server (T4, `memory.knowledge`) is folded into `setup.mcp`
  // HERE, BEFORE returning the `Setup` — so `warnCapabilityGaps` and the emitters only see
  // `setup.mcp` (the existing MCP emitters already re-sort `mcp` on emission, so the insertion
  // order here hardly matters).
  return resolveMemoryKnowledge({ ...flat, agents });
}

const KNOWN_EMITTER_IDS = new Set(EMITTERS.map((e) => e.id()));

/**
 * `setup.toml` manifest (IR-SPEC §11bis.4) — INPUT on the CLI side, never emitted.
 * `extends`/`out` resolved to ABSOLUTE paths (relative to `setup.toml`, or already
 * absolute — `resolve()` handles both). `emitters` = subset of `EMITTERS` designated by
 * `[emit] targets` (unknown id → WARN + dropped; resulting empty set → hard error, never a
 * build silently without output); missing → the 3 current targets (`EMITTERS`, the current
 * default).
 */
export interface SetupManifest {
  extendsDir?: string;
  /** `[emit] options`: emit options file, resolved to absolute (relative to `setup.toml`). */
  optionsPath?: string;
  out: string;
  emitters: Emitter[];
  /** `[emit] keep` (§11bis.7): paths WRITTEN BY HAND under an owned root, which orphan
   * detection must ignore — otherwise `build --prune` would silently delete them.
   * See `orphanCandidates` (@jbr589/core) for the real-world case and why it is a declaration. */
  keep: string[];
  /** `[guardrails] scan_extensions` (§8.3): EXTRA file extensions (`.ext`) scanned for the
   * symbols cited by the guardrails — ADDED to `GUARDRAIL_SEARCH_EXTENSIONS`, never replacing
   * them. Invalid entries are already dropped (WARN) here. */
  guardrailExtensions: string[];
  /** `[setup] exclude` (IR-SPEC §11bis.10): validated references to entries of the base to drop.
   * `undefined` = key absent (or unusable, already WARNed). */
  exclude?: EntryRef[];
  /** `[setup] overrides` (IR-SPEC §11bis.10): declared REPLACEs. Its PRESENCE (even `[]`) = strict mode. */
  overrides?: EntryRef[];
  /** `[setup] base_label` (IR-SPEC §11bis.11): the DECLARED LABEL of the composed base, already
   * validated by the core (`parseBaseLabel`). `undefined` = key absent, unusable (WARNed) or
   * without effect (no `extends`, WARNed). */
  baseLabel?: string;
}

/**
 * Closed vocabulary of `setup.toml` (IR-SPEC §11bis.4): a table or key outside this table is
 * WARNed and dropped, never honoured nor cast in silence.
 */
const MANIFEST_VOCABULARY: Readonly<Record<string, readonly string[]>> = {
  setup: ['extends', 'exclude', 'overrides', 'base_label'],
  emit: ['out', 'targets', 'options', 'keep'],
  guardrails: ['scan_extensions'],
};

/** Describes a TOML value for a diagnostic (`a string`, `an array`, …). */
function describeType(v: unknown): string {
  if (Array.isArray(v)) return 'an array';
  if (v === null) return 'null';
  return typeof v === 'object' ? 'a table' : `a ${typeof v}`;
}

/** Structural key: a missing value is fine, a value of the wrong type is a HARD error. */
function manifestString(table: Record<string, unknown>, tableName: string, key: string, manifestPath: string): string | undefined {
  const v = table[key];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') {
    throw new Error(`${manifestPath}: [${tableName}] ${key} must be a string (got ${describeType(v)}) — build refused.`);
  }
  return v;
}

/**
 * Keeps a table of the manifest as a plain record, after warning about every key outside the
 * closed vocabulary. A known name that is not a table → WARN + treated as empty.
 */
function manifestTable(raw: Record<string, unknown>, name: string, manifestPath: string): Record<string, unknown> {
  const v = raw[name];
  if (v === undefined) return {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    console.warn(`WARN: ${manifestPath}: [${name}] must be a table (got ${describeType(v)}) — ignored.`);
    return {};
  }
  const table = v as Record<string, unknown>;
  for (const key of Object.keys(table)) {
    if (!MANIFEST_VOCABULARY[name].includes(key)) {
      console.warn(
        `WARN: ${manifestPath}: [${name}] ${key}: unknown key — dropped. ` +
        `Valid keys: ${MANIFEST_VOCABULARY[name].join(', ')}.`,
      );
    }
  }
  return table;
}

/**
 * `[setup] exclude` / `[setup] overrides`: a non-array → WARN, key ignored (`undefined`);
 * an array → references validated by the core (`parseEntryRefs`, WARN + drop).
 */
function manifestRefs(
  table: Record<string, unknown>, key: 'exclude' | 'overrides', manifestPath: string, hasExtends: boolean,
): EntryRef[] | undefined {
  const v = table[key];
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) {
    console.warn(`WARN: ${manifestPath}: [setup] ${key} must be an array of "<kind>:<id>" strings (got ${describeType(v)}) — ignored.`);
    return undefined;
  }
  if (!hasExtends) {
    console.warn(`WARN: ${manifestPath}: [setup] ${key} has no effect without [setup] extends (nothing is composed) — ignored.`);
    return undefined;
  }
  return parseEntryRefs(v, `${manifestPath}: [setup] ${key}`);
}

/**
 * Validates `[guardrails] scan_extensions` (closed form `.ext`: a dot then 1+ of
 * `[A-Za-z0-9_+-]`, nothing else — no path, no glob, no second dot). A non-array value or an
 * invalid entry → WARN + dropped, never a silent cast.
 */
function parseGuardrailExtensions(value: unknown, manifestPath: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    console.warn(`WARN: ${manifestPath}: [guardrails] scan_extensions must be an array of ".ext" strings — ignored.`);
    return [];
  }
  const out: string[] = [];
  for (const e of value) {
    if (typeof e !== 'string' || !/^\.[A-Za-z0-9_+-]+$/.test(e)) {
      console.warn(
        `WARN: ${manifestPath}: [guardrails] scan_extensions: ${JSON.stringify(e)} is not a valid extension ` +
        `(expected the form ".ext") — dropped.`,
      );
      continue;
    }
    if (!out.includes(e)) out.push(e);
  }
  return out;
}

/**
 * Reads `<dir>/setup.toml` if it exists (IR-SPEC §11bis.4). `undefined` → NO manifest: the
 * NON-COMPOSED CASE (§11bis.6, non-regression invariant) — `resolveProjectSetup` must then
 * behave EXACTLY like the former `loadSetup(join(dir, 'setup'))`.
 */
export function loadSetupManifest(dir: string): SetupManifest | undefined {
  const manifestPath = join(dir, 'setup.toml');
  if (!existsSync(manifestPath)) return undefined;
  const raw = parseToml(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  for (const name of Object.keys(raw)) {
    if (!Object.hasOwn(MANIFEST_VOCABULARY, name)) {
      console.warn(
        `WARN: ${manifestPath}: [${name}]: unknown table — dropped. ` +
        `Valid tables: ${Object.keys(MANIFEST_VOCABULARY).map((t) => `[${t}]`).join(', ')}.`,
      );
    }
  }
  const setupTable = manifestTable(raw, 'setup', manifestPath);
  const emitTable = manifestTable(raw, 'emit', manifestPath);
  const guardrailsTable = manifestTable(raw, 'guardrails', manifestPath);

  const extendsValue = manifestString(setupTable, 'setup', 'extends', manifestPath);
  if (extendsValue === '') {
    console.warn(`WARN: ${manifestPath}: [setup] extends: empty value — ignored (nothing is composed).`);
  }
  const outValue = manifestString(emitTable, 'emit', 'out', manifestPath);
  const optionsValue = manifestString(emitTable, 'emit', 'options', manifestPath);
  const targetsValue = emitTable.targets;
  if (targetsValue !== undefined && !Array.isArray(targetsValue)) {
    throw new Error(`${manifestPath}: [emit] targets must be an array of target ids (got ${describeType(targetsValue)}) — build refused.`);
  }

  const extendsDir = extendsValue ? resolve(dir, extendsValue) : undefined;
  const out = outValue ? resolve(dir, outValue) : dir;
  const optionsPath = optionsValue ? resolve(dir, optionsValue) : undefined;
  const exclude = manifestRefs(setupTable, 'exclude', manifestPath, extendsDir !== undefined);
  const overrides = manifestRefs(setupTable, 'overrides', manifestPath, extendsDir !== undefined);
  // `base_label` (§11bis.11): NOT a structural key (never `manifestString`, no hard error) —
  // validated by the core; without `extends` there is nothing to label.
  let baseLabel: string | undefined;
  if (setupTable.base_label !== undefined) {
    if (extendsDir === undefined) {
      console.warn(`WARN: ${manifestPath}: [setup] base_label has no effect without [setup] extends (nothing is composed) — ignored.`);
    } else {
      baseLabel = parseBaseLabel(setupTable.base_label, `${manifestPath}: [setup] base_label`);
    }
  }

  // `keep`: paths RELATIVE to outBase, dropped one by one if invalid (WARN + drop, never a
  // silent cast). An absolute or upward (`..`) path is refused: `keep` declares an exception
  // INSIDE the output tree, not elsewhere. A non-array `keep` → WARN, key ignored.
  let keepValue: unknown[] = [];
  if (emitTable.keep !== undefined) {
    if (Array.isArray(emitTable.keep)) keepValue = emitTable.keep;
    else console.warn(`WARN: ${manifestPath}: [emit] keep must be an array of relative paths (got ${describeType(emitTable.keep)}) — ignored.`);
  }
  const keep = keepValue.filter((k): k is string => {
    if (typeof k !== 'string' || !k.trim()) {
      console.warn(`WARN: [emit] keep: non-string or empty entry dropped (${JSON.stringify(k)}).`);
      return false;
    }
    if (k.startsWith('/') || k.split('/').includes('..')) {
      console.warn(`WARN: [emit] keep: "${k}" absolute or upward → dropped (a path relative to the output is expected).`);
      return false;
    }
    return true;
  });

  const guardrailExtensions = parseGuardrailExtensions(guardrailsTable.scan_extensions, manifestPath);

  let emitters = EMITTERS;
  if (targetsValue) {
    const picked = (targetsValue as unknown[]).flatMap((id) => {
      if (typeof id !== 'string') {
        console.warn(`WARN: ${manifestPath}: [emit] targets: non-string entry ${JSON.stringify(id)} — dropped.`);
        return [];
      }
      const e = EMITTERS.find((em) => em.id() === id);
      if (e) return [e];
      console.warn(
        `WARN: ${manifestPath}: [emit] targets references the unknown target "${id}" — dropped. ` +
        `Valid targets: ${[...KNOWN_EMITTER_IDS].join(', ')}.`,
      );
      return [];
    });
    if (picked.length === 0) {
      throw new Error(
        `${manifestPath}: [emit] targets (${(targetsValue as unknown[]).join(', ')}) designates NO ` +
        `valid target — build refused (never a silently empty output).`,
      );
    }
    emitters = picked;
  }
  return { extendsDir, optionsPath, out, emitters, keep, guardrailExtensions, exclude, overrides, baseLabel };
}

/**
 * Emit options of the `dir` project: `[<emitter id>]` sections of an `emit-options.toml` file
 * (INPUT manifest, never emitted, outside the IR). First file found, no merging:
 *   1. `[emit] options = "<path>"` of `setup.toml` — missing file: hard error;
 *   2. otherwise `<dir>/emit-options.toml`;
 *   3. otherwise `<extendsDir>/emit-options.toml` if the project composes a base;
 *   4. otherwise no options.
 * Section of an unknown emitter id: WARN + dropped. Key an emitter does not declare
 * (`option:<key>` missing from `capabilities()`): WARN + dropped. The sections of targets
 * missing from `[emit] targets` are ignored later (`resolveProjectSetup`), without a WARN.
 */
export function loadEmitOptions(dir: string, extendsDir?: string): ReadonlyMap<string, EmitterOptions> {
  return loadEmitOptionsFrom(loadSetupManifest(dir), dir, extendsDir);
}

/**
 * Body of `loadEmitOptions` on an ALREADY loaded manifest: `resolveProjectSetup` has already
 * read `setup.toml` (and emitted its `[emit] targets` / `[emit] keep` WARNs) — re-reading it
 * through `loadEmitOptions` would print them twice.
 */
function loadEmitOptionsFrom(
  manifest: SetupManifest | undefined,
  dir: string,
  extendsDir?: string,
): ReadonlyMap<string, EmitterOptions> {
  let file: string | undefined;
  if (manifest?.optionsPath) {
    if (!existsSync(manifest.optionsPath)) {
      throw new Error(`${join(dir, 'setup.toml')}: [emit] options points to "${manifest.optionsPath}", file missing.`);
    }
    file = manifest.optionsPath;
  } else if (existsSync(join(dir, 'emit-options.toml'))) {
    file = join(dir, 'emit-options.toml');
  } else if (extendsDir && existsSync(join(extendsDir, 'emit-options.toml'))) {
    file = join(extendsDir, 'emit-options.toml');
  }
  const out = new Map<string, EmitterOptions>();
  if (!file) return out;
  const raw = parseToml(readFileSync(file, 'utf8')) as Record<string, unknown>;
  for (const [id, section] of Object.entries(raw)) {
    const emitter = EMITTERS.find((e) => e.id() === id);
    if (!emitter) {
      console.warn(
        `WARN: ${file}: emit options section [${id}]: unknown target — dropped. ` +
        `Valid targets: ${[...KNOWN_EMITTER_IDS].join(', ')}.`,
      );
      continue;
    }
    if (typeof section !== 'object' || section === null || Array.isArray(section)) {
      console.warn(`WARN: ${file}: [${id}] is not an options table — dropped.`);
      continue;
    }
    const declared = emitter.capabilities();
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(section)) {
      if (declared.has(`option:${key}`)) kept[key] = value;
      else {
        console.warn(
          `WARN: target "${id}": option "${key}" requested (${file}) but not rendered ` +
          `(token option:${key} missing from capabilities()) — key dropped.`,
        );
      }
    }
    out.set(id, kept);
  }
  return out;
}

/**
 * Single `build`/`check` entry point (IR-SPEC §11bis.5, full canonical pipeline): reads the
 * optional manifest, loads BASE ‖ OVERLAY raw, composes (if `extends`) — PURE,
 * `@jbr589/core` — then resolves on the composed result. Non-composed case (no `setup.toml`,
 * or `extends` missing): NO composition step, `outBase = dir` — non-regression invariant
 * §11bis.6.
 *
 * `ownGuardrails`: the guardrails OWN to THIS project — never those inherited from a base
 * through `extends` (they speak of another repository, see `warnGuardrailSymbolGaps`).
 * Captured BEFORE `composeSetups` (which merges memory without keeping provenance):
 * `rawOverlay.memory?.guardrails` on the composed side, `raw.memory?.guardrails` on the
 * non-composed side (`raw` IS then the overlay).
 */
export function resolveProjectSetup(dir: string): {
  setup: Setup;
  outBase: string;
  emitters: Emitter[];
  keep: string[];
  ownGuardrails: Guardrail[];
  /** Extra extensions of the symbol scan (`[guardrails] scan_extensions`), already validated. */
  guardrailExtensions: string[];
  emitOptions: ReadonlyMap<string, EmitterOptions>;
  extendsDir?: string;
} {
  const manifest = loadSetupManifest(dir);
  const overlayDir = join(dir, 'setup');
  let raw: SetupRaw;
  let ownGuardrails: Guardrail[];
  if (manifest?.extendsDir) {
    const rawBase = loadSetupRaw(manifest.extendsDir, {
      legacyVendor: manifest.extendsDir === resolve(dir, 'vendor/jbr-orchestrator/setup'),
    });
    const rawOverlay = loadSetupRaw(overlayDir, { policyOptional: true });
    ownGuardrails = rawOverlay.memory?.guardrails ?? [];
    // Layering mode (IR-SPEC §11bis.10): only when `[setup] exclude` or `overrides` is present AND valid.
    // Without either, the call is the historical one (no widened pool, no new check).
    const layering: Layering | undefined = manifest.exclude || manifest.overrides
      ? { exclude: manifest.exclude ?? [], ...(manifest.overrides ? { overrides: manifest.overrides } : {}) }
      : undefined;
    raw = composeSetups(rawBase, rawOverlay, layering, manifest.baseLabel);
    console.log(`composition: base "${manifest.extendsDir}" ⊕ overlay "${overlayDir}".`);
  } else {
    raw = loadSetupRaw(overlayDir);
    ownGuardrails = raw.memory?.guardrails ?? [];
  }
  const setup = resolveComposed(raw);
  const outBase = manifest?.out ?? dir;
  const emitters = manifest?.emitters ?? EMITTERS;
  if (outBase !== dir) console.log(`output: "${outBase}" (decoupled from "${dir}").`);
  // Emit options: only the targets actually emitted count (the others are ignored).
  const emitted = new Set(emitters.map((e) => e.id()));
  const emitOptions = new Map(
    [...loadEmitOptionsFrom(manifest, dir, manifest?.extendsDir)].filter(([id]) => emitted.has(id)),
  );
  return { setup, outBase, emitters, keep: manifest?.keep ?? [], ownGuardrails,
    guardrailExtensions: manifest?.guardrailExtensions ?? [], emitOptions, extendsDir: manifest?.extendsDir };
}

/**
 * "Explicit lossy" diff (BACKEND-CONTRACT R3): for each target, compares the features
 * REQUESTED by the IR (`setupFeatureDemands`) with the set declared by
 * `emitter.capabilities()` — the SINGLE source — and emits one WARN per feature that cannot be
 * expressed. The only real consumer of `capabilities()`. The core computes the demand (pure);
 * the CLI prints on stderr (I/O). Covers an agent's MCP binding, the opencode `event:stop`
 * event, the opencode capability allowlist. Targeted hooks count only for their `targets`.
 * `emitters` = the effective list (restricted by `setup.toml [emit] targets`, default
 * `EMITTERS`).
 */
function warnCapabilityGaps(setup: Setup, emitters: Emitter[]): void {
  const demands = setupFeatureDemands(setup);
  for (const e of emitters) {
    const id = e.id();
    const caps = e.capabilities();
    for (const d of demands) {
      if (d.targets && !d.targets.includes(id)) continue;
      if (caps.has(d.feature)) continue;
      console.warn(
        `WARN: target "${id}" cannot express "${d.feature}" — ${d.source}` +
        `${d.detail ? ` (${d.detail})` : ''} → explicit loss (BACKEND-CONTRACT R3).`,
      );
    }
  }
}

/**
 * WARN on coverage of the effort table (§5.1): the Claude Code emitter resolves the MODEL via
 * `alias(tier)` (independent of the policy) but the EFFORT via
 * `resolveEffort(policy, policy.default_provider, …)` (see `packages/emitter-claude-
 * code/src/index.ts`) — and `setupFeatureDemands` keys on that SAME `default_provider` to
 * project the `effort` demand. If `default_provider` designates a provider ABSENT from
 * `[efforts.*]`, `resolveEffort` returns `undefined` for EVERY entity, so
 * `setupFeatureDemands` projects NO `effort` demand — `warnCapabilityGaps` above then sees
 * NOTHING to report: the loss would be completely silent without this dedicated guardrail
 * (contrary to the "explicit lossy" doctrine).
 *
 * Condition: `policy.efforts` is DECLARED and NON-EMPTY (at least one provider whose tier
 * table is not itself empty) AND that provider does NOT include `policy.default_provider`.
 * No `efforts` table at all (no `[efforts.*]` section declared anywhere) → silence: a policy
 * that defines NO effort has nothing suspicious (see `resolveEffort`, §5.1). A SINGLE WARN
 * per build (the cause is the policy, not each agent/command one by one).
 */
function warnEffortPolicyCoverage(setup: Setup): void {
  const efforts = setup.policy.efforts;
  if (!efforts) return;
  const coveredProviders = Object.keys(efforts).filter((p) => Object.keys(efforts[p] ?? {}).length > 0);
  if (coveredProviders.length === 0) return; // table declared but no provider actually covered
  const provider = setup.policy.default_provider;
  if (coveredProviders.includes(provider)) return;
  console.warn(
    `WARN: policy: default_provider "${provider}" missing from [efforts.*] ` +
    `(covered providers: ${coveredProviders.join(', ')}) → no effort will be emitted for this setup.`,
  );
}

/**
 * Read-only intent lint (IR-SPEC §6.2): an agent (RESOLVED — after `extends`/composition) that
 * declares `access`, grants no write/edit right, but leaves `write` and/or `edit` undeclared reads
 * like a read-only agent yet is NOT one (`isReadOnly` needs BOTH lists empty). Separate from
 * `capabilities()` (no new token): a lint on the setup, like `warnEffortPolicyCoverage`. Advisory
 * only — output and exit code unchanged.
 */
function warnReadOnlyIntent(setup: Setup): void {
  for (const a of setup.agents) {
    const gap = readOnlyIntentGap(a);
    if (gap.length === 0) continue;
    console.warn(
      `WARN: agent "${a.id}": access grants no write/edit but leaves ${gap.join(' and ')} undeclared ` +
      `→ NOT read-only (writes allowed on every target); declare write: [] and edit: [] for read-only, ` +
      `or write: ["**"] and edit: ["**"] for full access.`,
    );
  }
}

// ─── Stale-guardrail WARN gate ────────────────────────────────────────────────
// DEFAULT file extensions scanned when looking for a symbol cited by a guardrail — same spirit as
// the `applies_to` list of §8.3 (code + config, never binaries). A project EXTENDS this list
// (never replaces it) through `[guardrails] scan_extensions` of its `setup.toml`.
const GUARDRAIL_SEARCH_EXTENSIONS = new Set([
  '.py', '.ts', '.js', '.mjs', '.cjs',
  '.toml', '.json', '.sh', '.yml', '.yaml',
]);
// Directories excluded from the scan, at ANY depth: repositories (`.git`, `node_modules`),
// magcc sources (`setup/`, `docs/`) AND EMITTED outputs (`.claude/`, `.opencode/`,
// `.pi/`, any `out/`) — otherwise a guardrail would end up citing itself.
const GUARDRAIL_EXCLUDED_DIRS = new Set([
  '.git', 'node_modules', 'setup', 'docs', 'out', '.claude', '.opencode', '.pi',
]);
// EMITTED files excluded individually (repository root, not directories) — same reason.
const GUARDRAIL_EXCLUDED_FILES = new Set(['CLAUDE.md', 'AGENTS.md']);
const GUARDRAIL_MAX_FILE_BYTES = 2 * 1024 * 1024;

/** Escapes a string for literal use in a `RegExp`. */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Builds the "whole word" search pattern of a symbol — function (`foo()`) or bare name. */
function guardrailSymbolPattern(token: string): RegExp {
  if (token.endsWith('()')) {
    const name = token.slice(0, -2);
    return new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`);
  }
  return new RegExp(`\\b${escapeRegExp(token)}\\b`);
}

/**
 * Scans `dir` (recursively) and returns the content of each retained code/config file —
 * excluding the excluded directories/files (see above) and files > 2 MB. Pure in the sense of
 * "no writes", but stays on the CLI side: it is disk I/O, never the core.
 */
function collectGuardrailSearchContents(dir: string, extraExtensions: readonly string[] = []): string[] {
  const extensions = new Set([...GUARDRAIL_SEARCH_EXTENSIONS, ...extraExtensions]);
  const out: string[] = [];
  const walk = (current: string): void => {
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (GUARDRAIL_EXCLUDED_DIRS.has(entry.name)) continue;
        walk(join(current, entry.name));
        continue;
      }
      if (GUARDRAIL_EXCLUDED_FILES.has(entry.name)) continue;
      if (!extensions.has(extname(entry.name))) continue;
      const abs = join(current, entry.name);
      try {
        if (statSync(abs).size > GUARDRAIL_MAX_FILE_BYTES) continue;
        out.push(readFileSync(abs, 'utf8'));
      } catch {
        // unreadable file (broken symlink, permissions…): ignored, not fatal.
      }
    }
  };
  walk(dir);
  return out;
}

/**
 * WARN gate "a guardrail cites a symbol not found in the target repository": a T1 guardrail
 * written during a workstream sometimes ends up citing a name (`AppConfig`,
 * `load_config()`, `src/foo.py`…) that has since vanished in a refactor — the rule becomes
 * STALE with nothing to signal it. This guardrail WARNs (never an error: `build`/`check` stay
 * exit 0) by comparing the candidates extracted by the PURE core (`guardrailSymbolCandidates`,
 * §8.3) with actual existence in `projectDir`:
 *   - a `path` is checked by file/directory existence relative to `projectDir`;
 *   - a `symbol` is searched in pure TS (whole word, no `grep` binary — Windows parity)
 *     in the code/config files of `projectDir` (extensions above).
 * Only the project's OWN guardrails (`ownGuardrails`, never those inherited through `extends`)
 * are checked — an inherited guardrail speaks of the BASE's repository, not this one. Nothing
 * is dropped from emission: this gate REPORTS, it never rewrites memory.
 */
function warnGuardrailSymbolGaps(
  projectDir: string,
  ownGuardrails: Guardrail[],
  extraExtensions: readonly string[] = [],
): void {
  if (ownGuardrails.length === 0) return;
  const candidates = ownGuardrails.flatMap((g) => guardrailSymbolCandidates(g));
  if (candidates.length === 0) return;

  const missing: { guardrailId: string; token: string }[] = [];
  for (const c of candidates) {
    if (c.kind === 'path') {
      if (!existsSync(join(projectDir, c.token))) missing.push({ guardrailId: c.guardrailId, token: c.token });
    }
  }

  const symbolCandidates = candidates.filter((c) => c.kind === 'symbol');
  if (symbolCandidates.length > 0) {
    const contents = collectGuardrailSearchContents(projectDir, extraExtensions);
    for (const c of symbolCandidates) {
      const pattern = guardrailSymbolPattern(c.token);
      const found = contents.some((text) => pattern.test(text));
      if (!found) missing.push({ guardrailId: c.guardrailId, token: c.token });
    }
  }
  if (missing.length === 0) return;

  const seen = new Set<string>();
  const affectedGuardrails = new Set<string>();
  const sorted = [...missing].sort((a, b) =>
    a.guardrailId === b.guardrailId ? a.token.localeCompare(b.token) : a.guardrailId.localeCompare(b.guardrailId));
  for (const m of sorted) {
    const key = `${m.guardrailId} ${m.token}`;
    if (seen.has(key)) continue;
    seen.add(key);
    affectedGuardrails.add(m.guardrailId);
    console.warn(
      `WARN: guardrail "${m.guardrailId}": symbol \`${m.token}\` not found in ${projectDir} — stale rule?`,
    );
  }
  console.warn(`WARN: ${seen.size} symbol(s) not found in ${affectedGuardrails.size} guardrail(s).`);
}

/**
 * WARN on `targets` consistency between entities linked by a dependency: SAME channel/format
 * as `warnCapabilityGaps` above (stderr, advisory — **emits + WARN**, never a drop of the
 * orphan entity: this helper has NO effect on `emitAll`/the files written, same zero-drift
 * guarantees). Two sources, both computed by the PURE core (`./deps`), printed here:
 * - `graph.warnings`: a `Hook.requires` whose referent is unknown to the setup — edge already
 *   dropped by `projectDependencyGraph`, this WARN merely makes it visible at build time.
 * - `dependencyTargetGaps`: an `entity → requires` edge where `entity` is emitted for a target
 *   that `requires` does not reach — an inconsistent guardrail (e.g. a guard hook emitted
 *   without its detectors).
 * `emitters` = the effective list (like `warnCapabilityGaps`): its ids are the `targetIds`
 * passed to `dependencyTargetGaps`.
 */
function warnDependencyTargetGaps(setup: Setup, emitters: Emitter[]): void {
  const graph = projectDependencyGraph(setup);
  for (const w of graph.warnings) console.warn(`WARN: ${w}`);

  const gaps = dependencyTargetGaps(setup, emitters.map((e) => e.id()));
  for (const g of gaps) {
    console.warn(
      `WARN: target "${g.target}" emits "${g.entity.kind}:${g.entity.id}" but not its required dependency ` +
      `"${g.requires.kind}:${g.requires.id}" → inconsistent guardrail (IR dependencies).`,
    );
  }
}

/**
 * Emits the pipeline drivers (§8): validates each pipeline (hard error = throw), REPORTS
 * unrecognised edge conditions (they compile to `false`/dead edge — WARN instead of a silent
 * loss; the shell generation stays unchanged), then compiles to `pipelines/<id>.{sh,json}`.
 * Target-agnostic: the pipeline stays neutral.
 */
function emitPipelines(setup: Setup): EmittedFile[] {
  return (setup.pipelines ?? []).flatMap((pipeline) => {
    const problems = validatePipeline(pipeline, setup);
    if (problems.length)
      throw new Error(`pipeline "${pipeline.id}" invalid:\n  · ${problems.join('\n  · ')}`);
    for (const edge of pipeline.edges) {
      if (edge.condition && !isRecognizedPipelineCondition(edge.condition))
        console.warn(
          `WARN: pipeline "${pipeline.id}": unrecognised condition "${edge.condition}" ` +
          `(edge ${edge.from} → ${edge.to}) → compiled to \`false\` (dead edge). ` +
          `Grammar §4: var | var=='val' | var!='val'.`,
        );
    }
    return emitPipelineDriver(pipeline, setup.provenance);
  });
}

/**
 * Detects, over the set of assembled `EmittedFile`s, two entries mapped to the SAME target
 * path: the write loop (`writeFileSync`) would silently overwrite one with the other — last
 * one wins, silent loss. Fail-fast error naming the path involved. `id` collisions within a
 * single collection (agents/commands/hooks/mcp/pipelines) are already dropped at load time by
 * `assertUniqueIds`; this guard covers the residual collisions (cross-kind, emitter bug)
 * right before write/diff.
 */
export function assertNoPathCollisions(files: EmittedFile[]): void {
  const seen = new Map<string, string>(); // path → content already seen
  for (const f of files) {
    const prev = seen.get(f.path);
    if (prev !== undefined) {
      throw new Error(
        `emitted path collision: "${f.path}" is produced by (at least) two sources ` +
        `${prev === f.contents ? '(identical contents by coincidence)' : 'with different contents'} ` +
        `— the second would silently overwrite the first on write.`,
      );
    }
    seen.set(f.path, f.contents);
  }
}

/**
 * Assembles the `EmittedFile`s of ALL the targets, then adds the parity `.gitattributes`
 * (`gitattributesContents`, pure core) — DERIVED from the set already assembled, hence always
 * consistent with what this build actually owns.
 *
 * Emitted HERE and not in an emitter, for two reasons: (1) its scope covers ALL the targets at
 * once — an emitter only knows its own, and two emitters claiming `.gitattributes` would
 * trigger `assertNoPathCollisions`; (2) it is a parity file, not a projection of the IR — no
 * target capability backs it, so there is nothing to declare in `capabilities()`.
 *
 * Added AFTER `assertNoPathCollisions` on the target files (it cannot collide: no emitter
 * emits that path) but its content is computed on `files`, not on itself — the file therefore
 * does not cover itself (it sits at the root, without `/`, it introduces no owned root: see
 * `ownedOutputRoots`, the guarantee that stops `build --prune` from treating every root file
 * of the repository as an orphan).
 */
function emitAll(
  setup: Setup,
  emitters: Emitter[],
  options: ReadonlyMap<string, EmitterOptions> = new Map(),
): EmittedFile[] {
  const files = emitters.flatMap((emitter) => {
    const capabilities = emitter.capabilities();
    const hooks = setup.hooks?.filter((hook) => supportsHookMatch(hook, capabilities));
    return emitter.emit({ ...setup, hooks }, options.get(emitter.id()));
  });
  files.push(...emitPipelines(setup));
  assertNoPathCollisions(files);
  const attrs = gitattributesContents(files.map((f) => f.path));
  if (attrs) files.push({ path: GITATTRIBUTES_PATH, contents: attrs });
  return files;
}

/** Result of `runBuild`. */
export interface BuildResult {
  /** Resolved output root (the only place `runBuild` writes to). */
  outBase: string;
  /** Emitted files. */
  files: EmittedFile[];
  /** Composed base (`[setup] extends`), if the project composes one. */
  extendsDir?: string;
}

/**
 * Output-path guard (defence in depth behind the id validation at parse time): resolves
 * `relPath` against `outBase` and throws if the result lies outside `outBase` (an absolute
 * `relPath`, or a first segment `..` once resolved). Used for every disk access derived from an
 * emitted path: the write of `build`, the read of `check`, the `rm` of `--prune`. On `--prune`
 * the guard is unreachable in practice (`git ls-files` run from `outBase` never returns a `..`
 * path); it stays as a last barrier. Symbolic links are deliberately not followed (a `.claude/`
 * linked elsewhere is a legitimate user layout).
 */
export function resolveOutputPath(outBase: string, relPath: string): string {
  const base = resolve(outBase);
  const abs = resolve(base, relPath);
  const rel = relative(base, abs);
  if (isAbsolute(relPath) || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) {
    throw new Error(`output path "${relPath}" resolves outside the output folder "${outBase}" — refusing to access it.`);
  }
  return abs;
}

/** `build` options: `prune` and `dryRun`, both `false` by default (bit-for-bit identical
 * behaviour to a build without flags, §11bis.6 preserved). */
export interface BuildOptions {
  prune?: boolean;
  dryRun?: boolean;
}

/**
 * `build [--prune [--dry-run]] [dir]`: source = `<dir>/setup` (± composed base via
 * `<dir>/setup.toml`, §11bis); destination = `outBase` — `<dir>` by default, or `[emit] out` of
 * the manifest (DECOUPLED directory, including outside the repository). Without `setup.toml`,
 * `outBase === dir`: bit-for-bit identical behaviour to before (§11bis.6).
 *
 * `--prune`: AFTER the normal emission, detects orphan outputs (`findOrphanOutputs`, the same
 * function as `check`) and DELETES them with `rm` (never `git rm` — the content stays
 * recoverable through git as long as it was tracked). Without `--prune`, NO deletion ever
 * happens (historical, purely additive behaviour). `--dry-run` (only with `--prune`): lists
 * the candidates without deleting anything.
 */
export function runBuild(dir: string, opts: BuildOptions = {}): BuildResult {
  const { setup, outBase, emitters, keep, ownGuardrails, guardrailExtensions, emitOptions, extendsDir } = resolveProjectSetup(dir);
  warnCapabilityGaps(setup, emitters);
  warnEffortPolicyCoverage(setup);
  warnReadOnlyIntent(setup);
  warnDependencyTargetGaps(setup, emitters);
  warnGuardrailSymbolGaps(dir, ownGuardrails, guardrailExtensions);
  const files = emitAll(setup, emitters, emitOptions);
  for (const f of files) {
    const abs = resolveOutputPath(outBase, f.path);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, f.contents);
  }
  const targets = [...emitters.map((e) => e.id()), 'pipeline-driver'].join(', ');
  console.log(`build: ${files.length} files emitted (${targets}).`);
  if (opts.prune) {
    const { orphans, reason } = findOrphanOutputs(outBase, files.map((f) => f.path), keep);
    if (reason) console.warn(`WARN: ${reason}`);
    if (orphans.length === 0) {
      console.log('build --prune: 0 orphan outputs.');
    } else if (opts.dryRun) {
      console.log(`build --prune --dry-run: ${orphans.length} orphan output(s) (nothing removed):`);
      for (const p of orphans) console.log(`  · ${p}`);
    } else {
      for (const p of orphans) rmSync(resolveOutputPath(outBase, p), { force: true });
      console.log(`build --prune: ${orphans.length} orphan output(s) removed:`);
      for (const p of orphans) console.log(`  · ${p}`);
    }
  }
  return { outBase, files, extendsDir };
}

/**
 * Return of `checkProjectDrift`: `setup`/`emitters` are included so that the caller (`check`
 * below, or a tool aggregating several projects) NEVER has to call `resolveProjectSetup`
 * again — a second call would re-emit its composition/output `console.log` lines, an
 * observable divergent behaviour (duplication) that a simple `toContain` would not detect.
 */
export interface ProjectDriftResult {
  setup: Setup;
  emitters: Emitter[];
  outBase: string;
  files: EmittedFile[];
  drift: string[];
  /** `[emit] keep` of the manifest — hand-authored paths under an owned root (see `orphanCandidates`). */
  keep: string[];
  /** Guardrails OWN to this project (never inherited through `extends`) — see `resolveProjectSetup`. */
  ownGuardrails: Guardrail[];
  /** `[guardrails] scan_extensions` of the manifest (extra extensions of the symbol scan). */
  guardrailExtensions: string[];
}

/**
 * Pure PARITY gate, extracted from `check`: resolves the PROJECT setup — A SINGLE call to
 * `resolveProjectSetup` — emits (`emitAll`), then diffs each emitted file against the disk
 * under `outBase`. `drift` lists the diverging paths (different content OR missing file).
 * Does NEITHER `console.error` NOR `process.exit`: the caller decides on presentation and exit
 * code (`check`, or a tool aggregating the drift of several projects). `warnCapabilityGaps`
 * deliberately stays OUTSIDE this function — those are lossy diagnostics, not file drift; an
 * aggregator can gather `drift` over N projects without polluting stderr with each one's lossy
 * WARNs. Exported to be reused as is (never duplicated).
 */
export function checkProjectDrift(dir: string): ProjectDriftResult {
  const { setup, outBase, emitters, keep, ownGuardrails, guardrailExtensions, emitOptions } = resolveProjectSetup(dir);
  const files = emitAll(setup, emitters, emitOptions);
  const drift: string[] = [];
  for (const f of files) {
    const abs = resolveOutputPath(outBase, f.path);
    const cur = existsSync(abs) ? readFileSync(abs, 'utf8') : null;
    if (cur !== f.contents) drift.push(f.path);
  }
  return { setup, emitters, outBase, files, drift, keep, ownGuardrails, guardrailExtensions };
}

/**
 * Git neutralisation for the orphan detection below: the output folder may come from someone
 * else, and its repository configuration must not run code, nor the caller's `GIT_*` environment
 * redirect the listing to another repository.
 *  - `-c core.fsmonitor=false` (see `ORPHAN_GIT_ARGS`): a `core.fsmonitor` program set in the
 *    target repository is executed by `git ls-files`; a `-c` option outranks every config file.
 *  - the environment is that of the process WITHOUT any `GIT_*` variable (an inherited `GIT_DIR`
 *    would make `ls-files` list another repository's index, and `--prune` would then delete
 *    paths under `outBase` that belong to it), plus `GIT_CONFIG_NOSYSTEM=1` (no system config).
 * The other config keys that can run a program are not reached by these two commands (checked
 * against the git documentation): `core.hooksPath` only locates hooks of commands that run them
 * (`commit`, `push`, …; neither `rev-parse` nor `ls-files` does); `core.sshCommand` only applies
 * to network transports; `core.pager` only applies to paginated output, and stdout is a pipe
 * here, never a terminal.
 */
const ORPHAN_GIT_ARGS = ['-c', 'core.fsmonitor=false'] as const;

/** Common `execFileSync` options for the git calls of the orphan detection below — same
 * pattern as `gitOpts` in `./build-stamp.ts` (not exported from there, redefined locally rather
 * than coupled to a module whose boundary is "provenance stamp", not "generic git"). */
function orphanGitOpts(cwd: string) {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  env.GIT_CONFIG_NOSYSTEM = '1';
  return {
    encoding: 'utf8' as const,
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'ignore'] as ['ignore', 'pipe', 'ignore'],
  };
}

/** Result of `findOrphanOutputs`: `orphans` = paths (relative to `outBase`) that are candidates
 * for deletion. `reason`, when set, means "detection UNAVAILABLE" (never "0 orphans found") —
 * `orphans` is then always `[]`, never to be read as a verdict. */
export interface OrphanOutputsResult {
  orphans: string[];
  reason?: string;
}

/**
 * Orphan detection (outputs once emitted): among the files TRACKED BY GIT under `outBase`,
 * which fall under an output root owned by THIS build (`ownedOutputRoots`, derived from
 * `emittedPaths` by the PURE core `orphanCandidates`) without being part of `emittedPaths` — a
 * path once emitted, which no longer is. All the I/O (git) lives HERE; `orphanCandidates`
 * (@jbr589/core) stays a pure strings→strings computation.
 *
 * `outBase` outside a git repository (not found, or not in a working tree) → detection
 * UNAVAILABLE: `reason` carries the message to print, `orphans` stays `[]`, NEVER a fallback to
 * a raw filesystem walk (which would let `node_modules`/`.git` themselves in as candidates).
 * An `outBase` in a git repository but with nothing committed gives `orphans: []` by
 * construction (nothing tracked ⇒ no candidate) — not a case of unavailability.
 *
 * Reused as is by `check` (detection only, never deletion) and `build --prune`/`--dry-run`
 * (detection + conditional deletion) — A SINGLE function, no logic duplicated between the two
 * commands.
 */
export function findOrphanOutputs(
  outBase: string,
  emittedPaths: readonly string[],
  kept: readonly string[] = [],
): OrphanOutputsResult {
  const reason = `output "${outBase}" outside a git repository — orphan output detection unavailable`;
  if (!existsSync(outBase)) return { orphans: [], reason };
  try {
    execFileSync('git', [...ORPHAN_GIT_ARGS, 'rev-parse', '--is-inside-work-tree'], orphanGitOpts(outBase));
  } catch {
    return { orphans: [], reason };
  }
  let raw: string;
  try {
    raw = execFileSync('git', [...ORPHAN_GIT_ARGS, 'ls-files'], orphanGitOpts(outBase));
  } catch {
    return { orphans: [], reason };
  }
  const tracked = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  return { orphans: orphanCandidates(emittedPaths, tracked, kept) };
}

/**
 * `check [dir]`: roundtrip idempotence — regenerates in memory and diffs against the content
 * of `outBase` (same source/output resolution as `build`, §11bis.5 point 4: for an external
 * target, `check` verifies that `out` is up to date). Delegates the drift computation to
 * `checkProjectDrift` (A SINGLE call — never a second `resolveProjectSetup`);
 * `warnCapabilityGaps`/`warnEffortPolicyCoverage`/`warnDependencyTargetGaps` stay separate
 * calls (lossy/dependency diagnostics, not drift).
 *
 * ALSO detects orphan outputs (`findOrphanOutputs`) — a verdict NAMED SEPARATELY from parity
 * (the "0 drift" definition does not change): an unchanged parity-OK line, plus an
 * orphan-count line as soon as there are any. `check` NEVER DELETES anything — only
 * `build --prune` deletes. The exit code is the OR of the two verdicts (drift, orphans): an
 * orphan makes `check` exit with a failure even at 0 drift.
 */
export function runCheck(dir: string): number {
  const { setup, emitters, outBase, files, drift, keep, ownGuardrails, guardrailExtensions } = checkProjectDrift(dir);
  warnCapabilityGaps(setup, emitters);
  warnEffortPolicyCoverage(setup);
  warnReadOnlyIntent(setup);
  warnDependencyTargetGaps(setup, emitters);
  warnGuardrailSymbolGaps(dir, ownGuardrails, guardrailExtensions);
  if (drift.length) {
    console.error(`check: ${drift.length} file(s) out of sync — rerun "magcc build":`);
    for (const p of drift) console.error(`  · ${p}`);
  }
  const { orphans, reason } = findOrphanOutputs(outBase, files.map((f) => f.path), keep);
  if (reason) console.warn(`WARN: ${reason}`);
  if (orphans.length) {
    console.error(`check: ${orphans.length} orphan output(s) — "magcc build --prune" to clean up:`);
    for (const p of orphans) console.error(`  · ${p}`);
  }
  if (drift.length || orphans.length) return 1;
  console.log(`check: parity OK (${files.length} files).`);
  return 0;
}

/**
 * `deps [--json] [dir]`: projects then prints the dependency graph of the PROJECT setup
 * resolved like `build`/`check` (`resolveProjectSetup`, optional arg = project directory,
 * default = cwd). **Read-only**: writes NO file — no committed manifest, so `bun run check`
 * stays at 0 drift with nothing to do here.
 *
 * `--json`: dump of the serialised `DepGraph` (PURE core, `projectDependencyGraph`) on stdout
 * — the manifest format for a future consumer (a viewer) (consumption is OUT of scope in v1,
 * only the shape is fixed) — and exit 0 (data query, same convention as `deps --json`). The
 * computation is silenced (`withSilencedLog`) for the duration of `resolveProjectSetup`: its
 * composition/output `console.log` lines would break the "stdout = a single JSON object"
 * contract.
 *
 * Without `--json`: a readable report (nodes, edges by origin, cycles, warnings) **and** the
 * `targets` consistency gaps (`dependencyTargetGaps`) — read-only, this command ONLY reports:
 * the gate-affecting WARN (stderr) stays that of `warnDependencyTargetGaps` in
 * `build`/`check`. Never affects the exit code (always exit 0 — a report, not a gate).
 */
export function runDeps(dir: string, json: boolean): void {
  if (json) {
    const { setup } = withSilencedLog(() => resolveProjectSetup(dir));
    console.log(JSON.stringify(projectDependencyGraph(setup)));
    return;
  }

  const { setup, emitters } = resolveProjectSetup(dir);
  const graph = projectDependencyGraph(setup);
  const fmt = (r: DepRef): string => `${r.kind}:${r.id}`;

  console.log(`deps: ${graph.nodes.length} node(s), ${graph.edges.length} edge(s)`);
  console.log('');
  console.log('Nodes:');
  for (const n of graph.nodes) console.log(`  · ${fmt(n)}`);
  console.log('');

  for (const origin of ['structural', 'declared'] as const) {
    const edges = graph.edges.filter((e) => e.origin === origin);
    console.log(`${origin === 'structural' ? 'Structural edges:' : 'Declared edges (requires):'}`);
    if (!edges.length) console.log('  (none)');
    for (const { from, to, via } of edges) console.log(`  · ${fmt(from)} → ${fmt(to)}${via ? ` (via ${via})` : ''}`);
    console.log('');
  }

  console.log('Cycles:');
  if (!graph.cycles.length) console.log('  (none)');
  for (const c of graph.cycles) console.log(`  · ${c.map(fmt).join(' → ')} → …`);
  console.log('');

  if (graph.warnings.length) {
    console.log('Warnings (declared referents unknown to the setup):');
    for (const w of graph.warnings) console.log(`  · ${w}`);
    console.log('');
  }

  const gaps = dependencyTargetGaps(setup, emitters.map((e) => e.id()));
  console.log(
    gaps.length
      ? `Target consistency gaps (${gaps.length}):`
      : 'Target consistency gaps: none.',
  );
  for (const g of gaps) {
    console.log(`  · target "${g.target}": ${fmt(g.entity)} emitted without its required dependency ${fmt(g.requires)}.`);
  }
}

/**
 * Silences `console.log` for the duration of the `fn` call (restoration ALWAYS in `finally`).
 * Used by the `--json` modes (`deps --json`): `resolveProjectSetup` prints composition/output
 * lines that are useful in human mode, but pollute stdout whereas the `--json` contract is
 * "stdout = a single JSON object".
 */
export function withSilencedLog<T>(fn: () => T): T {
  const orig = console.log;
  console.log = () => {};
  try {
    return fn();
  } finally {
    console.log = orig;
  }
}
