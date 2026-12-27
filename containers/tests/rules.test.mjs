import assert from 'node:assert/strict';
import test from 'node:test';
import { approvalReasons, checkRules, instructions } from '../rules.mjs';

const rules = checkRules({ checks: ['npm test'], needsApproval: ['tests/', 'src/vault.ts'], agentTests: { folder: 'tests/agents/', run: 'node --test' }, merge: 'when checks pass' });
const why = (...changes) => approvalReasons(changes.map((c) => ({ status: c[0], file: c.slice(2) })), rules).join('; ');
const NEW_TEST = 'A tests/agents/x_test.ts';

test('a normal change with its own test needs nobody', () => {
  assert.equal(why('M src/main.ts', 'A src/new.ts', NEW_TEST), '');
  assert.equal(why('M README.md'), '');
});

test('protected files need approval, however they are changed', () => {
  for (const file of ['src/vault.ts', 'src/VAULT.ts', 'tests/core_test.ts', 'tests/new_test.ts', 'tests', 'package.json', '.github/workflows/x.yml', 'CLAUDE.md']) {
    for (const status of ['A', 'M', 'D']) assert.match(why(`${status} ${file}`, NEW_TEST), /needs approval/, `${status} ${file}`);
  }
  assert.equal(why('M src/vault.ts.md', 'M mytests/a.ts', NEW_TEST), '');
});

test('agents add tests, but do not change them', () => {
  assert.match(why('M src/main.ts'), /no new test/);
  assert.match(why('M tests/agents/old_test.ts', NEW_TEST), /needs approval|changed/);
  assert.match(why('D tests/agents/old_test.ts', NEW_TEST), /needs approval|removed/);
});

test('without permission to merge, every change waits', () => {
  const reasons = approvalReasons([{ status: 'M', file: 'README.md' }], checkRules({ checks: ['npm test'] }));
  assert.deepEqual(reasons, ['the rules for this project leave every merge to you']);
});

test('a mistake in the rules is refused', () => {
  const good = { checks: ['npm test'] };
  for (const bad of [null, [], {}, { checks: [] }, { checks: [''] }, { ...good, needApproval: ['x'] }, { ...good, node: 24 }, { ...good, merge: true },
    { ...good, needsApproval: ['src/*'] }, { ...good, needsApproval: ['../x'] }, { ...good, agentTests: 'tests/' }, { ...good, agentTests: { folder: 'tests', run: 'x' } }]) {
    assert.throws(() => checkRules(bad), Error, JSON.stringify(bad));
  }
});

test('the agent is told the rules', () => {
  const text = instructions(checkRules({ ...rules, notes: ['Use port 9000.'] }));
  for (const part of ['`npm test`', 'src/vault.ts', 'tests/agents/', 'Use port 9000.', 'Do not push']) assert.ok(text.includes(part), part);
});
