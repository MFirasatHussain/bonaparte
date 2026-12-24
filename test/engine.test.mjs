// The strong model's engine, with a small stand-in for the real one: node --test test/engine.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Engine } = require('../out/engine.js');
const { chat } = require('../out/ollama.js');
globalThis.fetch = () => new Promise(() => {}); // As under the F5 debugger.

const FAKE = `
const http = require('node:http'), arg = n => process.argv[process.argv.indexOf(n) + 1];
if (process.env.FAIL) { console.error('0.1 E out of memory'); process.exit(1); }
let ready = false; setTimeout(() => { ready = true; }, 100);
http.createServer(async (q, w) => {
  if (q.url === '/health') return w.writeHead(ready ? 200 : 503).end();
  if (q.headers.authorization !== 'Bearer ' + process.env.LLAMA_API_KEY) return w.writeHead(401).end('no key');
  let b = ''; for await (const c of q) b += c; b = JSON.parse(b);
  if (b.messages[0].content === 'die') { w.write('data: {"choices":[{"delta":{"content":"a"}}]}\\n\\n'); return setTimeout(() => process.exit(1), 50); }
  const send = o => w.write('data: ' + JSON.stringify(o) + '\\n\\n');
  send({ choices: [{ delta: { reasoning_content: 'hmm' } }] });
  send({ choices: [{ delta: { content: JSON.stringify({ messages: b.messages, thinking: b.chat_template_kwargs, format: b.response_format }) } }] });
  send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'read_file', arguments: '{"pa' } }] } }] });
  send({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"é.ts"}' } }, { index: 1, function: { name: 'search', arguments: '{bad' } }] } }] });
  send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
  send({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } });
  w.end('data: [DONE]\\n\\n');
}).listen(Number(arg('--port')), '127.0.0.1');`;

const signal = () => new AbortController().signal;
const wait = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(check) { for (let i = 0; i < 100 && !check(); i++) await wait(20); return check(); }

function setup(t, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-engine-'));
  const fake = path.join(dir, 'fake.cjs');
  const model = path.join(dir, 'm-00001-of-00002.gguf');
  const note = path.join(dir, 'state', 'engine.json');
  fs.writeFileSync(fake, FAKE);
  fs.writeFileSync(model, '');
  fs.writeFileSync(path.join(dir, 'm-00002-of-00002.gguf'), '');
  const stopped = [];
  const system = { command: () => ({ file: process.execPath, args: [fake] }), freeMemory: async () => 9e9, freeDisk: () => 20e9, commandLine: async () => '--alias bonaparte', ...over };
  const engine = new Engine(note, why => stopped.push(why), system);
  t.after(async () => { engine.stop(); await wait(100); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); });
  return { dir, model, note, stopped, system, engine, pid: () => JSON.parse(fs.readFileSync(note, 'utf8')).pid };
}

test('starts once, is shared, needs its key, and closes when idle', async t => {
  const s = setup(t);
  s.engine.idleMs = 150;
  let prepared = 0;
  const prepare = async () => { prepared++; };
  const [a, b] = await Promise.all([s.engine.use(s.model, signal(), prepare), s.engine.use(s.model, signal(), prepare)]);
  const pid = s.pid();
  assert.deepEqual([prepared, a.baseUrl], [1, b.baseUrl]);
  await assert.rejects(chat({ ...a, apiKey: 'wrong', model: 'm', messages: [], maxOutput: 9, signal: signal(), onText() {} }), /401/);
  a.release(); a.release();
  await wait(300);
  assert.ok(alive(pid), 'it stays open while a request uses it');
  b.release();
  assert.ok(await until(() => !alive(pid)), 'it closes after the idle time');
  assert.ok(!fs.existsSync(s.note) && !s.engine.running);
  const again = await s.engine.use(s.model, signal());
  assert.notEqual(s.pid(), pid);
  again.release();
});

test('replies are translated both ways', async t => {
  const s = setup(t);
  const c = await s.engine.use(s.model, signal());
  let thoughts = 0;
  const call = name => ({ function: { name, arguments: { path: 'a' } } });
  const r = await chat({ ...c, model: 'm', maxOutput: 9, signal: signal(), onText() {}, onThinking: () => thoughts++, think: true, format: { type: 'object' }, messages: [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: '', tool_calls: [call('x'), call('y')] }, { role: 'tool', tool_name: 'x', content: '1' }, { role: 'tool', tool_name: 'y', content: '2' },
    { role: 'assistant', content: '', tool_calls: [call('z')] }, { role: 'tool', tool_name: 'z', content: '3' },
  ] });
  const sent = JSON.parse(r.message.content);
  assert.deepEqual(sent.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id), ['call0', 'call1', 'call2']);
  assert.deepEqual(sent.messages[1].tool_calls.map(x => [x.id, x.function.arguments]), [['call0', '{"path":"a"}'], ['call1', '{"path":"a"}']]);
  assert.deepEqual([sent.thinking.enable_thinking, sent.format.json_schema.schema.type, thoughts], [true, 'object', 1]);
  assert.deepEqual(r.message.tool_calls, [{ function: { name: 'read_file', arguments: { path: 'é.ts' } } }, { function: { name: 'search', arguments: {} } }]);
  assert.deepEqual([r.truncated, r.promptTokens, r.outputTokens], [false, 12, 3]);

  await assert.rejects(chat({ ...c, model: 'm', maxOutput: 9, signal: signal(), onText() {}, messages: [{ role: 'user', content: 'die' }] }), /closed the connection/);
  assert.ok(await until(() => !s.engine.running), 'a crash is noticed');
  c.release();
  (await s.engine.use(s.model, signal())).release();
  assert.ok(s.engine.running, 'and the next request starts it again');
});

test('it does not start without enough memory, disk space or files', async t => {
  const low = setup(t, { freeMemory: async () => 3e9 });
  await assert.rejects(low.engine.use(low.model, signal()), /needs about 6.5 GB and 3.0 GB is free/);
  const full = setup(t, { freeDisk: () => 5e9 });
  await assert.rejects(full.engine.use(full.model, signal()), /only 5.0 GB free/);
  const part = setup(t);
  fs.rmSync(path.join(part.dir, 'm-00002-of-00002.gguf'));
  await assert.rejects(part.engine.use(part.model, signal()), /m-00002-of-00002\.gguf/);
  for (const s of [low, full, part]) assert.ok(!s.engine.running && !fs.existsSync(s.note));
  const broken = setup(t, { command() { return { file: process.execPath, args: [path.join(broken.dir, 'fake.cjs')], env: { ...process.env, FAIL: '1' } }; } });
  await assert.rejects(broken.engine.use(broken.model, signal()), /stopped while it was loading.*out of memory/);
});

test('it is closed when the system drive fills up', async t => {
  let free = 20e9;
  const s = setup(t, { freeDisk: () => free });
  s.engine.watchMs = 20;
  await s.engine.use(s.model, signal());
  const pid = s.pid();
  free = 18e9;
  await wait(100);
  assert.ok(alive(pid));
  free = 16.5e9;
  assert.ok(await until(() => !alive(pid)));
  assert.match(s.stopped[0], /lost 3.5 GB/);
});

test('stopping a request does not stop the loading, and closing during a start leaves nothing running', async t => {
  const s = setup(t);
  const stop = new AbortController();
  const first = s.engine.use(s.model, stop.signal);
  stop.abort();
  await assert.rejects(first, { name: 'AbortError' });
  (await s.engine.use(s.model, signal())).release();
  const pid = s.pid();
  s.engine.stop();
  assert.ok(await until(() => !alive(pid)));
  const second = s.engine.use(s.model, signal());
  s.engine.stop();
  await assert.rejects(second, /closed while/);
  await wait(200);
  assert.ok(!s.engine.running && !fs.existsSync(s.note));
});

test('an engine left by a crash is closed, but another window and other programs are left alone', async t => {
  const s = setup(t);
  const sleeper = () => { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); t.after(() => c.kill()); return c.pid; };
  const note = (pid, owner) => { fs.mkdirSync(path.dirname(s.note), { recursive: true }); fs.writeFileSync(s.note, JSON.stringify({ pid, owner })); };
  const dead = sleeper(); process.kill(dead); await until(() => !alive(dead));

  const [pid, owner] = [sleeper(), sleeper()];
  note(pid, owner);
  await assert.rejects(s.engine.use(s.model, signal()), /another VS Code window/);
  assert.ok(alive(pid));
  assert.equal(JSON.parse(fs.readFileSync(s.note, 'utf8')).pid, pid, 'the note of the other window is kept');

  await s.engine.cleanUp();
  assert.ok(alive(pid), 'opening VS Code leaves the other window alone too');

  note(pid, dead);
  await s.engine.cleanUp();
  assert.ok(await until(() => !alive(pid)), 'opening VS Code closes the leftover');
  const second = sleeper();
  note(second, dead);
  (await s.engine.use(s.model, signal())).release();
  assert.ok(await until(() => !alive(second)), 'so does starting Strong');
  s.engine.stop();

  const other = sleeper();
  note(other, dead);
  s.system.commandLine = async () => 'something else';
  (await s.engine.use(s.model, signal())).release();
  assert.ok(alive(other), 'a program that only reused the number is left alone');
});
