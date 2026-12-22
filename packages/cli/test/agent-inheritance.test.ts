// Agent inheritance (build-time resolution, depth 1).
import { test, expect } from 'bun:test';
import {
  parseAgent, parsePolicy, resolveInheritance, resolveSetupInheritance,
  isReadOnly, opencodePermission,
  type Setup,
} from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';

const policy = parsePolicy(`
default_provider = "anthropic"
[tiers.anthropic]
fast = "claude-haiku-4-5"
standard = "claude-sonnet-5"
deep = "claude-opus-4-8"
[tiers.github-copilot]
fast = "github-copilot/claude-haiku-4.5"
standard = "github-copilot/claude-sonnet-4.5"
`);

const BASE = `---
id: base-engineer
name: Base Engineer
description: "Generic engineering base."
tier: standard
capabilities: [read, write, edit, shell, search]
mcp: [knowledge]
---
Base preamble: generic engineer.

## Encodage
Standard base procedure.

## Gate build/tests
Build/tests gate before concluding.`;

const CHILD = `---
id: acme-engineer
name: ACME Engineer
extends: base-engineer
description: "Engineer spécialisé ACME."
tier: inherit
---
Préambule enfant : spécialiste ACME.

## Encodage
Encodage hérité non-UTF-8 ACME.

## Architecture en couches
Respecter l'architecture en couches.`;

const base = () => parseAgent(BASE, 'base-engineer');
const child = () => parseAgent(CHILD, 'acme-engineer');
const flat = () => resolveInheritance(child(), base());

// ── Frontmatter: the child wins key by key ───────────────────────────────────
test('frontmatter: child description REPLACES the base', () => {
  expect(flat().description).toBe('Engineer spécialisé ACME.');
});

test('frontmatter: tier:inherit → inherits the base tier', () => {
  expect(flat().tier).toBe('standard');
});

test('frontmatter: capabilities/mcp missing on the child → inherited from the base', () => {
  const f = flat();
  expect(f.capabilities).toEqual(['read', 'write', 'edit', 'shell', 'search']);
  expect(f.mcp).toEqual(['knowledge']);
});

// ── Critical regression: EXPLICIT `capabilities: []` on the child ────────────
// Distinct from the case above (field MISSING → inherits). A child that declares
// `capabilities: []` in its source frontmatter explicitly asks for NO tool at
// all — it must NOT inherit the base's list (safety: an agent scoped to nothing
// must never silently pick up write/edit/shell from the base).
// `capabilitiesExplicit` is the bit that tells the two cases apart.
const CHILD_EMPTY_CAPS = `---
id: acme-engineer
name: ACME Engineer
extends: base-engineer
description: "ACME specialised engineer."
tier: inherit
capabilities: []
---
Child body, no tool requested.`;

test('capabilities: [] EXPLICIT on the child → keeps [] (does NOT inherit from the base)', () => {
  const childEmpty = parseAgent(CHILD_EMPTY_CAPS, 'acme-engineer');
  expect(childEmpty.capabilitiesExplicit).toBe(true);
  const flatEmpty = resolveInheritance(childEmpty, base());
  expect(flatEmpty.capabilities).toEqual([]);
});

test('capabilities MISSING on the child (capabilitiesExplicit bit) → does inherit from the base', () => {
  // Negative control: the bit really tells the two cases apart (the existing CHILD
  // fixture, with no "capabilities:" in its frontmatter, must stay inherited).
  expect(child().capabilitiesExplicit).toBeFalsy();
  expect(flat().capabilities).toEqual(['read', 'write', 'edit', 'shell', 'search']);
});

test('frontmatter: id/name stay the child\'s (concrete agent)', () => {
  const f = flat();
  expect(f.id).toBe('acme-engineer');
  expect(f.name).toBe('ACME Engineer');
});

test('frontmatter: the extends directive is removed from the flat agent', () => {
  expect(flat().extends).toBeUndefined();
});

// ── Body — merge at `## ` granularity ────────────────────────────────────────
test('body: child preamble REPLACES the base preamble', () => {
  const b = flat().body;
  expect(b).toContain('Préambule enfant : spécialiste ACME.');
  expect(b).not.toContain('Base preamble');
});

test('body: overridden section REPLACES (child ## Encodage)', () => {
  const b = flat().body;
  expect(b).toContain('Encodage hérité non-UTF-8 ACME.');
  expect(b).not.toContain('Standard base procedure.');
});

test('body: base-only section is INHERITED (## Gate build/tests)', () => {
  expect(flat().body).toContain('## Gate build/tests');
  expect(flat().body).toContain('Build/tests gate before concluding.');
});

test('body: new child section is APPENDED after the inherited sections', () => {
  const b = flat().body;
  expect(b).toContain('## Architecture en couches');
  // order: Encodage (base) → Gate (base) → Architecture (child append)
  expect(b.indexOf('## Gate build/tests')).toBeLessThan(b.indexOf('## Architecture en couches'));
  expect(b.indexOf('## Encodage')).toBeLessThan(b.indexOf('## Gate build/tests'));
});

// ── A "## X" INSIDE a fenced block is NOT a section ──────────────────────────
// `parseBody` (internal to mergeBody/resolveInheritance) must ignore the `## `
// lines that appear INSIDE a ``` ``` ``` block (e.g. a code excerpt quoted in an
// agent's body). Without this guard, the line would be treated as a new section
// heading: the content that follows (here "After fence.") would end up MOVED
// into a phantom "## FakeSection" section, separated by a section break
// (`\n\n`) instead of staying attached to "## Real" by a plain line break
// (`\n`) — which is exactly what this test tells apart.
const BASE_FENCE = `---
id: base-fence
name: Base Fence
description: "Base for fence test."
tier: standard
capabilities: [read]
---
Base preamble.

## Real
Real base content.`;

const CHILD_FENCE = `---
id: child-fence
name: Child Fence
extends: base-fence
description: "Child with a fence containing a fake heading."
tier: inherit
---
Child preamble.

## Real
Before fence.
\`\`\`
## FakeSection
this must not become a section
\`\`\`
After fence.`;

test('"## FakeSection" in a fenced block stays a LITERAL within "## Real" (no section leak)', () => {
  const flatFence = resolveInheritance(parseAgent(CHILD_FENCE, 'child-fence'), parseAgent(BASE_FENCE, 'base-fence'));
  // The fence content (opening → "## FakeSection" → closing → rest) stays one
  // CONTIGUOUS block separated by plain \n — never split into two sections by a
  // \n\n (which would appear if "## FakeSection" had been promoted to a
  // section of its own; mergeBody joins blocks with \n\n).
  expect(flatFence.body).toContain(
    'Before fence.\n```\n## FakeSection\nthis must not become a section\n```\nAfter fence.',
  );
  expect(flatFence.body).not.toContain('```\n\n## FakeSection');
});

// ── Determinism / idempotence ────────────────────────────────────────────────
test('resolveInheritance is deterministic (2 calls = identical)', () => {
  expect(resolveInheritance(child(), base())).toEqual(resolveInheritance(child(), base()));
});

test('mergeBody is idempotent: re-merging the flat agent with itself = identity', () => {
  const once = flat();
  const twice = resolveInheritance({ ...once, extends: 'base-engineer' }, once);
  expect(twice.body).toBe(once.body);
});

// ── resolveSetupInheritance (whole setup) ────────────────────────────────────
test('setup: agent without extends passes through unchanged', () => {
  const plain = parseAgent(BASE, 'base-engineer');
  const [out] = resolveSetupInheritance([plain], []);
  expect(out).toBe(plain);
});

test('setup: unknown base → clear error', () => {
  expect(() => resolveSetupInheritance([child()], [])).toThrow(/base "base-engineer" not found/);
});

// ── Transitive inheritance (grandparent) rejected, not silently composed ─────
// If the BASE itself declares `extends`, composing it without the grandparent
// would silently lose the latter's content. Strict depth 1: an explicit
// error rather than an incomplete flat agent.
const GRANDPARENT_BASE = `---
id: grandparent
name: Grandparent
description: "Base racine."
tier: standard
capabilities: [read]
---
Grandparent body.`;

const MIDDLE_BASE = `---
id: middle-base
name: Middle Base
extends: grandparent
description: "Intermediate base, itself inheriting."
tier: inherit
---
Intermediate base body.`;

const CHILD_OF_MIDDLE = `---
id: leaf-agent
name: Leaf Agent
extends: middle-base
description: "Concrete agent."
tier: inherit
---
Child body.`;

test('the base itself declares "extends" (grandparent) → explicit throw, no silent composition', () => {
  const child = parseAgent(CHILD_OF_MIDDLE, 'leaf-agent');
  const middleBase = parseAgent(MIDDLE_BASE, 'middle-base');
  expect(() => resolveSetupInheritance([child], [middleBase])).toThrow(
    /base "middle-base" itself declares "extends: grandparent"/,
  );
});

// ── `access` inheritance (mergeAccess, key-by-key merge) ────────────────
// The base declares read/write/edit; the child overrides ONLY `write` (total
// deny). `read`/`edit` must stay the base's — neither replaced nor lost. Proves
// the real effect on isReadOnly (inherited non-empty edit → NOT read-only
// despite the child's write:[]) and on the opencode projection.
const BASE_ACCESS = `---
id: base-scoped
name: Base Scoped
description: "Base avec access read/write/edit."
tier: standard
capabilities: [read, write, edit]
access:
  read: ["**"]
  write: ["**"]
  edit: ["src/**"]
---
Scoped base body.`;

const CHILD_ACCESS = `---
id: child-scoped
name: Child Scoped
extends: base-scoped
description: "Child that only overrides write."
tier: inherit
access:
  write: []
---
Scoped child body.`;

const baseAccess = () => parseAgent(BASE_ACCESS, 'base-scoped');
const childAccess = () => parseAgent(CHILD_ACCESS, 'child-scoped');
const flatAccess = () => resolveInheritance(childAccess(), baseAccess());

test('access: key-by-key merge — child overrides write, read/edit stay the base\'s', () => {
  expect(flatAccess().access).toEqual({
    read: ['**'],       // inherited from the base (child does not declare it)
    write: [],           // overridden by the child (total deny)
    edit: ['src/**'],    // inherited from the base (child does not declare it)
  });
});

test('access: effect on isReadOnly — inherited non-empty edit ⇒ NOT read-only despite the child\'s write:[]', () => {
  // isReadOnly requires write AND edit to be empty; here edit=["src/**"] (inherited,
  // non-empty) → the merged agent is NOT read-only, even though write is denied.
  expect(isReadOnly(flatAccess())).toBe(false);
});

test('access: effect on opencodePermission — write deny + inherited edit scope → both denied (opencode has one edit action), read omitted (inherited permissive)', () => {
  const perm = opencodePermission(flatAccess())!;
  expect(perm).toBeDefined();
  expect(perm.write).toBe('deny');
  // An `edit` scope emitted after `write: deny` would reopen writing: only the common patterns stay.
  expect(perm.edit).toBe('deny');
  // read=["**"] (inherited) is permissive by default → omitted from the output.
  expect(perm.read).toBeUndefined();
});

test('access: opencode emission carries the overridden deny (write), never widened by the inherited scope (edit)', () => {
  const setup: Setup = { agents: [flatAccess()], policy };
  const [f] = opencodeEmitter.emit(setup);
  expect(f.contents).toContain('write: deny');
  expect(f.contents).not.toContain('"src/**": allow');
});

// ── The SAME flat agent is emitted to both targets ───────────────────────────
test('emission: claude AND opencode contain the description + the merged body', () => {
  const setup: Setup = { agents: [flat()], policy };
  const [c] = claudeEmitter.emit(setup);
  const [o] = opencodeEmitter.emit(setup);
  for (const f of [c, o]) {
    expect(f.contents).toContain('Engineer spécialisé ACME.');
    expect(f.contents).toContain('Préambule enfant : spécialiste ACME.');
    expect(f.contents).toContain('## Gate build/tests');            // inherited
    expect(f.contents).toContain('## Architecture en couches');     // appended
    expect(f.contents).toContain('Encodage hérité non-UTF-8 ACME.'); // overridden
  }
  // inherited tier standard → claude=sonnet, opencode=copilot sonnet
  expect(c.contents).toContain('model: sonnet');
  expect(o.contents).toContain('model: github-copilot/claude-sonnet-4.5');
});
