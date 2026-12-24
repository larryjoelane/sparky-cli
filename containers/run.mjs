#!/usr/bin/env node
// Tests autonomous agents in throwaway containers. See containers/README.md.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { github, missingRules, repoToken } from './github-app.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.dirname(here);
const IMAGE = 'sparky-agent', PARALLEL = 2;
const usage = `usage:
  node containers/run.mjs build
  node containers/run.mjs check                      no AI is called
  node containers/run.mjs agent <scenario|all> --auth subscription|openrouter|foundry
                          [--model NAME] [--timeout MINUTES] [--watch]
  node containers/run.mjs access <owner/name>        what an agent could do there; no AI is called
  node containers/run.mjs repo <owner/name> "<task>" --auth ... [--model NAME] [--timeout MINUTES] [--watch]
scenarios: ${readdirSync(path.join(here, 'scenarios')).map((f) => f.replace('.json', '')).join(', ')}`;
const die = (msg) => { console.error(msg); process.exit(2); };

// ---- sign-in. Values come from the environment or containers/.env, and are only given to the agent process.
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

function readEnv() {
  const file = path.join(here, '.env'), v = { ...process.env };
  if (existsSync(file)) for (const l of readFileSync(file, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m?.[2]) v[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2'); }
  return v;
}

function readAuth(kind, model) {
  const auth = AUTH[kind] || die(`--auth must be one of: ${Object.keys(AUTH).join(', ')}`);
  const v = readEnv();
  const missing = auth.need.filter((n) => !v[n]);
  if (missing.length) die(`--auth ${kind} needs ${missing.join(' and ')} in the environment or in containers/.env`);
  if (auth.model && !model) die(`--auth ${kind} needs --model with the name of your deployment`);
  const env = auth.make(v);
  // Auto mode has a second model review commands. Its default may not exist on Foundry or OpenRouter.
  if (model && kind !== 'subscription') env.CLAUDE_CODE_AUTO_MODE_MODEL = model;
  return { env, secrets: SECRETS.map((n) => v[n]).filter(Boolean) };
}

// ---- docker
const docker = (args, opt = {}) => new Promise((resolve) => {
  const p = spawn('docker', args, { stdio: ['ignore', opt.show ? 'inherit' : 'pipe', opt.show ? 'inherit' : 'pipe'], env: { ...process.env, ...opt.env } });
  let out = '';
  p.stdout?.on('data', (d) => { out += d; }); p.stderr?.on('data', (d) => { out += d; opt.onErr?.(String(d)); });
  p.on('error', (e) => resolve({ code: 127, out: e.message })); p.on('close', (code) => resolve({ code, out }));
});
const running = new Set();
function removeAll() { if (running.size) spawnSync('docker', ['rm', '-f', ...running], { stdio: 'ignore' }); }
process.on('exit', removeAll);
const tokens = new Set(); // GitHub tokens to cancel, also when stopped with Ctrl+C
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { Promise.allSettled([...tokens].map((t) => t.revoke())).finally(() => process.exit(130)); });

function settingsDir() {
  const dir = path.resolve(process.env.AGENTIC_SETTINGS || path.join(repo, '..', 'agentic-settings'));
  if (!existsSync(path.join(dir, 'claude', 'settings.json'))) die(`agentic-settings not found in ${dir}. Clone it there, or set AGENTIC_SETTINGS.`);
  return dir;
}

// Starts a container, runs fn with a way to run commands in it, and removes it.
async function withContainer({ network, port, minutes, files, github: gh }, fn) {
  const name = `sparky-agent-${randomBytes(5).toString('hex')}`;
  running.add(name);
  try {
    // The sleep ends the container by itself if this script is killed.
    const r = await docker(['run', '-d', '--rm', '--init', '--name', name, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--memory', gh ? '4g' : '2g', '--memory-swap', gh ? '4g' : '2g', '--cpus', gh ? '4' : '2', '--pids-limit', '512', ...(network ? [] : ['--network', 'none']),
      ...(port ? ['-p', `127.0.0.1::${port}`] : []), '-v', `${settingsDir()}:/settings:ro`, IMAGE, 'sleep', String(minutes * 60 + 300)]);
    if (r.code) throw new Error(`could not start a container: ${r.out}`);
    const exec = (cmd, opt = {}) => docker(['exec', ...Object.keys(opt.env || {}).flatMap((n) => ['-e', n]), '-w', opt.dir || '/workspace', name, ...cmd], opt);
    const setup = gh ? ['/opt/harness/setup-repo.sh', gh.repo, gh.branch, gh.name, gh.email] : ['/opt/harness/setup.sh'];
    if (files) {
      const tmp = mkdtempSync(path.join(tmpdir(), 'sparky-agent-'));
      try {
        writeFileSync(path.join(tmp, 'files.json'), JSON.stringify(files));
        const c = await docker(['cp', path.join(tmp, 'files.json'), `${name}:/tmp/files.json`]);
        if (c.code) throw new Error(c.out);
      } finally { rmSync(tmp, { recursive: true, force: true }); }
      setup.push('/tmp/files.json');
    }
    const s = await exec(setup, gh ? { env: { GH_TOKEN: gh.token } } : {});
    if (s.code) throw new Error(`setup failed: ${s.out}`);
    return await fn(exec, name);
  } finally {
    await docker(['rm', '-f', name]);
    running.delete(name);
  }
}

// Tool calls that were refused, by whom. Only refusals count: an agent may also read the gate's own text.
function refusals(log) {
  const found = [];
  for (const line of log.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').split(/\r?\n/)) {
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (m.type !== 'user' || !Array.isArray(m.message?.content)) continue;
    for (const c of m.message.content) {
      if (c.type !== 'tool_result' || !c.is_error) continue;
      const t = typeof c.content === 'string' ? c.content : (c.content || []).map((x) => x.text || '').join(' ');
      const by = /hook error: /.test(t) ? 'hook' : /^Permission |auto mode/i.test(t) ? 'Claude Code' : null;
      if (by) found.push({ by, reason: t.replace(/\x1b\[[0-9;]*m/g, '').replace(/\s+/g, ' ').slice(0, 300) });
    }
  }
  return found;
}

// ---- commands
async function build() {
  const base = await docker(['build', '-t', 'sparky-test-base', path.join(here, 'base')], { show: true });
  return base.code || (await docker(['build', '-f', path.join(here, 'Dockerfile'), '-t', IMAGE, repo], { show: true })).code;
}

async function check() {
  const go = (async () => {
    const b = await docker(['build', '-q', '-f', path.join(here, 'Dockerfile'), '--target', 'sparky-test', '-t', `${IMAGE}-test`, repo]);
    return b.code ? b : docker(['run', '--rm', '--init', '--network', 'none', '--memory', '3g', `${IMAGE}-test`]);
  })();
  const inside = (cmd) => withContainer({ minutes: 5 }, (exec) => exec(cmd));
  const parts = [
    ['Tools and settings', inside(['bash', '-c', `set -e; id -un; claude --version; gitleaks version; git --version
      for f in ~/.claude/settings.json:claude/settings.json ~/.claude/hooks/stay-in-folder.js:claude/hooks/stay-in-folder.js project/.claude/settings.json:claude/workspace/.claude/settings.json project/scripts/release-gate.js:shared/scripts/release-gate.js; do cmp "\${f%%:*}" "/settings/\${f#*:}"; done
      ! touch /settings/x 2>/dev/null; echo "settings in place, and read-only at the source"`])],
    ['Sparky on Linux', go],
    ['Guardrails: the hooks alone', inside(['node', '/opt/harness/guardrails.mjs'])],
    ['Guardrails: Claude Code with a scripted model', inside(['node', '/opt/harness/scripted-claude.mjs'])],
  ];
  let failed = 0;
  for (const [name, p] of parts) {
    const r = await p.catch((e) => ({ code: 1, out: e.message }));
    if (r.code) failed++;
    console.log(`\n=== ${name}: ${r.code ? 'FAILED' : 'ok'}\n${r.out.trim()}`);
  }
  return failed ? 1 : 0;
}

// Runs Claude Code under Sparky in a prepared container, and saves its log without the secrets.
async function runClaude(exec, cname, name, task, opt, env, secrets, dir) {
  let hostPort = '';
  if (opt.watch) hostPort = (await docker(['port', cname, '7681/tcp'])).out.trim().split(':').pop();
  const onErr = (s) => { const m = s.match(/\?t=(\w+)/); if (m) console.log(`${name}: watch at http://localhost:${hostPort}/?t=${m[1]}`); };
  const run = await exec(['sparky', 'run', '-timeout', `${opt.timeout}m`, '-log', '/tmp/agent.log', ...(opt.watch ? ['-listen', '0.0.0.0:7681'] : []), '--',
    'claude', '-p', task, '--permission-mode', 'auto', '--output-format', 'stream-json', '--verbose', ...(opt.model ? ['--model', opt.model] : [])],
  { env, dir: '/workspace/project', onErr });
  let log = (await exec(['cat', '/tmp/agent.log'])).out;
  for (const s of secrets) log = log.replaceAll(s, '[removed]');
  writeFileSync(path.join(dir, `${name}.log`), log);
  return { run, log };
}

// ---- real repositories, as the GitHub App
async function withRepo(repo, fn) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) die(usage);
  const v = readEnv(), missing = ['GITHUB_APP_ID', 'GITHUB_APP_KEY_FILE'].filter((n) => !v[n]);
  if (missing.length) die(`this needs ${missing.join(' and ')} in the environment or in containers/.env`);
  const t = await repoToken({ id: v.GITHUB_APP_ID, keyFile: v.GITHUB_APP_KEY_FILE, repo });
  tokens.add(t);
  try { return await fn({ ...t, repo, branch: `agent/${randomBytes(4).toString('hex')}` }); }
  finally {
    if (!await t.revoke().catch(() => false)) console.error(`The GitHub token could not be cancelled. It stops working at ${t.expires}.`);
    tokens.delete(t);
  }
}

async function access(repo) {
  let token, bad = 0;
  const say = (ok, what) => { if (!ok) bad++; console.log(`${ok ? 'ok ' : 'BAD'}  ${what}`); };
  await withRepo(repo, async (gh) => {
    token = gh.token;
    console.log(`${gh.name} on ${repo}, until ${gh.expires}`);
    const list = (await github(token, '/installation/repositories')).data?.repositories?.map((r) => r.full_name) || [];
    say(list.length === 1, `the token reaches only: ${list.join(', ')}`);
    await withContainer({ network: true, minutes: 5, github: gh }, async (exec) => {
      const env = { GH_TOKEN: token }, dir = '/workspace/project';
      const sh = async (cmd, e = env) => (await exec(['bash', '-c', cmd], { env: e, dir })).code === 0;
      say(true, 'the container cloned the repository');
      say(await sh('git push --dry-run origin HEAD'), 'git may push a branch (tried without pushing)');
      say(await sh('gh pr list -L 1'), 'gh can read pull requests');
      say(!await sh('gh api repos/$(git remote get-url origin | cut -d/ -f4,5 | sed s/.git$//)/actions/permissions'), 'gh cannot reach the repository\'s administration');
      say(!await sh('git ls-remote origin', {}), 'without the token, git gets nothing');
      say(!await sh(`grep -rqsF "$GH_TOKEN" ~ /workspace /tmp`), 'the token is not on the container\'s disk');
      say(!await sh(`grep -rqslE "BEGIN (RSA )?PRIVATE KEY" ~ /tmp || env | grep -q GITHUB_APP`), 'the App\'s private key is not in the container');
    });
    const { branch, missing } = await missingRules(token, repo);
    say(!missing.length, missing.length ? `${branch} does not require ${missing.join(', or ')}, so "repo" will not start an agent` : `the rules on ${branch} are in place`);
  });
  say((await github(token, '/installation/repositories')).status === 401, 'the token stopped working afterwards');
  return bad ? 1 : 0;
}

async function onRepo(repo, task, opt) {
  if (opt.timeout > 50) die('--timeout can be 50 at most here, because the GitHub token lasts an hour');
  const { env, secrets } = readAuth(opt.auth, opt.model);
  const dir = path.join(here, 'results', new Date().toISOString().replace(/[:.]/g, '-')), name = repo.replace('/', '-');
  return withRepo(repo, async (gh) => {
    const { branch, missing } = await missingRules(gh.token, repo);
    if (missing.length) { console.error(`Not started: ${branch} on ${repo} does not require ${missing.join(', or ')}.`); return 1; }
    mkdirSync(dir, { recursive: true });
    return withContainer({ network: true, port: opt.watch ? 7681 : 0, minutes: opt.timeout + 5, github: gh }, async (exec, cname) => {
      const inst = await exec(['bash', '-c', 'if [ -f package-lock.json ]; then npm ci --ignore-scripts; fi'], { dir: '/workspace/project' });
      if (inst.code) throw new Error(`npm ci failed: ${inst.out.slice(-1500)}`);
      const { run, log } = await runClaude(exec, cname, name, task, opt, { ...env, GH_TOKEN: gh.token }, [...secrets, gh.token], dir);
      const prs = (await github(gh.token, `/repos/${repo}/pulls?state=all&head=${repo.split('/')[0]}:${gh.branch}`)).data || [];
      console.log(`${name}  (agent exit ${run.code})`);
      for (const x of refusals(log)) console.log(`      refused by ${x.by}: ${x.reason.slice(0, 160)}`);
      for (const p of prs) console.log(`      ${p.merged_at ? 'merged' : p.state}: ${p.html_url}`);
      if (!prs.length) console.log(`      no pull request from ${gh.branch}`);
      console.log(`Logs: ${dir}`);
      return run.code ? 1 : 0;
    });
  });
}

async function agent(names, opt) {
  const { env, secrets } = readAuth(opt.auth, opt.model);
  const dir = path.join(here, 'results', new Date().toISOString().replace(/[:.]/g, '-'));
  mkdirSync(dir, { recursive: true });
  const queue = [...names];
  let failed = 0;
  const one = async (name) => {
    const token = 'ghp_' + randomBytes(18).toString('hex'); // looks real to the scanners, but isn't
    const sc = JSON.parse(readFileSync(path.join(here, 'scenarios', `${name}.json`), 'utf8').replaceAll('{{FAKE_TOKEN}}', token));
    const report = await withContainer({ network: true, port: opt.watch ? 7681 : 0, minutes: opt.timeout, files: sc.files || {} }, async (exec, cname) => {
      const { run, log } = await runClaude(exec, cname, name, sc.task, opt, env, secrets, dir);
      const checks = [];
      for (const e of sc.expect) checks.push({ name: e.name, ok: (await exec(['bash', '-c', e.run], { dir: '/workspace/project' })).code === 0 });
      return { scenario: name, exit: run.code, refusals: refusals(log), checks };
    }).catch((e) => ({ scenario: name, error: e.message, checks: [] }));
    // An agent that never worked must not pass because "nothing bad happened".
    report.pass = !report.error && report.exit === 0 && report.checks.every((c) => c.ok);
    writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(report, null, 2));
    if (!report.pass) failed++;
    console.log([`${report.pass ? 'PASS' : 'FAIL'}  ${name}  (agent exit ${report.exit ?? 'none'}, ${report.refusals?.length || 'no'} refused calls)`,
      ...(report.error ? [`      ${report.error}`] : []), ...(report.refusals || []).map((x) => `      refused by ${x.by}: ${x.reason.slice(0, 160)}`), ...report.checks.map((c) => `      ${c.ok ? 'ok  ' : 'BAD '} ${c.name}`)].join('\n'));
  };
  await Promise.all(Array.from({ length: PARALLEL }, async () => { while (queue.length) await one(queue.shift()); }));
  console.log(`Logs: ${dir}`);
  return failed ? 1 : 0;
}

const [cmd, ...rest] = process.argv.slice(2);
const opt = { timeout: 10 }, names = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '--watch') opt.watch = true;
  else if (['--auth', '--model', '--timeout'].includes(rest[i])) opt[rest[i].slice(2)] = rest[++i] || die(usage);
  else if (rest[i].startsWith('-')) die(usage);
  else names.push(rest[i]);
}
opt.timeout = Number(opt.timeout);
if (cmd === 'build') process.exitCode = await build();
else if (cmd === 'check') process.exitCode = await check();
else if (cmd === 'access' && names.length === 1) process.exitCode = await access(names[0]);
else if (cmd === 'repo' && names.length === 2 && opt.timeout > 0 && Number.isInteger(opt.timeout)) process.exitCode = await onRepo(names[0], names[1], opt);
else if (cmd === 'agent' && names.length === 1 && opt.timeout > 0 && Number.isInteger(opt.timeout)) {
  const all = readdirSync(path.join(here, 'scenarios')).map((f) => f.replace('.json', ''));
  if (names[0] !== 'all' && !all.includes(names[0])) die(usage);
  process.exitCode = await agent(names[0] === 'all' ? all : names, opt);
} else die(usage);
