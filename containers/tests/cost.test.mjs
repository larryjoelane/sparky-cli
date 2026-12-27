import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { claimKey, costText, readKey, startCost } from '../cost.mjs';

// Gives these totals one after the other, and then keeps giving the last one.
function totals(...list) {
  return async () => {
    const next = list.length > 1 ? list.shift() : list[0];
    if (next instanceof Error) throw next;
    return { usage: next };
  };
}
const openrouter = (read) => startCost('openrouter', 'key', { read, pause: 0 });

test('the cost is what OpenRouter charged, also when its total lags', async () => {
  const cost = await (await openrouter(totals(1, 1, 1.01, 1.02)))(0.02);
  assert.deepEqual(cost, { usd: 0.02, source: 'OpenRouter', claudeCode: 0.02, note: null });
  assert.equal(costText(cost), 'cost: $0.0200, source: OpenRouter');
});

test('a total that stays behind for a while is waited for, and otherwise reported', async () => {
  assert.equal((await (await openrouter(totals(1, 1, 1, 1, 1, 1, 1, 1, 1, 1.02)))(0.02)).usd, 0.02);
  assert.match(costText(await (await openrouter(totals(1, 1.01)))(0.02)), /\$0\.0100, source: OpenRouter .*may not be complete yet/);
});

test('a run that was cut off has a cost too', async () => {
  const cost = await (await openrouter(totals(1, 1.005)))(null);
  assert.equal(cost.usd, 0.005);
  assert.match(cost.note, /cut off/);
});

test('a difference with Claude Code is reported, not hidden', async () => {
  const cost = await (await openrouter(totals(1, 1.05)))(0.02);
  assert.equal(cost.usd, 0.05);
  assert.match(costText(cost), /\$0\.0500, source: OpenRouter \(Claude Code counted \$0\.0200/);
});

test('without a reading there is no run, and never a made-up cost', async () => {
  await assert.rejects(openrouter(totals(new Error('OpenRouter said 401'))), /401/);
  const cost = await (await openrouter(totals(1, new Error('OpenRouter said 500'))))(0.02);
  assert.equal(cost.usd, null);
  assert.match(costText(cost), /cost: unknown, source: OpenRouter .*500/);
  await assert.rejects(readKey('key', async () => ({ ok: true, json: async () => ({ data: {} }) })), /did not report/);
});

test('other sign-ins name their source', async () => {
  assert.match(costText(await (await startCost('subscription'))(0.02)), /\$0\.0200, source: Claude Code's estimate/);
  assert.match(costText(await (await startCost('foundry'))(null)), /unknown, source: Claude Code's estimate/);
});

test('one run at a time uses the key', async () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'sparky-lock-')), file = path.join(folder, 'lock');
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)']);
  try {
    writeFileSync(file, String(other.pid));
    assert.throws(() => claimKey(file), /another agent run/);
    await new Promise((resolve) => { other.on('exit', resolve); other.kill(); });
    claimKey(file); // its owner is gone
    assert.equal(readFileSync(file, 'utf8'), String(process.pid));
    claimKey(file);
  } finally { other.kill(); rmSync(folder, { recursive: true, force: true }); }
});
