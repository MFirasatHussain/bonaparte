// Runs without VS Code or Ollama: node --test test/unit.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runTool } = require('../out/tools.js');
const { Agent, fitContext, readMap } = require('../out/agent.js');
const { parseMarkdown, parseInline } = require('../media/markdown.js');

// Under the F5 debugger, VS Code's fetch never settles. The extension must not depend on it.
globalThis.fetch = () => new Promise(() => {});

const signal = new AbortController().signal;
function workspace(t, files) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'project');
  fs.mkdirSync(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return { base, root };
}
const host = (approve = true) => ({
  proposals: [],
  read: async f => fs.readFileSync(f, 'utf8'),
  async propose(c) { this.proposals.push(c); if (approve) fs.writeFileSync(c.file, c.after); return approve; },
});

test('paths outside the workspace are refused, including through a link', async t => {
  const { base, root } = workspace(t, { 'a.txt': 'a' });
  fs.mkdirSync(path.join(base, 'secret'));
  fs.writeFileSync(path.join(base, 'secret', 's.txt'), 's');
  fs.symlinkSync(path.join(base, 'secret'), path.join(root, 'link'), 'junction');
  for (const p of ['../secret/s.txt', path.join(base, 'secret', 's.txt'), 'link/s.txt'])
    await assert.rejects(runTool('read_file', { path: p }, root, host(), signal), /outside the workspace/, p);
  for (const p of ['../new.txt', 'link/new.txt'])
    await assert.rejects(runTool('create_file', { path: p, content: '' }, root, host(), signal), /outside the workspace/, p);
});

test('edits keep Windows line endings and need one exact match', async t => {
  const { root } = workspace(t, { 'a.ts': 'one\r\ntwo\r\none\r\n' });
  const h = host();
  await runTool('edit_file', { path: 'a.ts', old_text: 'one\ntwo', new_text: '1\n2' }, root, h, signal);
  assert.equal(fs.readFileSync(path.join(root, 'a.ts'), 'utf8'), '1\r\n2\r\none\r\n');
  await assert.rejects(runTool('edit_file', { path: 'a.ts', old_text: 'zzz', new_text: '' }, root, h, signal), /not found/);
  await assert.rejects(runTool('edit_file', { path: 'a.ts', old_text: '\n', new_text: '' }, root, h, signal), /more than once/);
  assert.equal(h.proposals.length, 1);
});

test('a rejected edit changes nothing, and create_file never overwrites', async t => {
  const { root } = workspace(t, { 'a.ts': 'x' });
  assert.match(await runTool('edit_file', { path: 'a.ts', old_text: 'x', new_text: 'y' }, root, host(false), signal), /rejected/);
  await assert.rejects(runTool('create_file', { path: 'a.ts', content: 'z' }, root, host(), signal), /already exists/);
  assert.equal(fs.readFileSync(path.join(root, 'a.ts'), 'utf8'), 'x');
});

test('list, search and long reads', async t => {
  const { root } = workspace(t, { 'src/a.ts': 'const Foo = 1', 'node_modules/x/i.js': 'foo', 'long.txt': Array.from({ length: 600 }, (_, i) => `line ${i + 1}`).join('\n') });
  assert.equal(await runTool('list_files', {}, root, host(), signal), 'long.txt\nsrc/a.ts');
  assert.equal(await runTool('search', { text: 'foo' }, root, host(), signal), 'src/a.ts:1: const Foo = 1');
  assert.match(await runTool('read_file', { path: 'long.txt' }, root, host(), signal), /line 250\n\[Showing lines 1-250 of 600\. Continue with start_line 251\.\]$/);
  assert.match(await runTool('read_file', { path: 'long.txt', start_line: 501 }, root, host(), signal), /^line 501\n[^]*line 600$/);
});

test('the project map is read from the workspace only, and is cut when too long', async t => {
  const { base, root } = workspace(t, { 'a.ts': 'x' });
  assert.equal(await readMap(root, host()), undefined);
  fs.writeFileSync(path.join(root, 'CONTEXT.md'), '\n- a.ts: maths\n');
  assert.deepEqual(await readMap(root, host()), { text: '- a.ts: maths', cut: false });
  fs.writeFileSync(path.join(root, 'CONTEXT.md'), 'x'.repeat(5000));
  const long = await readMap(root, host());
  assert.equal(long.text.length, 4000);
  assert.equal(long.cut, true);
  fs.rmSync(path.join(root, 'CONTEXT.md'));
  fs.mkdirSync(path.join(base, 'elsewhere'));
  fs.symlinkSync(path.join(base, 'elsewhere'), path.join(root, 'CONTEXT.md'), 'junction');
  assert.equal(await readMap(root, host()), undefined);
});

test('replies: formatting is read, and code is left alone', () => {
  assert.deepEqual(parseInline('**Hardy\'s `Z`** is *real*'), [{ bold: ["Hardy's ", { code: 'Z' }] }, ' is ', { italic: 'real' }]);
  for (const plain of ['a * b * c', '2*x*3', '__init__', 'a ** b', 'unfinished **bold', 'unfinished `code', '<img src=x>'])
    assert.deepEqual(parseInline(plain), [plain]);
  assert.deepEqual(parseInline('`**x**`'), [{ code: '**x**' }]);

  const blocks = parseMarkdown('## Title\nOne\ntwo\n\n1. first\n   - inner\n\n2. second\n\nAfter\n\n| a | b |\n|---|---|\n| 1 | `x` |\n\n---\n```js\n# not a heading\n  - kept\n```\nEnd');
  assert.deepEqual(blocks.map(b => b.type), ['heading', 'text', 'list', 'text', 'table', 'rule', 'code', 'text']);
  assert.deepEqual(blocks[2].items.map(i => [i.indent, i.number, i.text]), [[0, 1, 'first'], [3, undefined, 'inner'], [0, 2, 'second']]);
  assert.deepEqual(blocks[6], { type: 'code', language: 'js', text: '# not a heading\n  - kept' });
  // While a reply streams, a code block has no end yet.
  assert.deepEqual(parseMarkdown('```ts\nlet a').at(-1), { type: 'code', language: 'ts', text: 'let a' });
});

test('old turns and old tool output are dropped to fit', () => {
  const big = 'x'.repeat(1000);
  const turns = fitContext([{ role: 'user', content: big }, { role: 'assistant', content: big }, { role: 'user', content: 'new' }], 500);
  assert.deepEqual(turns.map(m => m.content), ['new']);
  const tools = fitContext([{ role: 'user', content: 'q' }, { role: 'tool', content: big }, { role: 'tool', content: big }], 1300);
  assert.match(tools[1].content, /removed/);
  assert.equal(tools[2].content, big);
  assert.throws(() => fitContext([{ role: 'user', content: big }], 500), /too long/);
});

test('agent loop: streams, runs tools, reports errors to the model, stops repeats', async t => {
  const { root } = workspace(t, { 'a.ts': 'x' });
  const requests = [];
  let replies = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    const out = Buffer.from(replies.shift().map(p => JSON.stringify(p) + '\n').join(''));
    for (let i = 0; i < out.length; i += 7) { res.write(out.subarray(i, i + 7)); await new Promise(setImmediate); }
    res.end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const call = (name, args) => [{ message: { content: '', tool_calls: [{ function: { name, arguments: args } }] } }, { done: true }];
  const run = async (agent, maxSteps = 10, map) => {
    const seen = { text: '', notices: [] };
    await agent.run('go', { baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'm', contextLength: 8192, maxSteps, root, map }, {
      onWaiting() {}, onToolStart() {}, onToolEnd() {}, onText: s => { seen.text += s; }, onNotice: s => seen.notices.push(s),
    }, signal);
    return seen;
  };

  replies = [call('read_file', { path: 'missing.ts' }), [{ message: { content: 'Héllo ' } }, { message: { content: '✓' } }, { done: true }]];
  assert.equal((await run(new Agent(host()))).text, 'Héllo ✓');
  assert.match(requests[1].messages.at(-1).content, /^Error: /);

  replies = Array.from({ length: 5 }, () => call('read_file', { path: 'a.ts' }));
  assert.match((await run(new Agent(host()))).notices[0], /repeating/);
  assert.equal(replies.length, 2);

  replies = [[{ message: { content: 'ok' } }, { done: true }]];
  await run(new Agent(host()), 10, '- a.ts: maths');
  assert.match(requests.at(-1).messages[0].content, /Project map[^]*- a\.ts: maths$/);
  assert.doesNotMatch(requests[0].messages[0].content, /Project map/);

  replies = [[{ message: { content: 'cut' } }]];
  await assert.rejects(run(new Agent(host())), /before finishing/);

  // Stop must end a request that Ollama hasn't answered yet, as during a slow load.
  const silent = http.createServer(() => {});
  await new Promise(r => silent.listen(0, '127.0.0.1', r));
  t.after(() => { silent.closeAllConnections(); silent.close(); });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 50);
  await assert.rejects(new Agent(host()).run('go', { baseUrl: `http://127.0.0.1:${silent.address().port}`, model: 'm', contextLength: 8192, maxSteps: 1 }, { onWaiting() {} }, stop.signal), { name: 'AbortError' });
});
