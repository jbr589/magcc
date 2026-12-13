// Generated from setup/hooks/impl/block-force-push.mjs — do not edit by hand.
// Neutral fixture hook: refuses a forced `git push` in a shell command.
// Best-effort illustration, not a security boundary: it reads the command text only
// (a quoted separator can block a harmless command; an indirect call such as a script
// or an alias is not seen; wrappers such as `sudo`, `env`, `command`, a subshell or `bash -c`
// are not analysed; a quoted option value containing `+`, such as `--push-option="a +b"`,
// can block a harmless push). Do not rely on it to protect a branch; use the server-side
// protection of your git host for that.
import { fileURLToPath } from 'node:url';

// The command is cut into segments on `&&`, `||`, `;`, `|`, a lone `&` and line ends, so a flag
// that belongs to another command (`git push origin main && rm -rf build`) never counts.
// A `&` that is part of a redirection (`2>&1`, `>&2`, `&>file`) does not cut the segment.
const SEGMENT_SEPARATORS = /&&|\|\||[;|\r\n]|(?<![>&])&(?![>&])/;
const FORCE_LONG_FLAGS = ['--force', '--force-with-lease'];

function isForceArgument(token) {
  if (FORCE_LONG_FLAGS.some((flag) => token === flag || token.startsWith(`${flag}=`))) return true;
  if (/^-[A-Za-z]*f[A-Za-z]*$/.test(token)) return true; // `-f`, `-fu`, ...
  return token.startsWith('+'); // `+main`: a forced refspec
}

// True when the segment is `git ... push` carrying a force argument after `push`.
function isForcedPush(segment) {
  // Quotes are dropped from every token (`git push "--force"` is still a forced push).
  const tokens = segment.trim().split(/\s+/).map((t) => t.replace(/['"]/g, '')).filter(Boolean);
  while (tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift(); // `VAR=1 git ...`
  if (tokens[0] !== 'git') return false;
  const push = tokens.indexOf('push');
  if (push < 0) return false;
  return tokens.slice(push + 1).some(isForceArgument);
}

export function evaluate(payload) {
  // A backslash before a line end is a line continuation: the shell removes both characters.
  const command = String(payload?.tool_input?.command ?? '').replace(/\\\r?\n/g, '');
  if (command.split(SEGMENT_SEPARATORS).some(isForcedPush)) {
    return { block: true, message: 'forced push refused' };
  }
  return { block: false };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

export async function main() {
  const raw = await readStdin();
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    // Fail closed: an empty or unreadable payload is refused, never waved through.
    process.stderr.write('block-force-push: unreadable hook payload, refusing\n');
    process.exit(2);
  }
  const verdict = evaluate(payload);
  if (verdict.block) {
    process.stderr.write(`${verdict.message}\n`);
    process.exit(2);
  }
  process.exit(0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
