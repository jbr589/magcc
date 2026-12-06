// renderPipelineToml — neutral PIPELINE-IR TOML export (`renderPipelineToml`, pure, in packages/core).
//
// Required proof: schema-faithful round trip —
//   parse(render(parse(src))) === parse(src)   (DEEP equality of the Pipeline)
// for each `test/fixtures/pipeline/*.toml` fixture (read, never written — the core stays pure,
// it is THIS test that does the I/O, not packages/core/src). And the produced TOML
// never contains `x`/`y` (ephemeral authoring data, outside the `Pipeline` type).
import { test, expect, describe } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePipeline, renderPipelineToml, type Pipeline } from '@jbr589/core';

const PIPELINE_DIR = join(import.meta.dir, 'fixtures', 'pipeline');
const fixtures = readdirSync(PIPELINE_DIR).filter((f) => f.endsWith('.toml'));

// Safety of the test itself: if the fixtures directory ever empties, we want a
// loud failure rather than a silently empty `describe` (0 assertions = false green).
test('pipeline fixtures: at least one present', () => {
  expect(fixtures.length).toBeGreaterThan(0);
});

describe('renderPipelineToml: parse∘render∘parse round trip (faithful, per fixture)', () => {
  for (const file of fixtures) {
    test(`${file}: parse(render(parse(src))) equals parse(src)`, () => {
      const src = readFileSync(join(PIPELINE_DIR, file), 'utf8');
      const id = file.replace(/\.toml$/, '');
      const original = parsePipeline(src, id);
      const rendered = renderPipelineToml(original);
      const reparsed = parsePipeline(rendered, id);
      expect(reparsed).toEqual(original);
    });

    test(`${file}: the rendered TOML contains no x/y field`, () => {
      const src = readFileSync(join(PIPELINE_DIR, file), 'utf8');
      const rendered = renderPipelineToml(parsePipeline(src, file.replace(/\.toml$/, '')));
      expect(rendered).not.toMatch(/^\s*x\s*=/m);
      expect(rendered).not.toMatch(/^\s*y\s*=/m);
    });
  }
});

test('renderPipelineToml: expected shape ([pipeline]/[state]/[[node]]/[[edge]])', () => {
  const pipeline: Pipeline = {
    id: 'demo',
    description: 'a demo pipeline',
    state: { promote: { type: 'enum', required: true, default: 'no', values: ['yes', 'no'] } },
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'work', type: 'agent', ref: 'planner-agent', label: 'Planifier' },
      { id: 'end', type: 'end' },
    ],
    edges: [
      { from: 'start', to: 'work' },
      { from: 'work', to: 'end', condition: "promote == 'yes'" },
    ],
  };
  const toml = renderPipelineToml(pipeline);
  expect(toml).toContain('[pipeline]');
  expect(toml).toContain('id = "demo"');
  expect(toml).toContain('[state."promote"]');
  expect(toml).toContain('[[node]]');
  expect(toml).toContain('[[edge]]');
  expect(toml).toContain(`condition = "promote == 'yes'"`);
  // re-parse: reproduces exactly the same Pipeline (direct round trip, no disk fixture).
  expect(parsePipeline(toml, 'demo')).toEqual(pipeline);
});

test('renderPipelineToml: ignores x/y even if present on the passed object (EditorPipeline-like)', () => {
  // Simulates what a graphical editor actually passes: an editing pipeline structurally
  // assignable to `Pipeline`, where each node carries x/y authoring coordinates. `renderPipelineToml` only reads
  // the fields of the `Pipeline` type — the extra x/y must NEVER leak.
  const pipelineWithCoords = {
    id: 'authoring',
    description: '',
    state: {},
    nodes: [
      { id: 'start', type: 'start', x: 60, y: 60 },
      { id: 'end', type: 'end', x: 300, y: 60 },
    ],
    edges: [{ from: 'start', to: 'end', id: 'edge-1' }],
  } as unknown as Pipeline;
  const toml = renderPipelineToml(pipelineWithCoords);
  expect(toml).not.toMatch(/^\s*x\s*=/m);
  expect(toml).not.toMatch(/^\s*y\s*=/m);
  expect(toml).not.toContain('60');
  expect(toml).not.toContain('300');
});

test('renderPipelineToml: faithful round trip on hostile values (quotes, line breaks, backslash)', () => {
  const pipeline: Pipeline = {
    id: 'hostile-id',
    description: 'Line 1\nLine 2 with "quotes" and a \\ backslash',
    state: {
      'weird.key': { type: 'string', default: 'val "quoted" \n multi\tline' },
    },
    nodes: [
      { id: 'start', type: 'start' },
      { id: 'end', type: 'end', label: 'end — "quoted"' },
    ],
    edges: [{ from: 'start', to: 'end', condition: `x == 'a "b" c'` }],
  };
  const toml = renderPipelineToml(pipeline);
  expect(parsePipeline(toml, 'hostile-id')).toEqual(pipeline);
});

test('renderPipelineToml: a pipeline without state or description omits the empty sections', () => {
  const pipeline: Pipeline = {
    id: 'bare',
    description: '',
    state: {},
    nodes: [{ id: 'start', type: 'start' }, { id: 'end', type: 'end' }],
    edges: [{ from: 'start', to: 'end' }],
  };
  const toml = renderPipelineToml(pipeline);
  expect(toml).not.toContain('description');
  expect(toml).not.toContain('[state');
  expect(parsePipeline(toml, 'bare')).toEqual(pipeline);
});

// ─── `runner` field (agent | delegate) ───────────────────────────────────────────
import { validatePipeline, pipelineStepDispatch } from '@jbr589/core';

const RUNNER_TOML = (runner: string, type = 'agent', label = 'Auditer X') => `
[pipeline]
id = "p"
[[node]]
id = "start"
type = "start"
[[node]]
id = "n"
type = "${type}"
ref = "r"
${label ? `label = "${label}"` : ''}
runner = "${runner}"
[[node]]
id = "end"
type = "end"
`;
const SETUP = { agents: [{ id: 'r' }], commands: [{ id: 'r' }], hooks: [{ id: 'r' }] } as never;

describe('runner on nodes', () => {
  test('delegate on an agent with a label → typed node, no problem', () => {
    const p = parsePipeline(RUNNER_TOML('delegate'), 'p');
    expect(p.nodes[1]!.runner).toBe('delegate');
    expect(validatePipeline(p, SETUP)).toEqual([]);
  });
  test('out-of-vocabulary value → dropped + WARN captured', () => {
    const warns: string[] = [];
    const orig = console.warn;
    console.warn = (m: string) => { warns.push(String(m)); };
    try {
      const p = parsePipeline(RUNNER_TOML('bogus'), 'p');
      expect(p.nodes[1]!.runner).toBeUndefined();
    } finally { console.warn = orig; }
    expect(warns.some((w) => w.includes('runner "bogus" outside the vocabulary (agent | delegate)'))).toBe(true);
  });
  test('runner on command/branch → problem', () => {
    for (const t of ['command', 'branch']) {
      const pr = validatePipeline(parsePipeline(RUNNER_TOML('delegate', t), 'p'), SETUP);
      expect(pr.some((x) => x.includes('runner is only supported on an agent node'))).toBe(true);
    }
  });
  test('delegate without a label → problem', () => {
    const pr = validatePipeline(parsePipeline(RUNNER_TOML('delegate', 'agent', ''), 'p'), SETUP);
    expect(pr.some((x) => x.includes('a delegated node carries its statement in label'))).toBe(true);
  });
  test('TOML round trip → parse → render → parse keeps runner', () => {
    const p1 = parsePipeline(RUNNER_TOML('delegate'), 'p');
    const toml = renderPipelineToml(p1);
    expect(toml).toContain('runner = "delegate"');
    expect(parsePipeline(toml, 'p')).toEqual(p1);
  });
  test('pipelineStepDispatch: runner iff defined', () => {
    expect(pipelineStepDispatch({ id: 'n', type: 'agent', ref: 'r', label: 'L', runner: 'delegate' }).runner).toBe('delegate');
    expect('runner' in pipelineStepDispatch({ id: 'n', type: 'agent', ref: 'r' })).toBe(false);
  });
});
