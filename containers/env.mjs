// Settings from the environment and containers/.env. A blank line in .env counts as not set.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '.env');

function withoutQuotes(text) {
  const quoted = text.length > 1 && (text[0] === '"' || text[0] === "'") && text.at(-1) === text[0];
  return quoted ? text.slice(1, -1) : text;
}

export function readEnv() {
  const values = { ...process.env };
  if (!existsSync(file)) return values;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const at = line.indexOf('='), name = line.slice(0, at).trim();
    if (at < 1 || name.startsWith('#')) continue;
    const value = withoutQuotes(line.slice(at + 1).trim());
    if (value) values[name] = value;
  }
  return values;
}
