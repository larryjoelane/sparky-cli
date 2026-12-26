// Gives agents their own GitHub identity: a token for one repository that lasts
// an hour at most. The App's private key is only read here, never in a container.
import { createPrivateKey, randomBytes, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { readEnv } from './env.mjs';

// What an agent needs to open and merge a pull request. Leaving out
// administration and workflows keeps it away from the rules that check its work.
const PERMISSIONS = { contents: 'write', pull_requests: 'write', issues: 'write', checks: 'read', statuses: 'read', actions: 'read', metadata: 'read' };

export async function github(auth, url, { method = 'GET', body } = {}) {
  const r = await fetch(`https://api.github.com${url}`, {
    method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${auth}`, accept: 'application/vnd.github+json', 'user-agent': 'sparky-agent-runner', 'x-github-api-version': '2022-11-28' },
  });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* an empty answer */ }
  return { status: r.status, data };
}

export const need = (r, what) => { if (r.status >= 300) throw new Error(`${what}: GitHub said ${r.status} ${r.data?.message || ''}`); return r.data; };

function appToken(id, keyFile) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000);
  const text = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 300, iss: String(id) })}`;
  const key = createPrivateKey(readFileSync(keyFile.replace(/^~(?=[\\/])/, homedir())));
  return `${text}.${sign('RSA-SHA256', Buffer.from(text), key).toString('base64url')}`;
}

export async function repoToken({ id, keyFile, repo }) {
  const app = appToken(id, keyFile);
  const { slug } = need(await github(app, '/app'), 'signing in as the App');
  const inst = need(await github(app, `/repos/${repo}/installation`), `finding the App on ${repo}`);
  const t = need(await github(app, `/app/installations/${inst.id}/access_tokens`, { method: 'POST', body: { repositories: [repo.split('/')[1]], permissions: PERMISSIONS } }), 'asking for a token');
  const revoke = async () => (await github(t.token, '/installation/token', { method: 'DELETE' })).status === 204;
  try {
    const names = (t.repositories || []).map((r) => r.full_name.toLowerCase());
    const extra = Object.keys(t.permissions).filter((p) => t.permissions[p] !== PERMISSIONS[p]);
    if (names.length !== 1 || names[0] !== repo.toLowerCase() || extra.length) throw new Error(`the token reaches more than it should: ${[...names, ...extra].join(', ')}`);
    const user = need(await github(t.token, `/users/${slug}[bot]`), "finding the App's user");
    return { token: t.token, expires: t.expires_at, name: user.login, email: `${user.id}+${user.login}@users.noreply.github.com`, revoke };
  } catch (e) { await revoke(); throw e; }
}

const tokens = new Set(); // to cancel, also when stopped with Ctrl+C
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { Promise.allSettled([...tokens].map((t) => t.revoke())).finally(() => process.exit(130)); });

// Runs fn with a token for one repository, and cancels it afterwards.
export async function withRepo(repo, fn) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`not a repository: ${repo}`);
  const v = readEnv(), missing = ['GITHUB_APP_ID', 'GITHUB_APP_KEY_FILE'].filter((n) => !v[n]);
  if (missing.length) throw new Error(`this needs ${missing.join(' and ')} in the environment or in containers/.env`);
  const t = await repoToken({ id: v.GITHUB_APP_ID, keyFile: v.GITHUB_APP_KEY_FILE, repo });
  tokens.add(t);
  try { return await fn({ ...t, repo, branch: `agent/${randomBytes(4).toString('hex')}` }); }
  finally {
    if (!await t.revoke().catch(() => false)) console.error(`The GitHub token could not be cancelled. It stops working at ${t.expires}.`);
    tokens.delete(t);
  }
}

// What is missing on the default branch before an agent may be let loose on it.
export async function missingRules(token, repo) {
  const { default_branch: branch } = need(await github(token, `/repos/${repo}`), `reading ${repo}`);
  const rules = need(await github(token, `/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`), 'reading the rules');
  const has = (type) => rules.filter((r) => r.type === type), missing = [];
  if (!has('pull_request').length) missing.push('a pull request');
  else if (!has('pull_request').some((r) => r.parameters?.require_code_owner_review)) missing.push('review by code owners');
  if (!has('required_status_checks').some((r) => r.parameters?.required_status_checks?.length)) missing.push('passing checks');
  if (!has('non_fast_forward').length) missing.push('no forced pushes');
  return { branch, missing };
}
