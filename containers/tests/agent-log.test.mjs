import assert from 'node:assert/strict';
import test from 'node:test';
import { refusals, usage } from '../agent-log.mjs';

const refused = (content) => ({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content }] } });
const log = (...messages) => ['starting', ...messages.map((m) => `\x1b[2K${JSON.stringify(m)}`), ''].join('\r\n');
const model = (n) => ({ inputTokens: n, cacheReadInputTokens: 10 * n, cacheCreationInputTokens: 2 * n, outputTokens: 3 * n });

test('adds up every model in a finished run', () => {
  const run = usage(log({ type: 'result', duration_ms: 90000, total_cost_usd: 0.02, result: 'Done.', modelUsage: { a: model(1), b: model(2) } }));
  assert.deepEqual(run, { finished: true, models: ['a', 'b'], minutes: 1.5, input: 3, cacheRead: 30, cacheWrite: 6, output: 9, cost: 0.02, summary: 'Done.', refused: 0 });
});

test('a run that was cut off has no totals', () => {
  const run = usage(log({ type: 'assistant', message: { usage: { output_tokens: 5 } } }));
  assert.equal(run.finished, false);
  assert.equal(run.cost, null);
});

test('counts refusals, but not failed commands or the text of the gate', () => {
  const found = refusals(log(refused('PreToolUse:Bash hook error: blocked'), refused([{ text: 'Permission to use Bash has been denied' }]), refused('Exit code 1'),
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'hook error: in a file' }] } }));
  assert.deepEqual(found.map((f) => f.by), ['hook', 'Claude Code']);
});
