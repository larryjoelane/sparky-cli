// Starts and removes the throwaway containers that agents and checks run in.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const IMAGE = 'sparky-agent';
export const die = (msg) => { console.error(msg); process.exit(2); };

// Runs docker, and collects what it prints.
export const docker = (args, opt = {}) => runLocal('docker', args, opt);

export const runLocal = (program, args, opt = {}) => new Promise((resolve) => {
  const p = spawn(program, args, { stdio: ['ignore', opt.show ? 'inherit' : 'pipe', opt.show ? 'inherit' : 'pipe'], env: { ...process.env, ...opt.env } });
  let out = '';
  p.stdout?.on('data', (d) => { out += d; }); p.stderr?.on('data', (d) => { out += d; opt.onErr?.(String(d)); });
  p.on('error', (e) => resolve({ code: 127, out: e.message })); p.on('close', (code) => resolve({ code, out }));
});
const running = new Set();
function removeAll() { if (running.size) spawnSync('docker', ['rm', '-f', ...running], { stdio: 'ignore' }); }
process.on('exit', removeAll);

function settingsDir() {
  const dir = path.resolve(process.env.AGENTIC_SETTINGS || path.join(root, '..', 'agentic-settings'));
  if (!existsSync(path.join(dir, 'claude', 'settings.json'))) die(`agentic-settings not found in ${dir}. Clone it there, or set AGENTIC_SETTINGS.`);
  return dir;
}

// Starts a container, runs fn with a way to run commands in it, and removes it.
export async function withContainer({ network, port, minutes, files, github: gh, copy = {}, setup, big = Boolean(gh) }, fn) {
  const name = `sparky-agent-${randomBytes(5).toString('hex')}`;
  running.add(name);
  try {
    // The sleep ends the container by itself if this script is killed.
    const r = await docker(['run', '-d', '--rm', '--init', '--name', name, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
      '--memory', big ? '4g' : '2g', '--memory-swap', big ? '4g' : '2g', '--cpus', big ? '4' : '2', '--pids-limit', '512', ...(network ? [] : ['--network', 'none']),
      ...(port ? ['-p', `127.0.0.1::${port}`] : []), '-v', `${settingsDir()}:/settings:ro`, IMAGE, 'sleep', String(minutes * 60 + 300)]);
    if (r.code) throw new Error(`could not start a container: ${r.out}`);
    const exec = (cmd, opt = {}) => docker(['exec', ...Object.keys(opt.env || {}).flatMap((n) => ['-e', n]), '-w', opt.dir || '/workspace', ...(opt.root ? ['-u', 'root'] : []), name, ...cmd], opt);
    for (const [target, source] of Object.entries(copy)) {
      const c = await docker(['cp', source, `${name}:${target}`]);
      if (c.code) throw new Error(`could not copy ${source}: ${c.out}`);
    }
    if (files) {
      const tmp = mkdtempSync(path.join(tmpdir(), 'sparky-agent-'));
      try {
        writeFileSync(path.join(tmp, 'files.json'), JSON.stringify(files));
        const c = await docker(['cp', path.join(tmp, 'files.json'), `${name}:/tmp/files.json`]);
        if (c.code) throw new Error(c.out);
      } finally { rmSync(tmp, { recursive: true, force: true }); }
    }
    const steps = setup || (gh ? [[['/opt/harness/setup-repo.sh', gh.repo, gh.branch, gh.name, gh.email], { env: { GH_TOKEN: gh.token } }]]
      : [[['/opt/harness/setup.sh', ...(files ? ['/tmp/files.json'] : [])]]]);
    for (const [cmd, opt] of steps) {
      const s = await exec(cmd, opt);
      if (s.code) throw new Error(`setup failed: ${s.out}`);
    }
    return await fn(exec, name);
  } finally {
    await docker(['rm', '-f', name]);
    running.delete(name);
  }
}

// What to put before a command so that it runs with the project's Node. The container's own is 22.
export async function withNode(exec, major) {
  if (major === 22) return [];
  if (major !== 26) throw new Error(`the project wants Node ${major}, but the container has 22 and 26`);
  const dirs = (await exec(['printenv', 'PATH'])).out.trim();
  return ['env', `PATH=/opt/node-${major}/bin:${dirs}`];
}
