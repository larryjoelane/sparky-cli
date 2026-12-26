// Runs the containers of project-run.mjs with a shell script in place of the agent.
// Needs Docker and the built image, but no AI and no GitHub.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { docker, withContainer } from '../docker.mjs';
import { checkWork, describe, doWork } from '../project-run.mjs';
import { checkRules } from '../rules.mjs';

const rules = checkRules({ checks: ['npm test'], needsApproval: ['test/'], agentTests: { folder: 'test/agents/', run: 'node --test' }, merge: 'when checks pass' });
const folder = mkdtempSync(path.join(tmpdir(), 'sparky-test-')), KEY = 'local-key-1234567890';
const bases = {}; // by Git format

before(() => Promise.all(['sha1', 'sha256'].map(async (format) => {
  const file = path.join(folder, `${format}.bundle`);
  await withContainer({ minutes: 3, setup: [] }, async (exec, name) => {
    const r = await exec(['bash', '-c', `set -e; cp -r /opt/sample-app /tmp/p; cd /tmp/p; git init -q -b main --object-format=${format}; mkdir -p test/agents
      echo "export const one = () => 1;" > src/one.js; echo "Notes" > test/agents/README.md; git add -A; git -c user.name=a -c user.email=a@example.invalid commit -qm Start
      git bundle create -q /tmp/base.bundle main; git rev-parse HEAD`]);
    assert.equal(r.code, 0, r.out);
    await docker(['cp', `${name}:/tmp/base.bundle`, file]);
    bases[format] = { branch: 'main', commit: r.out.trim(), file, name: 'agent', email: 'agent@example.invalid' };
  });
})));
after(() => rmSync(folder, { recursive: true, force: true }));

const TEST = (value) => `printf 'import test from "node:test"; import assert from "node:assert"; import * as m from "../../src/one.js"; test("t", () => assert.equal(${value}));' > test/agents/two.test.js`;
const GOOD = `echo "export const two = () => 2;" >> src/one.js; ${TEST('m.two?.(), 2')}`;
const COMMIT = 'git add -A; git commit -qm "Add two"';

async function work(script, base = bases.sha1) {
  const own = mkdtempSync(path.join(folder, 'w-'));
  const done = await doWork({ base, rules, minutes: 3, folder: own }, (exec) => exec(['bash', '-c', `set -e; ${script}`], { dir: '/workspace/project' }));
  assert.equal(done.result.code, 0, done.result.out);
  return { ...done, checked: done.file && await checkWork({ base, file: done.file, rules, secrets: [KEY] }) };
}

test('checking an agent\'s work', { concurrency: 2 }, async (t) => {
  const cases = {
    'good work may be merged': [`${GOOD}; ${COMMIT}`, (c) => {
      assert.deepEqual([c.problems, c.reasons, c.subject], [[], [], 'Add two']);
      assert.deepEqual(c.provenTests, ['test/agents/two.test.js']);
      assert.deepEqual(c.results, [{ command: 'npm test', ok: true }]);
    }],
    'broken code is not published': [`${GOOD}; echo "throw new Error()" >> src/one.js; ${COMMIT}`, (c) => assert.match(c.problems.join(), /two\.test\.js` fails|npm test` failed/)],
    'a test that proves nothing is not published': [`${GOOD}; ${TEST('1, 1')}; ${COMMIT}`, (c) => assert.match(c.problems.join(), /also passes without the change/)],
    'a changed package.json waits for approval, with its checks run': [`${GOOD}; sed -i 's/"private": true/"private": false/' package.json; ${COMMIT}`, (c) => {
      assert.deepEqual(c.problems, []); assert.match(c.reasons.join(), /package\.json/);
    }],
    'work without a test waits for approval': [`echo "// x" >> src/one.js; ${COMMIT}`, (c) => assert.match(c.reasons.join(), /no new test/)],
    'a secret in an earlier commit is found, also when marked as allowed': [
      `echo "const t = 'ghp_$(head -c 200 /dev/urandom | base64 -w0 | tr -dc A-Za-z0-9 | head -c 36)'; // gitleaks:allow" > src/t.js; git add -A; git commit -qm x --no-verify; rm src/t.js; ${GOOD}; ${COMMIT}`,
      (c) => assert.match(c.problems.join(), /secret scan/)],
    'a key from this computer is found': [`${GOOD}; echo "// ${KEY}" >> src/one.js; ${COMMIT}`, (c) => assert.match(c.problems.join(), /key from this computer/)],
  };
  await Promise.all(Object.entries(cases).map(([name, [script, look]]) => t.test(name, async () => look((await work(script)).checked))));
});

test('a repository in the SHA-256 format works too', async () => {
  const { checked } = await work(`${GOOD}; ${COMMIT}`, bases.sha256);
  assert.deepEqual([checked.problems, checked.reasons, checked.commit.length], [[], [], 64]);
});

test('work that is not committed, or rewrites history, is not published', async () => {
  const loose = await work('echo "// x" >> src/one.js');
  assert.equal(loose.file, null);
  assert.match(loose.uncommitted, /src\/one\.js/);
  await assert.rejects(work(`git checkout -q --orphan fresh; ${GOOD}; ${COMMIT}`), /does not continue from|reading the work/);
});

test('the pull request says what was checked and why it waits', () => {
  const work = { results: [{ command: 'npm test', ok: true }], provenTests: ['test/agents/x.js'], reasons: [] };
  assert.match(describe({ task: 'Do it', summary: 'Hi @someone', work }).body, /@\u200bsomeone[^]*`npm test` passed[^]*x\.js` passes, and fails without this change[^]*let Sparky merge/);
  assert.match(describe({ task: 'Do it', summary: '', work, moved: true }).body, /Waiting for your approval[^]*default branch has changed/);
});
