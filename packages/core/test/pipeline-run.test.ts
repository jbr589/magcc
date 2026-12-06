// Pipeline execution primitives (packages/core/src): `parsePipelineState`, `evalPipelineCondition`, `pipelineExecutionOrder`,
// `pipelineNext`, `isPipelineRunSupported`. All PURE (string/object → object), no
// I/O — it is THIS test that reads `fixtures/pipeline/plan-pipeline.toml` (same pattern as
// pipeline-toml.test.ts), not `packages/core/src`.
import { test, expect, describe } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parsePipeline,
  parsePipelineState,
  evalPipelineCondition,
  isRecognizedPipelineCondition,
  pipelineExecutionOrder,
  pipelineNext,
  isPipelineRunSupported,
  PIPELINE_RUN_SUPPORTED_NODES,
  pipelineRunUnsupportedNodes,
  type Pipeline,
  emitPipelineDriver,
  pipelineStepDispatch,
} from '@jbr589/core';

// ─── parsePipelineState ──────────────────────────────────────────────────────────

describe('parsePipelineState', () => {
  test('parses simple KEY=VALUE lines', () => {
    expect(parsePipelineState('promote=yes\nverdict=approved')).toEqual({
      promote: 'yes',
      verdict: 'approved',
    });
  });

  test('last write wins (rewrite of the same key)', () => {
    expect(parsePipelineState('promote=no\npromote=yes')).toEqual({ promote: 'yes' });
  });

  test('ignores empty lines', () => {
    expect(parsePipelineState('promote=yes\n\n\nverdict=ok')).toEqual({
      promote: 'yes',
      verdict: 'ok',
    });
  });

  test('ignores comment lines (#)', () => {
    expect(parsePipelineState('# comment\npromote=yes\n  # indented too\nverdict=ok')).toEqual({
      promote: 'yes',
      verdict: 'ok',
    });
  });

  test('empty text → empty object', () => {
    expect(parsePipelineState('')).toEqual({});
  });

  test('value containing an "=": splits at the first "=" (mirrors cut -d= -f2-)', () => {
    expect(parsePipelineState('note=a=b=c')).toEqual({ note: 'a=b=c' });
  });

  test('line without "=" ignored (no KEY=VALUE)', () => {
    expect(parsePipelineState('bruit\npromote=yes')).toEqual({ promote: 'yes' });
  });
});

// ─── evalPipelineCondition: truth table ──────────────────────────────────────────

describe('evalPipelineCondition', () => {
  test("var == 'val': true if equal", () => {
    expect(evalPipelineCondition("promote == 'yes'", { promote: 'yes' })).toBe(true);
  });

  test("var == 'val': false if different", () => {
    expect(evalPipelineCondition("promote == 'yes'", { promote: 'no' })).toBe(false);
  });

  test("var != 'val': true if different", () => {
    expect(evalPipelineCondition("promote != 'yes'", { promote: 'no' })).toBe(true);
  });

  test("var != 'val': false if equal", () => {
    expect(evalPipelineCondition("promote != 'yes'", { promote: 'yes' })).toBe(false);
  });

  test('bare var: presence true if non-empty', () => {
    expect(evalPipelineCondition('promote', { promote: 'yes' })).toBe(true);
  });

  test('bare var: presence false if empty', () => {
    expect(evalPipelineCondition('promote', { promote: '' })).toBe(false);
  });

  test('bare var: presence false if absent from the state', () => {
    expect(evalPipelineCondition('promote', {})).toBe(false);
  });

  test("var == 'val': false if the variable is absent from the state (treated as '')", () => {
    expect(evalPipelineCondition("promote == ''", {})).toBe(true);
    expect(evalPipelineCondition("promote == 'yes'", {})).toBe(false);
  });

  test('unrecognised form → false (arbitrary code is never evaluated)', () => {
    expect(evalPipelineCondition('promote === yes', { promote: 'yes' })).toBe(false);
    expect(evalPipelineCondition('promote && verdict', { promote: 'yes', verdict: 'yes' })).toBe(false);
    expect(evalPipelineCondition('', {})).toBe(false);
  });
});

// ─── Cross-consistency: evalPipelineCondition ↔ isRecognizedPipelineCondition ────────
// Both MUST share the same grammar (PIPELINE_COND_EQ_RE/PIPELINE_COND_PRESENCE_RE):
// recognised ⇒ deterministic evaluation (never the `false` fallback of the unrecognised
// form); unrecognised ⇒ evalPipelineCondition always returns `false`.

describe('cross-consistency isRecognizedPipelineCondition / evalPipelineCondition', () => {
  // Recognised conditions, each with a state CRAFTED to SATISFY it: if
  // evalPipelineCondition fell through to the `false` fallback of the unrecognised form
  // (grammar divergence) instead of the real eq/presence branch, these
  // assertions would fail — which proves it is NOT the fallback.
  const recognizedSatisfied: [cond: string, state: Record<string, string>][] = [
    ["promote == 'yes'", { promote: 'yes' }],
    ["promote != 'yes'", { promote: 'no' }],
    ['promote', { promote: 'yes' }],
    ["verdict == 'rejected'", { verdict: 'rejected' }],
    ["verdict != 'approved'", { verdict: 'rejected' }],
    ['verdict', { verdict: 'approved' }],
    ["  spaced  ==  'v'  ", { spaced: 'v' }],
  ];
  for (const [cond, state] of recognizedSatisfied) {
    test(`recognised + satisfying state: "${cond}" → true (not the false fallback)`, () => {
      expect(isRecognizedPipelineCondition(cond)).toBe(true);
      expect(evalPipelineCondition(cond, state)).toBe(true);
    });
  }

  // The same recognised conditions, but with a state that CONTRADICTS them: deterministic
  // (really depends on the state, neither always true nor always false).
  const recognizedUnsatisfied: [cond: string, state: Record<string, string>][] = [
    ["promote == 'yes'", { promote: 'no' }],
    ["promote != 'yes'", { promote: 'yes' }],
    ['promote', { promote: '' }],
    ["verdict == 'rejected'", { verdict: 'approved' }],
    ["verdict != 'approved'", { verdict: 'approved' }],
    ['verdict', {}],
  ];
  for (const [cond, state] of recognizedUnsatisfied) {
    test(`recognised + contradicting state: "${cond}" → false`, () => {
      expect(isRecognizedPipelineCondition(cond)).toBe(true);
      expect(evalPipelineCondition(cond, state)).toBe(false);
    });
  }

  // UNRECOGNISED forms: always false, whatever the state (never arbitrary code
  // evaluated in place of a divergent grammar).
  const unrecognized = ["promote && verdict", '', '!promote', "promote.sub == 'x'", "promote = 'yes'"];
  for (const cond of unrecognized) {
    test(`unrecognised: "${cond}" → evalPipelineCondition always false`, () => {
      expect(isRecognizedPipelineCondition(cond)).toBe(false);
      expect(evalPipelineCondition(cond, { promote: 'yes', verdict: 'rejected' })).toBe(false);
      expect(evalPipelineCondition(cond, {})).toBe(false);
    });
  }
});

// ─── pipelineNext on the real plan-pipeline pipeline (I/O in THE TEST) ───────────────

const PLAN_PIPELINE_PATH = join(import.meta.dir, 'fixtures', 'pipeline', 'plan-pipeline.toml');

test('fixture pipeline/plan-pipeline.toml present (guard against a false green)', () => {
  expect(() => readFileSync(PLAN_PIPELINE_PATH, 'utf8')).not.toThrow();
});

describe('pipelineNext on plan-pipeline (real)', () => {
  const src = readFileSync(PLAN_PIPELINE_PATH, 'utf8');
  const pipeline = parsePipeline(src, 'plan-pipeline');

  test("promote == 'no': triage → end, terminal", () => {
    const r = pipelineNext(pipeline, 'triage', { promote: 'no' });
    expect(r.next).toBe('end');
    expect(r.terminal).toBe(true);
    expect(r.unmatched).toBeUndefined();
  });

  test("promote == 'yes': triage → plan, non-terminal", () => {
    const r = pipelineNext(pipeline, 'triage', { promote: 'yes' });
    expect(r.next).toBe('plan');
    expect(r.terminal).toBe(false);
    expect(r.unmatched).toBeUndefined();
  });

  test('no condition matches (empty state): unmatched', () => {
    const r = pipelineNext(pipeline, 'triage', {});
    expect(r.next).toBeNull();
    expect(r.terminal).toBe(false);
    expect(r.unmatched).toBe(true);
  });

  test('node without a conditional outgoing edge (start → capture, no condition)', () => {
    const r = pipelineNext(pipeline, 'start', {});
    expect(r.next).toBe('capture');
    expect(r.terminal).toBe(false);
  });

  test('pipelineExecutionOrder: consistent topological order, no back edge on plan-pipeline', () => {
    const { order, backEdges } = pipelineExecutionOrder(pipeline);
    expect(order[0]).toBe('start');
    expect(order).toContain('triage');
    expect(order).toContain('plan');
    expect(order[order.length - 1]).toBe('end');
    expect(backEdges).toEqual([]);
  });
});

// ─── pipelineNext on a synthetic fixture with a back edge (loop) ─────────────────

const LOOP_PIPELINE: Pipeline = {
  id: 'loop-demo',
  description: 'synthetic fixture: loop review → plan on rejected verdict',
  state: { verdict: { type: 'enum', values: ['approved', 'rejected'] } },
  nodes: [
    { id: 'start', type: 'start' },
    { id: 'plan', type: 'agent', ref: 'planner-agent' },
    { id: 'review', type: 'branch' },
    { id: 'end', type: 'end' },
  ],
  edges: [
    { from: 'start', to: 'plan' },
    { from: 'plan', to: 'review' },
    { from: 'review', to: 'plan', condition: "verdict == 'rejected'" },
    { from: 'review', to: 'end', condition: "verdict == 'approved'" },
  ],
};

describe('pipelineNext on a synthetic fixture with a back edge', () => {
  test("verdict == 'rejected': review → plan (loop, non-terminal)", () => {
    const r = pipelineNext(LOOP_PIPELINE, 'review', { verdict: 'rejected' });
    expect(r.next).toBe('plan');
    expect(r.terminal).toBe(false);
  });

  test("verdict == 'approved': review → end (exits the loop, terminal)", () => {
    const r = pipelineNext(LOOP_PIPELINE, 'review', { verdict: 'approved' });
    expect(r.next).toBe('end');
    expect(r.terminal).toBe(true);
  });

  test('pipelineExecutionOrder detects the review → plan back edge', () => {
    const { backEdges } = pipelineExecutionOrder(LOOP_PIPELINE);
    expect(backEdges).toHaveLength(1);
    expect(backEdges[0]).toEqual({ from: 'review', to: 'plan', condition: "verdict == 'rejected'" });
  });

  test('the loop advances over several iterations by replaying pipelineNext', () => {
    // review → plan → review → plan → review → end: simulates 2 rejections then 1 approval.
    const states = ['rejected', 'rejected', 'approved'];
    let current = 'review';
    for (const verdict of states) {
      const r = pipelineNext(LOOP_PIPELINE, current, { verdict });
      expect(r.next).not.toBeNull();
      current = r.next as string;
      if (verdict === 'approved') {
        expect(r.terminal).toBe(true);
        expect(current).toBe('end');
      } else {
        expect(current).toBe('plan');
        // advances again to the next 'review' for the next iteration
        const toReview = pipelineNext(LOOP_PIPELINE, 'plan', {});
        expect(toReview.next).toBe('review');
        current = 'review';
      }
    }
  });
});

// ─── isPipelineRunSupported / PIPELINE_RUN_SUPPORTED_NODES ───────────────────────────

describe('isPipelineRunSupported', () => {
  test('nodes supported in V1: start/end/agent/command/branch', () => {
    expect(isPipelineRunSupported('start')).toBe(true);
    expect(isPipelineRunSupported('end')).toBe(true);
    expect(isPipelineRunSupported('agent')).toBe(true);
    expect(isPipelineRunSupported('command')).toBe(true);
    expect(isPipelineRunSupported('branch')).toBe(true);
  });

  test('nodes out of scope in V1: parallel/join/hook', () => {
    expect(isPipelineRunSupported('parallel')).toBe(false);
    expect(isPipelineRunSupported('join')).toBe(false);
    expect(isPipelineRunSupported('hook')).toBe(false);
  });

  test('PIPELINE_RUN_SUPPORTED_NODES contains exactly the 5 supported types', () => {
    expect([...PIPELINE_RUN_SUPPORTED_NODES].sort()).toEqual(
      ['agent', 'branch', 'command', 'end', 'start'].sort(),
    );
  });

  test('pipelineRunUnsupportedNodes: lists the nodes out of scope in V1', () => {
    const pipeline: Pipeline = {
      id: 'mixed',
      description: '',
      state: {},
      nodes: [
        { id: 'start', type: 'start' },
        { id: 'fan', type: 'parallel' },
        { id: 'wait', type: 'join' },
        { id: 'gate', type: 'hook', ref: 'some-hook' },
        { id: 'work', type: 'agent', ref: 'engineer-agent' },
        { id: 'end', type: 'end' },
      ],
      edges: [],
    };
    const unsupported = pipelineRunUnsupportedNodes(pipeline).map((n) => n.id).sort();
    expect(unsupported).toEqual(['fan', 'gate', 'wait']);
  });

  test('pipelineRunUnsupportedNodes: empty on a V1-only pipeline (plan-pipeline)', () => {
    const src = readFileSync(PLAN_PIPELINE_PATH, 'utf8');
    const pipeline = parsePipeline(src, 'plan-pipeline');
    expect(pipelineRunUnsupportedNodes(pipeline)).toEqual([]);
  });
});

// ─── `runner` field: JSON serialisation + --step dispatch ────────────────────────

describe('runner: renderPipelineJson / --step dispatch', () => {
  const mk = (runner?: 'delegate'): Pipeline => ({
    id: 'rp', description: '', state: {},
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'n', type: 'agent', ref: 'r', label: 'Statement', ...(runner ? { runner } : {}) },
      { id: 'end', type: 'end' },
    ],
    edges: [{ from: 'start', to: 'n' }, { from: 'n', to: 'end' }],
  });
  const json = (p: Pipeline) =>
    JSON.parse(emitPipelineDriver(p).find((f) => f.path.endsWith('.json'))!.contents);
  test('JSON contains runner when defined', () => {
    expect(json(mk('delegate')).nodes[1].runner).toBe('delegate');
  });
  test('JSON without runner: key absent (output unchanged)', () => {
    expect('runner' in json(mk()).nodes[1]).toBe(false);
  });
  test('--step exposes dispatch.runner', () => {
    expect(pipelineStepDispatch(mk('delegate').nodes[1]!).runner).toBe('delegate');
    expect(pipelineStepDispatch(mk().nodes[1]!).runner).toBeUndefined();
  });
});
