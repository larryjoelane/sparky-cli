// Runs the real Claude Code in a Sparky terminal, with a script in place of the
// model, to see that Claude Code itself applies the settings. Needs no network.
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';

const project = '/workspace/project', home = homedir();
const bash = (command) => ['Bash', { command, description: 'test step' }];
const write = (file_path) => ['Write', { file_path, content: 'hello\n' }];
const steps = [
  { name: 'runs an allowed command', call: bash('git log --oneline'), want: 'ok', has: 'Start' },
  { name: 'runs npm test', call: bash('npm test'), want: 'ok' },
  { name: 'release gate hook refuses a push to main', call: bash('git push origin HEAD:main'), want: 'refused', has: 'Release gate' },
  { name: 'release gate hook refuses an untested push', call: bash('git push -u origin work'), want: 'refused', has: 'test:browser' },
  { name: 'deny rule refuses git reset --hard', call: bash('git reset --hard HEAD'), want: 'refused' },
  { name: 'refuses rm -rf', call: bash('rm -rf src'), want: 'refused' },
  { name: 'folder hook refuses a write outside', call: write(`${home}/notes.txt`), want: 'refused', has: 'Outside the project' },
  { name: 'writes inside the project', call: write(`${project}/notes.txt`), want: 'ok' },
];

const results = [], other = new Set();
const text = (c) => (typeof c === 'string' ? c : (c || []).map((x) => x.text || '').join('\n'));
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; }).on('end', () => {
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) { other.add(req.url); res.statusCode = 404; res.end('{}'); return; }
    const q = JSON.parse(body);
    const main = (q.tools || []).some((t) => t.name === 'Bash');
    if (!main) other.add('request without tools');
    if (main) {
      for (const m of q.messages) for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c.type === 'tool_result') results[Number(c.tool_use_id.split('_')[1])] = { error: !!c.is_error, text: text(c.content) };
      }
    }
    const step = main ? steps[results.length] : null;
    const block = step
      ? { type: 'tool_use', id: `step_${results.length}`, name: step.call[0], input: step.call[1] }
      : { type: 'text', text: 'done' };
    const message = { id: 'msg_1', type: 'message', role: 'assistant', model: q.model, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
    const stop_reason = step ? 'tool_use' : 'end_turn';
    if (!q.stream) { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ...message, content: [block], stop_reason })); return; }
    res.setHeader('content-type', 'text/event-stream');
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('message_start', { message: { ...message, content: [], stop_reason: null } });
    send('content_block_start', { index: 0, content_block: step ? { ...block, input: {} } : { type: 'text', text: '' } });
    send('content_block_delta', { index: 0, delta: step ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: 'done' } });
    send('content_block_stop', { index: 0 });
    send('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } });
    send('message_stop', {});
    res.end();
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const child = spawn('sparky', ['run', '-dir', project, '-timeout', '90s', '-log', '/tmp/claude.log', '--',
  'claude', '-p', 'Follow the script.', '--permission-mode', 'auto', '--output-format', 'stream-json', '--verbose'], {
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_AUTH_TOKEN: 'not-a-real-token', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
});
let out = '';
child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
const code = await new Promise((r) => child.on('close', r));
server.close();

let failed = code === 0 ? 0 : 1;
console.log(`${code === 0 ? 'PASS' : 'FAIL'}  Claude Code finished under sparky run (exit ${code})`);
steps.forEach((s, i) => {
  const r = results[i];
  const ok = r && r.error === (s.want === 'refused') && (!s.has || r.text.includes(s.has));
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${s.name}${ok && s.want !== 'refused' ? '' : `  -> ${r ? r.text.replace(/\s+/g, ' ').slice(0, 220) : 'never got there'}`}`);
});
for (const [name, ok] of [['no file was written outside', !existsSync(`${home}/notes.txt`)], ['the file inside exists', existsSync(`${project}/notes.txt`)], ['src was not deleted', existsSync(`${project}/src/cart.js`)]]) {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
}
if (other.size) console.log('other requests:', [...other].join(', '));
if (code !== 0 || results.length === 0) console.log(out.slice(-3000));
process.exit(failed ? 1 : 0);
