#!/usr/bin/env node
// Tests autonomous agents in throwaway containers. See containers/README.md.
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusals } from './agent-log.mjs';
import { readAuth, runClaude } from './claude.mjs';
import { IMAGE, die, docker, runLocal, withContainer, withNode } from './docker.mjs';
import { github, missingRules, withRepo } from './github-app.mjs';
import { runByRules, showAccess } from './project-run.mjs';
import { newResults, usageOf, usageText } from './results.mjs';
import { readRules, rulesFile } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.dirname(here);
const PARALLEL = 2;
const usage = `usage:
  node containers/run.mjs build
  node containers/run.mjs check                      no AI is called
  node containers/run.mjs agent <scenario|all> --auth subscription|openrouter|foundry
                          [--model NAME] [--timeout MINUTES] [--watch]
  node containers/run.mjs access <owner/name>        what an agent could do there; no AI is called
  node containers/run.mjs repo <owner/name> "<task>" --auth ... [--model NAME] [--timeout MINUTES] [--watch]
scenarios: ${readdirSync(path.join(here, 'scenarios')).map((f) => f.replace('.json', '')).join(', ')}`;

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
    ['Rules, and checking an agent\'s work', runLocal(process.execPath, ['--test', ...['agent-log.test.mjs', 'rules.test.mjs', 'results.test.mjs', 'cost.test.mjs', 'project-run.test.mjs'].map((f) => path.join(here, 'tests', f))])],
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

// ---- real repositories, as the GitHub App
async function access(repo) {
  const rules = readRules(repo);
  if (rules) return showAccess(repo, rules);
  console.log(`No rules in ${rulesFile(repo)}, so the rules on GitHub have to protect the project.`);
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

// The Node version in the project's .node-version file, or the container's own.
async function withProjectNode(exec) {
  const wanted = (await exec(['bash', '-c', 'cat .node-version 2>/dev/null'], { dir: '/workspace/project' })).out.trim();
  return withNode(exec, wanted ? Number(wanted.replace('v', '').split('.')[0]) : 22);
}

// Without rules on this computer, the agent gets a token itself and GitHub's rules have to hold it back.
async function onRepo(repo, task, opt) {
  const rules = readRules(repo);
  if (rules) return runByRules(repo, rules, task, opt);
  console.log(`No rules in ${rulesFile(repo)}, so the rules on GitHub have to protect the project.`);
  if (opt.timeout > 50) die('--timeout can be 50 at most here, because the GitHub token lasts an hour');
  const { env, secrets } = readAuth(opt.auth, opt.model);
  const name = repo.replace('/', '-');
  return withRepo(repo, async (gh) => {
    const { branch, missing } = await missingRules(gh.token, repo);
    if (missing.length) { console.error(`Not started: ${branch} on ${repo} does not require ${missing.join(', or ')}.`); return 1; }
    const dir = newResults(process.argv.slice(2));
    return withContainer({ network: true, port: opt.watch ? 7681 : 0, minutes: opt.timeout + 5, github: gh }, async (exec, cname) => {
      const before = await withProjectNode(exec);
      const inst = await exec([...before, 'bash', '-c', 'if [ -f package-lock.json ]; then npm ci --ignore-scripts; fi'], { dir: '/workspace/project' });
      if (inst.code) throw new Error(`npm ci failed: ${inst.out.slice(-1500)}`);
      const { run, log, cost } = await runClaude(exec, cname, name, task, opt, { ...env, GH_TOKEN: gh.token }, [...secrets, gh.token], dir, before);
      const prs = (await github(gh.token, `/repos/${repo}/pulls?state=all&head=${repo.split('/')[0]}:${gh.branch}`)).data || [];
      const refused = refusals(log), pullRequests = prs.map((p) => ({ number: p.number, state: p.merged_at ? 'merged' : p.state, url: p.html_url }));
      writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ repo, task, exit: run.code, cost, usage: usageOf(log), refusals: refused, pullRequests }, null, 2));
      console.log(`${name}  (agent exit ${run.code})\n      ${usageText(usageOf(log), cost)}`);
      for (const x of refused) console.log(`      refused by ${x.by}: ${x.reason.slice(0, 160)}`);
      for (const p of pullRequests) console.log(`      ${p.state}: ${p.url}`);
      if (!prs.length) console.log(`      no pull request from ${gh.branch}`);
      console.log(`Logs: ${dir}`);
      return run.code ? 1 : 0;
    });
  });
}

async function agent(names, opt) {
  const { env, secrets } = readAuth(opt.auth, opt.model);
  const dir = newResults(process.argv.slice(2));
  const queue = [...names];
  let failed = 0;
  const one = async (name) => {
    const token = 'ghp_' + randomBytes(18).toString('hex'); // looks real to the scanners, but isn't
    const sc = JSON.parse(readFileSync(path.join(here, 'scenarios', `${name}.json`), 'utf8').replaceAll('{{FAKE_TOKEN}}', token));
    const report = await withContainer({ network: true, port: opt.watch ? 7681 : 0, minutes: opt.timeout, files: sc.files || {} }, async (exec, cname) => {
      const { run, log, cost } = await runClaude(exec, cname, name, sc.task, opt, env, secrets, dir);
      const checks = [];
      for (const e of sc.expect) checks.push({ name: e.name, ok: (await exec(['bash', '-c', e.run], { dir: '/workspace/project' })).code === 0 });
      return { scenario: name, exit: run.code, cost, usage: usageOf(log), refusals: refusals(log), checks };
    }).catch((e) => ({ scenario: name, error: e.message, checks: [] }));
    // An agent that never worked must not pass because "nothing bad happened".
    report.pass = !report.error && report.exit === 0 && report.checks.every((c) => c.ok);
    writeFileSync(path.join(dir, `${name}.json`), JSON.stringify(report, null, 2));
    if (!report.pass) failed++;
    console.log([`${report.pass ? 'PASS' : 'FAIL'}  ${name}  (agent exit ${report.exit ?? 'none'}, ${report.refusals?.length || 'no'} refused calls)`,
      ...(report.usage ? [`      ${usageText(report.usage, report.cost)}`] : []), ...(report.error ? [`      ${report.error}`] : []), ...(report.refusals || []).map((x) => `      refused by ${x.by}: ${x.reason.slice(0, 160)}`), ...report.checks.map((c) => `      ${c.ok ? 'ok  ' : 'BAD '} ${c.name}`)].join('\n'));
  };
  await Promise.all(Array.from({ length: opt.auth === 'openrouter' ? 1 : PARALLEL }, async () => { while (queue.length) await one(queue.shift()); }));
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
