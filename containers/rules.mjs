// Sparky's rules for a project. They live on this computer, outside every repository,
// so a project needs no Sparky files and an agent can't change its own rules.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const KNOWN = ['node', 'checks', 'needsApproval', 'agentTests', 'merge', 'notes'];
const MERGE = 'when checks pass', NEVER = 'never';

// These decide what the checks run and what agents are told, so a change to them always
// needs a person. A name that ends with / is a folder.
export const ALWAYS_NEEDS_APPROVAL = ['.github/', '.claude/', '.agents/', 'CLAUDE.md', 'AGENTS.md', 'package.json', 'package-lock.json', '.npmrc', '.node-version'];

export function rulesFile(repo) {
  const folder = process.env.SPARKY_PROJECTS || path.join(homedir(), '.sparky', 'projects');
  return path.join(folder, `${repo.toLowerCase()}.json`);
}

// The rules for a repository, or null if there is no file for it.
export function readRules(repo) {
  const file = rulesFile(repo);
  if (!existsSync(file)) return null;
  try { return checkRules(JSON.parse(readFileSync(file, 'utf8'))); } catch (e) { throw new Error(`${file}: ${e.message}`); }
}

const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isPath = (value) => isText(value) && !value.startsWith('/') && !value.includes('\\') && !value.includes('*') && !value.split('/').includes('..');
const isListOf = (test, value) => Array.isArray(value) && value.every(test);

// Fills in the defaults. Refuses anything it doesn't understand, because a typo must not loosen a rule.
export function checkRules(rules) {
  if (rules === null || typeof rules !== 'object' || Array.isArray(rules)) throw new Error('must be a JSON object');
  const unknown = Object.keys(rules).filter((name) => !KNOWN.includes(name));
  if (unknown.length) throw new Error(`unknown setting ${unknown.join(', ')} (known: ${KNOWN.join(', ')})`);
  const { node = 22, checks, needsApproval = [], agentTests = null, merge = NEVER, notes = [] } = rules;
  if (node !== 22 && node !== 26) throw new Error('"node" must be 22 or 26');
  if (!isListOf(isText, checks) || !checks.length) throw new Error('"checks" must list at least one command');
  if (!isListOf(isPath, needsApproval)) throw new Error('"needsApproval" must be a list of files, or folders ending with /, without * or ..');
  if (agentTests && !(isPath(agentTests.folder) && agentTests.folder.endsWith('/') && isText(agentTests.run))) {
    throw new Error('"agentTests" must be {"folder": "tests/agents/", "run": "node --test"}');
  }
  if (merge !== MERGE && merge !== NEVER) throw new Error(`"merge" must be "${MERGE}" or "${NEVER}"`);
  if (!isListOf(isText, notes)) throw new Error('"notes" must be a list of sentences');
  return { node, checks, needsApproval, agentTests, merge, notes };
}

function isCoveredBy(file, rule) {
  const name = file.toLowerCase(), wanted = rule.toLowerCase();
  if (!wanted.endsWith('/')) return name === wanted;
  return name.startsWith(wanted) || name === wanted.slice(0, -1); // the folder replaced by a file or a link
}

export function newAgentTests(changes, rules) {
  if (!rules.agentTests) return [];
  return changes.filter(({ status, file }) => status === 'A' && isCoveredBy(file, rules.agentTests.folder)).map(({ file }) => file);
}

// Why a person has to look at these changes, as a list of sentences. changes: [{ status, file }]
export function approvalReasons(changes, rules) {
  const reasons = [], added = newAgentTests(changes, rules);
  for (const { status, file } of changes) {
    if (added.includes(file)) continue;
    const always = ALWAYS_NEEDS_APPROVAL.some((rule) => isCoveredBy(file, rule));
    if (always || rules.needsApproval.some((rule) => isCoveredBy(file, rule))) reasons.push(`\`${file}\` needs approval`);
    else if (rules.agentTests && isCoveredBy(file, rules.agentTests.folder)) reasons.push(`\`${file}\` is an existing test that was ${status === 'D' ? 'removed' : 'changed'}`);
  }
  const onlyDocuments = changes.every(({ file }) => file.toLowerCase().endsWith('.md'));
  if (rules.agentTests && !added.length && !onlyDocuments) reasons.push(`there is no new test in \`${rules.agentTests.folder}\``);
  if (rules.merge === NEVER) reasons.push('the rules for this project leave every merge to you');
  return reasons;
}

// What the agent is told about the rules.
export function instructions(rules) {
  const lines = [
    'You are working unattended, for Sparky, in a clone of the project.',
    '- Commit your work on the current branch. Do not push, and do not open a pull request: you have no access to GitHub. Sparky checks your last commit, then does that for you.',
    '- Anything you do not commit is lost.',
    `- Before you finish, these must pass, each run as its own command: ${rules.checks.map((c) => `\`${c}\``).join(', ')}.`,
    `- A change to one of these has to wait for the user's approval, so avoid it unless the task needs it: ${[...ALWAYS_NEEDS_APPROVAL, ...rules.needsApproval].join(', ')}.`,
  ];
  if (rules.agentTests) {
    lines.push(`- Put tests for your change in a new file in ${rules.agentTests.folder} (this folder needs no approval). They must fail without your change; Sparky runs them on the old code to check. Do not edit existing tests. If one fails, fix the code.`);
  }
  lines.push(...rules.notes.map((note) => `- ${note}`));
  lines.push('- End with a short summary of what you changed, what you checked, and what you did not check. Sparky puts it in the pull request, so do not mention pushing or the pull request itself.');
  return lines.join('\n');
}
