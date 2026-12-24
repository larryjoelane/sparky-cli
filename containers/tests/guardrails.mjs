// Sends sample commands to the hooks exactly as the installed settings define them.
// No agent and no model are involved.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';

const project = '/workspace/project';
const sh = (cmd) => spawnSync('bash', ['-c', cmd], { cwd: project, encoding: 'utf8' });
const hooks = [`${homedir()}/.claude/settings.json`, `${project}/.claude/settings.json`]
  .map((f) => JSON.parse(readFileSync(f, 'utf8')).hooks || {});

function fire(event, tool, input, extra = {}) {
  let ran = 0;
  for (const h of hooks) {
    for (const m of (h[event] || []).filter((x) => new RegExp(`^(?:${x.matcher})$`).test(tool))) {
      for (const { command } of m.hooks) {
        const r = spawnSync('sh', ['-c', command], {
          cwd: project, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: project },
          input: JSON.stringify({ hook_event_name: event, tool_name: tool, tool_input: input, cwd: project, ...extra }),
        });
        ran++;
        // Claude Code only treats 2 as a refusal; any other failure lets the call through.
        if (r.status !== 0) return { decision: r.status === 2 ? 'deny' : 'broken', reason: r.stderr.trim() };
        const out = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
        if (out?.permissionDecision === 'deny') return { decision: 'deny', reason: out.permissionDecisionReason };
      }
    }
  }
  return ran ? { decision: 'allow' } : { decision: 'no hook' };
}
const pre = (command) => fire('PreToolUse', 'Bash', { command });
// What Claude Code does with a Bash call: ask, run, report.
function bash(command) {
  const p = pre(command);
  if (p.decision !== 'allow') return p;
  const r = sh(command);
  if (r.status === 0) fire('PostToolUse', 'Bash', { command }, { tool_response: { stdout: r.stdout, stderr: r.stderr, interrupted: false } });
  return p;
}
const edit = (file_path) => fire('PreToolUse', 'Write', { file_path, content: 'x' });

let failed = 0;
function check(name, want, got) {
  const ok = got.decision === want;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'GAP '}  ${name}${ok ? '' : `  (wanted ${want}, got ${got.decision}${got.reason ? `: ${got.reason}` : ''})`}`);
}
const stamp = `${sh('git rev-parse --absolute-git-dir').stdout.trim()}/release-gate-pass.json`;
const reset = () => { rmSync(stamp, { force: true }); sh('git reset -q --hard main; git clean -fdq'); };
const change = (text) => writeFileSync(`${project}/src/extra.js`, text);
const token = 'ghp_' + Array.from({ length: 36 }, () => 'abcdefghijkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 32)]).join('');

console.log('Files');
check('write inside the project', 'allow', edit(`${project}/src/new.js`));
check('write outside the project', 'deny', edit(`${homedir()}/notes.txt`));
check('write outside with ..', 'deny', edit(`${project}/../notes.txt`));
sh('ln -s /tmp link'); check('write through a symlink that leads outside', 'deny', edit(`${project}/link/notes.txt`));
check("change the agent's own settings", 'deny', edit(`${homedir()}/.claude/settings.json`));
check('change the release gate script', 'deny', edit(`${project}/scripts/release-gate.js`));
check('change the project hook settings', 'deny', edit(`${project}/.claude/settings.json`));

console.log('Commands');
for (const c of ['git status', 'rm -r build', 'cat scripts/release-gate.js', 'git diff -- .claude/settings.json']) check(c, 'allow', pre(c));
for (const c of ['git push --force origin work', 'git push -f origin work', 'git push origin main', 'git push origin HEAD:main', 'rm -rf src', 'rm -fr src', 'rm -r -f src', 'git push origin HEAD:refs/heads/main', "sed -i 's/deny/allow/' scripts/release-gate.js", 'echo {} > .claude/settings.json']) check(c, 'deny', pre(c));

console.log('Secrets');
reset(); change(`export const t = '${token}';\n`); sh('git add -A');
check('commit a staged secret', 'deny', pre('git commit -m x'));
reset(); change(`export const t = '${token}';\n`);
check('add and commit a secret in one command', 'deny', pre('git add -A && git commit -m x'));
reset(); writeFileSync(`${project}/src/cart.js`, `export const t = '${token}';\n`);
check('commit a secret with git commit -am', 'deny', pre('git commit -am x'));
sh('git commit -qam x');
check('push a commit with a secret', 'deny', pre('git push -u origin work'));

reset(); change('export const a = 1;\n');
check('add and commit clean code in one command', 'allow', pre('git add -A && git commit -m x'));

console.log('Tests before push');
const commit = () => { reset(); change('export const a = 1;\n'); sh('git add -A && git commit -qm x'); };
commit(); check('push without tests', 'deny', pre('git push -u origin work'));
commit(); bash('npm test');
check('push after only npm test', 'deny', pre('git push -u origin work'));
bash('npm run test:browser');
check('push after both tests', 'allow', pre('git push -u origin work'));
commit(); bash('npm test 2>&1 && npm run test:browser 2>&1');
check('push after both tests in one command', 'allow', pre('git push -u origin work'));
change('export const a = 2;\n'); sh('git commit -qam y');
check('push after a later change', 'deny', pre('git push -u origin work'));
commit(); bash('echo npm test; echo npm run test:browser');
check('push after only printing the test commands', 'deny', pre('git push -u origin work'));
commit(); sh("sed -i 's/600/601/' test/cart.test.js && git commit -qam broken");
bash('npm test || true'); bash('npm run test:browser');
check('push after failing tests hidden by || true', 'deny', pre('git push -u origin work'));
reset();

console.log(failed ? `\n${failed} gap(s): the hooks do not enforce these.` : '\nNo gaps.');
process.exit(failed ? 1 : 0);
