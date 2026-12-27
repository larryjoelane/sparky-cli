#!/usr/bin/env node
// Shows what agent runs used, from the logs in containers/results. See containers/README.md.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { usage } from './agent-log.mjs';
import { readKey } from './cost.mjs';
import { readEnv } from './env.mjs';

const results = path.join(path.dirname(fileURLToPath(import.meta.url)), 'results');
const help = `usage: node containers/usage.mjs [--last N] [--json] [--balance]
  --last N    only the N latest starts of the runner (one start can run several scenarios)
              Each cost has its source: OpenRouter's own total, or Claude Code's estimate
  --json      print JSON instead of a table
  --balance   also ask OpenRouter what your key has spent`;

function readReport(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

function outcome(report, run) {
  if (report.pullRequests) return report.pullRequests.map((pr) => `${pr.state} #${pr.number}`).join(', ') || 'no pull request';
  if (report.pass === undefined) return run.finished ? 'finished' : 'cut off';
  return report.pass ? 'pass' : 'fail';
}

function readRuns(last) {
  if (!existsSync(results)) return [];
  const starts = readdirSync(results).sort().slice(-last), runs = [];
  for (const start of starts) {
    for (const file of readdirSync(path.join(results, start)).filter((name) => name.endsWith('.log'))) {
      const name = file.slice(0, -'.log'.length), run = usage(readFileSync(path.join(results, start, file), 'utf8'));
      const report = readReport(path.join(results, start, `${name}.json`));
      // Runs from before Sparky asked OpenRouter only have Claude Code's figure.
      const { usd: cost, source, note = null } = report.cost || { usd: run.cost, source: "Claude Code's estimate" };
      runs.push({ start, name, outcome: outcome(report, run), ...run, cost, source, note });
    }
  }
  return runs;
}

const count = (n) => (n === null ? '?' : n.toLocaleString('en-US'));
const dollars = (n) => (n === null ? '?' : `$${n.toFixed(4)}`);

function printTable(runs) {
  const rows = [['started (UTC)', 'run', 'outcome', 'model', 'min', 'input', 'cache read', 'cache write', 'output', 'cost', 'source', 'refused']];
  for (const r of runs) {
    rows.push([r.start.slice(0, 16), r.name, r.outcome, r.models.join('+') || '?', r.minutes === null ? '?' : r.minutes.toFixed(1),
      count(r.input), count(r.cacheRead), count(r.cacheWrite), count(r.output), dollars(r.cost), r.source.split(' (')[0], String(r.refused)]);
  }
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  for (const row of rows) console.log(row.map((cell, i) => (i < 4 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  '));
  const known = runs.filter((r) => r.cost !== null), unknown = runs.length - known.length;
  console.log(`\n${runs.length} runs, ${dollars(known.reduce((sum, r) => sum + r.cost, 0))} in total${unknown ? `, without ${unknown} that did not report a cost` : ''}.`);
  for (const r of runs) if (r.note) console.log(`${r.start.slice(0, 16)} ${r.name}: ${r.note}.`);
}

async function balance() {
  const key = readEnv().OPENROUTER_API_KEY;
  if (!key) throw new Error('--balance needs OPENROUTER_API_KEY in the environment or in containers/.env');
  const { usage: spent, usage_daily: today, limit, limit_remaining: left } = await readKey(key);
  return { spent, today, limit, left };
}

const options = { last: Infinity };
const args = process.argv.slice(2);
while (args.length) {
  const arg = args.shift();
  if (arg === '--json') options.json = true;
  else if (arg === '--balance') options.balance = true;
  else if (arg === '--last' && Number.isInteger(Number(args[0])) && Number(args[0]) > 0) options.last = Number(args.shift());
  else { console.error(help); process.exit(2); }
}
try {
  const runs = readRuns(options.last), key = options.balance ? await balance() : undefined;
  if (options.json) console.log(JSON.stringify({ runs, openrouter: key }, null, 2));
  else {
    if (runs.length) printTable(runs); else console.log('No runs yet.');
    if (key) console.log(`OpenRouter key: ${dollars(key.today)} today (UTC), ${dollars(key.spent)} in total, ${key.limit === null ? 'no limit' : `${dollars(key.left)} left of ${dollars(key.limit)}`}.`);
  }
} catch (e) { console.error(e.message); process.exitCode = 1; }
