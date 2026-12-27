// Lets an agent work on a repository by Sparky's rules. Three containers, one after the other:
//   1. The agent works. It has no GitHub token, so all it can do is commit.
//   2. A fresh one looks at the commits and runs the checks. It has no token either.
//   3. Only then does Sparky use a token, to push, open the pull request and merge.
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { refusals, usage } from './agent-log.mjs';
import { readAuth, runClaude } from './claude.mjs';
import { docker, withContainer, withNode } from './docker.mjs';
import { github, need, withRepo } from './github-app.mjs';
import { newResults, usageOf, usageText } from './results.mjs';
import { approvalReasons, instructions, newAgentTests } from './rules.mjs';

const PROJECT = '/workspace/project', LOOK = '/tmp/look.git', MAX_BUNDLE = 100 * 1024 * 1024;
const INSTALL = 'if [ -f package-lock.json ]; then npm ci --ignore-scripts; fi';
const USE_TOKEN = [['git', 'config', '--global', 'credential.https://github.com.helper', '!gh auth git-credential'], {}];
const must = (r, what) => { if (r.code) throw new Error(`${what}: ${r.out.slice(-1500)}`); return r.out; };

async function copyOut(container, source, target) {
  must(await docker(['cp', `${container}:${source}`, target]), `could not copy ${source}`);
  const file = lstatSync(target); // an agent's container could offer a link to a file of ours
  if (!file.isFile() || file.size > MAX_BUNDLE) throw new Error(`${source} is not a file of a normal size`);
}

// Fetches the default branch into a file. The token stays out of every other container.
export async function fetchBase(repo, folder) {
  return withRepo(repo, async (gh) => {
    const { default_branch: branch } = need(await github(gh.token, `/repos/${repo}`), `reading ${repo}`);
    const file = path.join(folder, 'base.bundle');
    const commit = await withContainer({ network: true, minutes: 10, setup: [USE_TOKEN] }, async (exec, name) => {
      must(await exec(['git', 'clone', '-q', '--bare', '--single-branch', '-b', branch, `https://github.com/${repo}.git`, '/tmp/repo.git'], { env: { GH_TOKEN: gh.token } }), 'cloning');
      must(await exec(['git', 'bundle', 'create', '-q', '/tmp/base.bundle', `refs/heads/${branch}`], { dir: '/tmp/repo.git' }), 'packing the repository');
      await copyOut(name, '/tmp/base.bundle', file);
      return must(await exec(['git', 'rev-parse', `refs/heads/${branch}`], { dir: '/tmp/repo.git' }), 'reading the last commit').trim();
    });
    return { branch, commit, file, name: gh.name, email: gh.email };
  });
}

// Container 1. runAgent(exec, container, before) does the work. Returns the file with its
// commits, or null if there are none.
export async function doWork({ base, rules, minutes, port = 0, folder }, runAgent) {
  const setup = [[['node', '/opt/harness/managed-settings.mjs'], { root: true }], [['/opt/harness/setup-agent.sh', base.branch, base.name, base.email], {}]];
  return withContainer({ network: true, port, minutes: minutes + 5, big: true, copy: { '/tmp/base.bundle': base.file }, setup }, async (exec, container) => {
    const before = await withNode(exec, rules.node);
    must(await exec([...before, 'bash', '-c', INSTALL], { dir: PROJECT }), 'installing packages');
    const result = await runAgent(exec, container, before);
    const uncommitted = (await exec(['git', 'status', '--porcelain'], { dir: PROJECT })).out.trim();
    const count = await exec(['git', 'rev-list', '--count', `${base.commit}..HEAD`], { dir: PROJECT });
    if (count.code || count.out.trim() === '0') return { result, uncommitted, file: null };
    must(await exec(['git', 'bundle', 'create', '-q', '/tmp/work.bundle', `${base.commit}..HEAD`], { dir: PROJECT }), 'packing the work');
    const file = path.join(folder, 'work.bundle');
    await copyOut(container, '/tmp/work.bundle', file);
    return { result, uncommitted, file };
  });
}

function parseChanges(text) {
  const parts = text.split('\0').filter(Boolean), changes = [];
  for (let i = 0; i + 1 < parts.length; i += 2) changes.push({ status: parts[i][0], file: parts[i + 1] });
  return changes;
}

// Container 2. problems stop the work from being published. reasons leave merging to the user.
export async function checkWork({ base, file, rules, secrets = [] }) {
  const problems = [], results = [], provenTests = [];
  let log = '';
  const copy = { '/tmp/base.bundle': base.file, '/tmp/work.bundle': file };
  return withContainer({ network: true, minutes: 45, big: true, copy, setup: [] }, async (exec) => {
    // First what the commits say, while nothing from them has run yet.
    const commit = must(await exec(['/opt/harness/setup-look.sh', base.branch, base.commit]), 'reading the work').trim();
    const range = 'refs/heads/base..refs/heads/work', look = { dir: LOOK };
    const changes = parseChanges(must(await exec(['git', 'diff', '--name-status', '--no-renames', '-z', 'refs/heads/base', 'refs/heads/work'], look), 'listing the changes'));
    const subject = must(await exec(['git', 'log', '-1', '--format=%s', 'refs/heads/work'], look), 'reading the message').trim();
    const everything = must(await exec(['git', 'log', '-p', '--text', '--format=%an %ae %cn %ce%n%B', range], look), 'reading the commits');
    if (secrets.some((s) => everything.includes(s))) problems.push('the commits contain a key from this computer');
    const scan = await exec(['gitleaks', 'git', '.', `--log-opts=${range}`, '--no-banner', '--no-color', '--redact', '--ignore-gitleaks-allow', '--verbose'], look);
    log += `== secret scan\n${scan.out}\n`;
    if (scan.code) problems.push('the secret scan found something, or failed');
    const reasons = approvalReasons(changes, rules), summary = { commit, subject, changes, reasons, problems, results, provenTests };
    if (!changes.length) problems.push('the commits change nothing');
    if (problems.length) return { ...summary, log };

    // Then the checks, on a clean copy of the last commit.
    const run = async (command, dir, ...args) => {
      const r = await exec([...before, 'timeout', '900', 'bash', '-c', command, 'check', ...args], { dir });
      log += `== ${command} ${args.join(' ')} (in ${dir}, exit ${r.code})\n${r.out}\n`;
      return r.code === 0;
    };
    const before = await withNode(exec, rules.node);
    must(await exec(['git', 'clone', '-q', '-b', 'work', LOOK, PROJECT]), 'checking out the work');
    if (!await run(INSTALL, PROJECT)) problems.push('installing packages failed');
    else {
      for (const command of rules.checks) {
        const ok = await run(command, PROJECT);
        results.push({ command, ok });
        if (!ok) problems.push(`\`${command}\` failed`);
      }
      const added = newAgentTests(changes, rules);
      if (added.length) {
        const old = '/tmp/old', test = `${rules.agentTests.run} "$1"`;
        must(await exec(['git', 'worktree', 'add', '-q', '--detach', old, 'origin/base'], { dir: PROJECT }), 'checking out the old code');
        await exec(['bash', '-c', `[ ! -d node_modules ] || ln -s "$PWD/node_modules" ${old}/node_modules`], { dir: PROJECT });
        for (const name of added) must(await exec(['bash', '-c', 'mkdir -p "$(dirname "$2")" && cp -P "$1" "$2"', 'copy', name, `${old}/${name}`], { dir: PROJECT }), 'copying a new test');
        for (const name of added.filter((n) => !n.toLowerCase().endsWith('.md'))) {
          if (!await run(test, PROJECT, name)) problems.push(`the new test \`${name}\` fails`);
          else if (await run(test, old, name)) problems.push(`the new test \`${name}\` also passes without the change, so it doesn't test it`);
          else provenTests.push(name);
        }
      }
    }
    return { ...summary, log };
  });
}

// Text from an agent, for a pull request: nobody gets notified by a name in it.
const quiet = (text) => text.replaceAll('@', '@\u200b');

export function describe({ task, summary, work, moved }) {
  const reasons = [...work.reasons, ...(moved ? ['the default branch has changed since the agent started'] : [])];
  return { reasons, body: [
    `**Task:** ${quiet(task)}`, quiet(summary.trim()).slice(0, 6000),
    '---', '**Checked by Sparky**, in a fresh container:',
    [...work.results.map((r) => `- \`${r.command}\` passed`), ...work.provenTests.map((t) => `- the new test \`${t}\` passes, and fails without this change`), '- no secrets found'].join('\n'),
    reasons.length ? `**Waiting for your approval**, because:\n${reasons.map((r) => `- ${r}`).join('\n')}` : 'The rules for this project let Sparky merge this.',
  ].filter(Boolean).join('\n\n') };
}

// Container 3. Pushes exactly the commit that was checked.
async function publish({ repo, base, file, work, task, summary }) {
  return withRepo(repo, async (gh) => {
    const copy = { '/tmp/base.bundle': base.file, '/tmp/work.bundle': file };
    await withContainer({ network: true, minutes: 10, copy, setup: [USE_TOKEN] }, async (exec) => {
      const commit = must(await exec(['/opt/harness/setup-look.sh', base.branch, base.commit]), 'reading the work').trim();
      if (commit !== work.commit) throw new Error('the work is not what was checked');
      must(await exec(['git', 'push', '-q', `https://github.com/${repo}.git`, `${commit}:refs/heads/${gh.branch}`], { dir: LOOK, env: { GH_TOKEN: gh.token } }), 'pushing');
    });
    const api = (url, method, body) => github(gh.token, `/repos/${repo}${url}`, { method, body });
    const newest = async () => need(await api(`/git/ref/heads/${base.branch}`), 'reading the default branch').object.sha;
    const { reasons, body } = describe({ task, summary, work, moved: await newest() !== base.commit });
    const pr = need(await api('/pulls', 'POST', { title: quiet(work.subject).slice(0, 200), body, head: gh.branch, base: base.branch }), 'opening the pull request');
    const result = { number: pr.number, url: pr.html_url, state: 'open', reasons };
    if (reasons.length) return result;
    let answer;
    for (let attempt = 0; attempt < 5; attempt++) { // GitHub needs a moment to see whether it can be merged
      await new Promise((r) => setTimeout(r, 3000));
      if (await newest() !== base.commit) return { ...result, reasons: ['the default branch changed just now'] };
      answer = await api(`/pulls/${pr.number}/merge`, 'PUT', { sha: work.commit, merge_method: 'squash' });
      if (answer.status === 200) {
        await api(`/git/refs/heads/${gh.branch}`, 'DELETE');
        return { ...result, state: 'merged' };
      }
    }
    return { ...result, reasons: [`GitHub refused to merge: ${answer.status} ${answer.data?.message || ''}`] };
  });
}

export async function runByRules(repo, rules, task, opt) {
  const { env, secrets } = readAuth(opt.auth, opt.model), name = repo.replace('/', '-');
  const folder = mkdtempSync(path.join(tmpdir(), 'sparky-work-'));
  const results = newResults(process.argv.slice(2));
  const report = { repo, task, rules, pullRequests: [] };
  const say = (text) => console.log(`${name}: ${text}`);
  try {
    const base = await fetchBase(repo, folder);
    say(`the agent starts from ${base.commit.slice(0, 7)} on ${base.branch}, without access to GitHub`);
    const done = await doWork({ base, rules, minutes: opt.timeout, port: opt.watch ? 7681 : 0, folder }, (exec, container, before) =>
      runClaude(exec, container, name, task, opt, env, secrets, results, before, instructions(rules)));
    const { run, log, cost } = done.result, used = usage(log);
    Object.assign(report, { exit: run.code, cost, usage: usageOf(log), refusals: refusals(log), uncommitted: done.uncommitted });
    say(usageText(report.usage, cost));
    for (const x of report.refusals) say(`refused by ${x.by}: ${x.reason.slice(0, 160)}`);
    if (done.uncommitted) say(`not committed, so lost:\n${done.uncommitted}`);
    if (run.code) { say(`the agent stopped with exit ${run.code}, so nothing is published`); return 1; }
    if (!done.file) { say('the agent committed nothing'); return 1; }

    say('checking the work in a fresh container');
    const work = await checkWork({ base, file: done.file, rules, secrets });
    writeFileSync(path.join(results, `${name}.checks.txt`), work.log);
    Object.assign(report, { commit: work.commit, changes: work.changes, problems: work.problems, reasons: work.reasons });
    for (const { status, file } of work.changes) say(`${status} ${file}`);
    if (work.problems.length) { for (const p of work.problems) say(`NOT PUBLISHED: ${p}`); return 1; }

    const pr = await publish({ repo, base, file: done.file, work, task, summary: used.summary || '' });
    report.pullRequests.push(pr);
    say(`${pr.state}: ${pr.url}`);
    for (const r of pr.reasons) say(`waiting for you: ${r}`);
    return 0;
  } finally {
    writeFileSync(path.join(results, `${name}.json`), JSON.stringify(report, null, 2));
    rmSync(folder, { recursive: true, force: true });
    say(`logs: ${results}`);
  }
}

// What "access" shows for a project with rules. Calls no AI and changes nothing.
export async function showAccess(repo, rules) {
  const folder = mkdtempSync(path.join(tmpdir(), 'sparky-work-'));
  let bad = 0;
  const say = (ok, what) => { if (!ok) bad++; console.log(`${ok ? 'ok ' : 'BAD'}  ${what}`); };
  try {
    const base = await fetchBase(repo, folder);
    say(true, `Sparky can read ${repo} as ${base.name}`);
    await doWork({ base, rules, minutes: 5, folder }, async (exec) => {
      const sh = async (command) => (await exec(['bash', '-c', command], { dir: PROJECT })).code === 0;
      say(true, 'an agent gets a copy of the project, with its packages');
      say(!await sh('env | grep -qE "GH_TOKEN|GITHUB" || grep -rqsE "gh[a-z]_[A-Za-z0-9]{30}|PRIVATE KEY-----" ~ /tmp'), 'there is no GitHub token or key in its container');
      say(!await sh('git push origin HEAD') && !await sh('gh auth status'), 'it cannot push or use gh');
      say(!await sh('echo {} > /etc/claude-code/managed-settings.json') && !await sh('touch /settings/x'), 'it cannot change its settings or the release gate');
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
  console.log(`\nChecks: ${rules.checks.join(', ')}\nMerge: ${rules.merge}\n\nThe agent is told:\n${instructions(rules)}`);
  return bad ? 1 : 0;
}
