// Runs Claude Code under Sparky in a container.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { usage } from './agent-log.mjs';
import { claimKey, startCost } from './cost.mjs';
import { die, docker } from './docker.mjs';
import { readEnv } from './env.mjs';

// Signing in to a model. Values come from the environment or containers/.env, and are only given to the agent process.
const AUTH = {
  subscription: { need: ['CLAUDE_CODE_OAUTH_TOKEN'], make: (v) => ({ CLAUDE_CODE_OAUTH_TOKEN: v.CLAUDE_CODE_OAUTH_TOKEN }) },
  openrouter: {
    need: ['OPENROUTER_API_KEY'],
    make: (v) => ({ ANTHROPIC_BASE_URL: 'https://openrouter.ai/api', ANTHROPIC_AUTH_TOKEN: v.OPENROUTER_API_KEY, ANTHROPIC_API_KEY: '' }),
  },
  foundry: {
    need: ['ANTHROPIC_FOUNDRY_RESOURCE', 'ANTHROPIC_FOUNDRY_API_KEY'], model: true,
    make: (v) => ({ CLAUDE_CODE_USE_FOUNDRY: '1', ANTHROPIC_FOUNDRY_RESOURCE: v.ANTHROPIC_FOUNDRY_RESOURCE, ANTHROPIC_FOUNDRY_API_KEY: v.ANTHROPIC_FOUNDRY_API_KEY }),
  },
};
const SECRETS = ['CLAUDE_CODE_OAUTH_TOKEN', 'OPENROUTER_API_KEY', 'ANTHROPIC_FOUNDRY_API_KEY'];

export function readAuth(kind, model) {
  const auth = AUTH[kind] || die(`--auth must be one of: ${Object.keys(AUTH).join(', ')}`);
  const v = readEnv();
  const missing = auth.need.filter((n) => !v[n]);
  if (missing.length) die(`--auth ${kind} needs ${missing.join(' and ')} in the environment or in containers/.env`);
  if (auth.model && !model) die(`--auth ${kind} needs --model with the name of your deployment`);
  if (kind === 'openrouter') try { claimKey(); } catch (e) { die(e.message); }
  const env = auth.make(v);
  // Auto mode has a second model review commands. Its default may not exist on Foundry or OpenRouter.
  if (model && kind !== 'subscription') env.CLAUDE_CODE_AUTO_MODE_MODEL = model;
  return { env, secrets: SECRETS.map((n) => v[n]).filter(Boolean) };
}

// Runs Claude Code under Sparky in a prepared container, and saves its log without the secrets.
export async function runClaude(exec, cname, name, task, opt, env, secrets, dir, before = [], told = '') {
  let hostPort = '';
  if (opt.watch) hostPort = (await docker(['port', cname, '7681/tcp'])).out.trim().split(':').pop();
  const onErr = (s) => { const m = s.match(/\?t=(\w+)/); if (m) console.log(`${name}: watch at http://localhost:${hostPort}/?t=${m[1]}`); };
  const finishCost = await startCost(opt.auth, env.ANTHROPIC_AUTH_TOKEN);
  const run = await exec([...before, 'sparky', 'run', '-timeout', `${opt.timeout}m`, '-log', '/tmp/agent.log', ...(opt.watch ? ['-listen', '0.0.0.0:7681'] : []), '--',
    'claude', '-p', task, '--permission-mode', 'auto', '--output-format', 'stream-json', '--verbose', ...(opt.model ? ['--model', opt.model] : []), ...(told ? ['--append-system-prompt', told] : [])],
  { env, dir: '/workspace/project', onErr });
  let log = (await exec(['cat', '/tmp/agent.log'])).out;
  for (const s of secrets) log = log.replaceAll(s, '[removed]');
  writeFileSync(path.join(dir, `${name}.log`), log);
  return { run, log, cost: await finishCost(usage(log).cost) };
}
