import assert from 'node:assert/strict';
import test from 'node:test';
import { commandText, usageOf, usageText } from '../results.mjs';

test('the saved command can be pasted into the shell', () => {
  const args = ['repo', 'me/app', "Don't use $HOME", '--watch'];
  assert.equal(commandText(args, 'win32'), ".\\containers\\run.ps1 repo me/app 'Don''t use $HOME' --watch");
  assert.equal(commandText(args, 'linux'), "./containers/run.sh repo me/app 'Don'\\''t use $HOME' --watch");
});

test('a report has the cost and its source, and the tokens if they are known', () => {
  const cost = { usd: 0.02, source: 'OpenRouter', note: null };
  const log = JSON.stringify({ type: 'result', duration_ms: 60000, total_cost_usd: 0.02, result: 'Done.', modelUsage: { m: { inputTokens: 1, cacheReadInputTokens: 2000, cacheCreationInputTokens: 3, outputTokens: 4 } } });
  assert.deepEqual(usageOf(log), { finished: true, models: ['m'], minutes: 1, input: 1, cacheRead: 2000, cacheWrite: 3, output: 4 });
  assert.equal(usageText(usageOf(log), cost), 'cost: $0.0200, source: OpenRouter; 1.0 minutes of m; tokens: 1 input, 2,000 cache read, 3 cache write, 4 output');
  assert.match(usageText(usageOf('nothing'), cost), /\$0\.0200, source: OpenRouter; tokens unknown/);
});
