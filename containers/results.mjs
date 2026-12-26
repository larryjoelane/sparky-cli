// What is kept of every run, in containers/results, which git ignores.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { usage } from './agent-log.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function isPlain(arg) {
  return arg !== '' && [...arg].every((c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || './_-'.includes(c));
}

// The command that starts the same run again, for this computer's shell.
export function commandText(args, platform = process.platform) {
  const windows = platform === 'win32';
  const quoted = args.map((arg) => (isPlain(arg) ? arg : `'${arg.replaceAll("'", windows ? "''" : "'\\''")}'`));
  return [windows ? '.\\containers\\run.ps1' : './containers/run.sh', ...quoted].join(' ');
}

// Makes the folder for a new run, and saves its command there.
export function newResults(args) {
  const folder = path.join(here, 'results', new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-'));
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, 'command.txt'), `${commandText(args)}\n`);
  return folder;
}

// Tokens and cost of a run, for its report. Without the agent's own text.
export function usageOf(log) {
  const { summary, refused, ...used } = usage(log);
  return used;
}

export function usageText(used) {
  if (used.cost === null) return 'cost unknown, because the agent was cut off before it reported one';
  const n = (count) => count.toLocaleString('en-US');
  return `$${used.cost.toFixed(4)} for ${used.minutes.toFixed(1)} minutes of ${used.models.join(' + ')}; tokens: ${n(used.input)} input, ${n(used.cacheRead)} cache read, ${n(used.cacheWrite)} cache write, ${n(used.output)} output`;
}
