// Generated from setup/hooks/impl/block-force-push.mjs — do not edit by hand.
// Neutral fixture hook: refuses a shell command that contains "push --force".
import { fileURLToPath } from 'node:url';

export function evaluate(payload) {
  const command = String(payload?.tool_input?.command ?? '');
  if (/push\s+(-f|--force)/.test(command)) {
    return { block: true, reason: 'forced push refused' };
  }
  return { block: false };
}

async function readStdinJson() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export async function main() {
  const verdict = evaluate(await readStdinJson());
  if (verdict.block) {
    process.stderr.write(`${verdict.reason}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
