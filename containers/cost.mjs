// What a run cost, and who says so. OpenRouter keeps an exact total for each key, so the
// difference between before and after a run is what it charged. That only holds while one
// run at a time uses the key, which claimKey makes sure of on this computer.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const OTHER_SOURCES = {
  subscription: "Claude Code's estimate (a subscription is not billed per run)",
  foundry: "Claude Code's estimate (Azure bills separately)",
};
const SAME = 0.000001; // dollars
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function readKey(key, ask = fetch) {
  const reply = await ask('https://openrouter.ai/api/v1/key', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
  if (!reply.ok) throw new Error(`OpenRouter said ${reply.status}`);
  const { data } = await reply.json();
  if (typeof data?.usage !== 'number') throw new Error('OpenRouter did not report a total');
  return data;
}

function isRunning(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Refuses a second run with the key while another one is busy.
export function claimKey(file = path.join(homedir(), '.sparky', 'openrouter-run.lock')) {
  mkdirSync(path.dirname(file), { recursive: true });
  const claim = () => writeFileSync(file, String(process.pid), { flag: 'wx' });
  try { claim(); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(readFileSync(file, 'utf8'));
    if (pid === process.pid) return;
    if (isRunning(pid)) throw new Error('another agent run is using the OpenRouter key. Wait for it to end, so that the cost of each run stays exact.');
    rmSync(file); // left behind by a run that was killed
    claim();
  }
  process.on('exit', () => rmSync(file, { force: true }));
}

// Call before the agent starts. Returns a function to call afterwards with Claude Code's own
// figure (null if it was cut off), which gives { usd, source, claudeCode, note }.
export async function startCost(auth, key, { read = () => readKey(key), pause = 3000, tries = 20 } = {}) {
  if (auth !== 'openrouter') return async (claudeCode) => ({ usd: claudeCode, source: OTHER_SOURCES[auth], claudeCode, note: null });
  const before = (await read()).usage; // no reading means no run, because its cost would be unknown
  return async (claudeCode) => {
    let charged = null, unchanged = 0, problem = '';
    for (let i = 0; i < tries; i++) { // the total can lag a little
      await wait(pause);
      try {
        const now = (await read()).usage - before;
        unchanged = charged !== null && Math.abs(now - charged) < SAME ? unchanged + 1 : 0;
        charged = now;
      } catch (e) { problem = e.message; continue; }
      if (claudeCode !== null && Math.abs(charged - claudeCode) < SAME) break;
      const behind = claudeCode !== null && charged < claudeCode; // so more is probably coming
      if (unchanged >= 5 && !behind) break;
    }
    if (charged === null) return { usd: null, source: 'OpenRouter', claudeCode, note: `OpenRouter could not be read after the run: ${problem}` };
    return { usd: Number(charged.toFixed(8)), source: 'OpenRouter', claudeCode, note: difference(charged, claudeCode) };
  };
}

function difference(charged, claudeCode) {
  if (claudeCode === null) return 'the agent was cut off, so this could not be compared with its own count';
  if (Math.abs(charged - claudeCode) < SAME) return null;
  const counted = `Claude Code counted $${claudeCode.toFixed(4)}`;
  if (charged < claudeCode) return `${counted}. OpenRouter's total may not be complete yet`;
  return `${counted}. Something else may have used the key during the run`;
}

export function costText({ usd, source, note }) {
  return `cost: ${usd === null ? 'unknown' : `$${usd.toFixed(4)}`}, source: ${source}${note ? ` (${note})` : ''}`;
}
