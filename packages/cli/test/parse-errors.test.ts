// Parsing error paths: missing YAML frontmatter
// (agents/commands) and malformed TOML (hooks/mcp/policy/pipeline). The core
// must NEVER swallow these errors silently (the explicit-loss rule
// only applies to VALUES outside the vocabulary, not to an unreadable document) —
// a broken source file must throw, fail-fast, with an actionable message.
import { test, expect } from 'bun:test';
import { parseAgent, parseCommand, parseHook, parseMcp, parsePolicy, parsePipeline } from '@jbr589/core';

const NO_FRONTMATTER = 'This is a file body without any `---` block.';
const MALFORMED_TOML = 'key = = broken [[[';

// ── Agents ─────────────────────────────────────────────────────────────────
test('parseAgent: YAML frontmatter missing → throws naming the fallbackId', () => {
  expect(() => parseAgent(NO_FRONTMATTER, 'mon-agent')).toThrow(/agent "mon-agent": YAML frontmatter missing/);
});

test('parseAgent: `---` block present but inner YAML malformed → throws (YAMLParseError)', () => {
  const bad = '---\nid: [liste-non-fermee\n---\nbody';
  expect(() => parseAgent(bad, 'x')).toThrow();
});

// ── Commands ───────────────────────────────────────────────────────────────
test('parseCommand: YAML frontmatter missing → throws naming the fallbackId', () => {
  expect(() => parseCommand(NO_FRONTMATTER, 'ma-commande')).toThrow(/command "ma-commande": YAML frontmatter missing/);
});

// ── Hooks (TOML) ───────────────────────────────────────────────────────────
test('parseHook: malformed TOML → throws (never returns a partial Hook)', () => {
  expect(() => parseHook(MALFORMED_TOML, 'x')).toThrow();
});

// ── MCP (TOML) ─────────────────────────────────────────────────────────────
test('parseMcp: malformed TOML → throws', () => {
  expect(() => parseMcp(MALFORMED_TOML, 'x')).toThrow();
});

// ── Model policy (TOML) ────────────────────────────────────────────────────
test('parsePolicy: malformed TOML → throws (never an empty/partial ModelPolicy silently)', () => {
  expect(() => parsePolicy(MALFORMED_TOML)).toThrow();
});

// ── Pipeline (TOML) ────────────────────────────────────────────────────────────
test('parsePipeline: malformed TOML → throws', () => {
  expect(() => parsePipeline(MALFORMED_TOML, 'x')).toThrow();
});

// ── CRLF (Windows) — normalised BEFORE the frontmatter match ─────────────────
// `normalizeLineEndings` (CRLF → LF) runs before `FM_RE`/`parseBody`, which
// require strict LF. A file edited/checked out with CRLF must NOT be
// rejected as "frontmatter missing" for that reason alone — distinct from the
// "genuinely missing frontmatter" case (covered above), which must
// still throw even with CRLF.
const AGENT_CRLF = '---\r\nid: crlf-agent\r\ndescription: "Agent CRLF."\r\ntier: standard\r\n---\r\nBody line 1.\r\nBody line 2.';

test('parseAgent: CRLF file → parses OK (correct id/description/body, no residual \\r)', () => {
  const a = parseAgent(AGENT_CRLF, 'fallback');
  expect(a.id).toBe('crlf-agent');
  expect(a.description).toBe('Agent CRLF.');
  expect(a.body).toBe('Body line 1.\nBody line 2.');
  expect(a.body).not.toContain('\r');
});

const CMD_CRLF = '---\r\nid: crlf-cmd\r\ndescription: "CRLF command."\r\nargs: []\r\n---\r\nGreets {{who}}.';

test('parseCommand: CRLF file → parses OK (correct id/body, no residual \\r)', () => {
  const c = parseCommand(CMD_CRLF, 'fallback');
  expect(c.id).toBe('crlf-cmd');
  expect(c.body).toBe('Greets {{who}}.');
  expect(c.body).not.toContain('\r');
});

test('parseAgent: CRLF does NOT protect against a genuinely missing frontmatter → still throws', () => {
  const noFrontmatterCrlf = 'Body\r\nwithout\r\nblock `---`.';
  expect(() => parseAgent(noFrontmatterCrlf, 'x')).toThrow(/YAML frontmatter missing/);
});
