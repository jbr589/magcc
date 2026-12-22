// Per-target loss matrix, DERIVED from the code: the `capabilities()` of the three emitters, set
// against all the tokens that `setupFeatureDemands` can project (probed with a setup that exercises
// every demand). Used by the public README (block between the `loss-matrix` markers) and by
// the check in `readme-loss-matrix.test.ts`: the README matrix cannot drift from the code.
//
//   bun packages/cli/test/helpers/loss-matrix.ts    # prints the expected Markdown table
import { setupFeatureDemands, type Setup } from '@jbr589/core';
import { claudeEmitter } from '@jbr589/emitter-claude-code';
import { opencodeEmitter } from '@jbr589/emitter-opencode';
import { piEmitter } from '@jbr589/emitter-pi';

export const TARGETS = [
  { name: 'Claude Code', emitter: claudeEmitter },
  { name: 'opencode', emitter: opencodeEmitter },
  { name: 'pi', emitter: piEmitter },
] as const;

/** Label of each token; order = row order. A token missing from here fails the check. */
export const FEATURE_LABELS: Array<[token: string, label: string]> = [
  ['agent', 'Agents'],
  ['command', 'Commands'],
  ['tier', 'Model tier resolved from the policy'],
  ['effort', 'Reasoning effort (policy default per tier)'],
  ['capabilities', 'Tool allowlist'],
  ['access:readonly', 'Read-only access mode'],
  ['access:path-scope', 'Per-agent path scope'],
  ['agent:mcp-binding', 'Per-agent MCP binding'],
  ['mcp', 'MCP servers'],
  ['hooks', 'Hooks (Node body, thin per-target wrapper)'],
  ['event:session-start', 'Hook event `session-start`'],
  ['event:prompt-submit', 'Hook event `prompt-submit`'],
  ['event:pre-tool', 'Hook event `pre-tool`'],
  ['event:post-tool', 'Hook event `post-tool`'],
  ['event:stop', 'Hook event `stop`'],
  ['event:session-end', 'Hook event `session-end`'],
  ['hook:match:ask-user', 'Hook selector `ask-user`'],
  ['hook:match:enter-worktree', 'Hook selector `enter-worktree`'],
  ['hook:match:invoke-skill', 'Hook selector `invoke-skill`'],
  ['hook:match:launch-agent', 'Hook selector `launch-agent`'],
  ['hook:on-failure-block', 'Hook `on_failure = "block"` (a hook that cannot run blocks the action)'],
  ['memory:guardrails', 'Always-loaded guardrails'],
  ['option:packages', 'Emission option `packages` (extension packages)'],
  ['provenance-label', 'Provenance label in the header of inherited entries'],
];

/** Tokens that `setupFeatureDemands` projects for a setup that exercises every demand. */
export function demandedTokens(): Set<string> {
  const setup: Setup = {
    policy: {
      default_provider: 'p',
      tiers: { p: { fast: 'm', standard: 'm', deep: 'm' } },
      efforts: { p: { standard: 'high' } },
    },
    agents: [{
      id: 'a', name: 'a', description: 'a', tier: 'standard', effort: 'high',
      capabilities: ['read'], access: { read: ['**'] }, mcp: ['x'], body: '',
    }],
    commands: [{ id: 'c', description: 'c', tier: 'fast', capabilities: ['read'], args: [], body: '' }],
    hooks: (['session-start', 'prompt-submit', 'pre-tool', 'post-tool', 'stop', 'session-end'] as const)
      .map((event) => ({
        id: event, description: event, event,
        match: event === 'post-tool' ? ['ask-user', 'enter-worktree', 'invoke-skill', 'launch-agent'] : [],
        contract: 'block-on-exit-2', impl: '', ...(event === 'pre-tool' ? { onFailure: 'block' } : {}),
      })),
    mcp: [{ id: 'm' } as never],
    memory: { guardrails: [{ id: 'g', body: '' } as never] },
    provenance: { 'agent:a': 'l' },
  } as unknown as Setup;
  return new Set(setupFeatureDemands(setup).map((d) => d.feature));
}

/** Matrix rows: known labels first, then any unexpected token (sorted). */
export function matrixRows(): Array<[token: string, label: string]> {
  const known = new Set(FEATURE_LABELS.map(([t]) => t));
  const all = new Set<string>(demandedTokens());
  for (const { emitter } of TARGETS) for (const t of emitter.capabilities()) all.add(t);
  const extra = [...all].filter((t) => !known.has(t)).sort().map((t): [string, string] => [t, '']);
  return [...FEATURE_LABELS.filter(([t]) => all.has(t)), ...extra];
}

/** Markdown table expected in the README. */
export function renderLossMatrix(): string {
  const mark = (ok: boolean) => (ok ? 'yes' : '**no**');
  const lines = [
    `| Token | Feature | ${TARGETS.map((t) => t.name).join(' | ')} |`,
    `| --- | --- | ${TARGETS.map(() => '---').join(' | ')} |`,
  ];
  for (const [token, label] of matrixRows()) {
    const cells = TARGETS.map(({ emitter }) => mark(emitter.capabilities().has(token)));
    lines.push(`| \`${token}\` | ${label || '?'} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

if (import.meta.main) console.log(renderLossMatrix());
