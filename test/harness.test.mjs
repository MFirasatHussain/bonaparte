// The checklist and the tested fixes, with a stand-in for the model: node --test test/harness.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Trial } = require('../out/check.js');
const { difference, survey, tidy } = require('../out/harness.js');
const { Agent } = require('../out/agent.js');

const signal = new AbortController().signal;
function workspace(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return { root, read: name => fs.readFileSync(path.join(root, name), 'utf8') };
}
const makeHost = (approve = () => true, run = true) => ({
  proposals: [],
  asked: [],
  read: async f => fs.readFileSync(f, 'utf8'),
  async propose(c) { this.proposals.push(c.relative); const ok = approve(c); if (ok) fs.writeFileSync(c.file, c.after); return ok; },
  async approveCheck(check) { this.asked.push(check); return run; },
});
const copies = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('bonaparte-')).length;

/** Answers each request with the next reply. A plain object is a structured answer, and a list is a tool call. */
async function model(t, replies) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    const next = replies.shift() ?? 'ok';
    const message = Array.isArray(next) ? { content: '', tool_calls: [{ function: { name: next[0], arguments: next[1] } }] } : { content: typeof next === 'string' ? next : JSON.stringify(next) };
    res.end(JSON.stringify({ message, done: true }) + '\n');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const ask = async (root, host, prompt) => {
    const seen = { text: '', notices: [], plan: undefined };
    const agent = new Agent(host);
    await agent.run(prompt, { baseUrl: `http://127.0.0.1:${server.address().port}`, model: 'm', contextLength: 16384, maxSteps: 10, root, plan: true, runtime: process.execPath }, {
      onWaiting() {}, onToolStart() {}, onToolEnd() {}, onText: s => { seen.text += s; }, onNotice: s => seen.notices.push(s), onPlan: p => { seen.plan = p.map(s => `${s.state} ${s.file}`); },
    }, signal);
    return seen;
  };
  return { requests, ask };
}

test('checks run in a copy, and cannot read elsewhere, write, start programs or use the network', async t => {
  const { root } = workspace(t, {
    '.env': 'SECRET=1',
    'secret.txt': 'x',
    'a.js': `const fs = require('node:fs');
module.exports = {
  add: (a, b) => a - b,
  env: () => fs.existsSync('.env'),
  outside: f => fs.readFileSync(f, 'utf8'),
  write: () => fs.writeFileSync('new.txt', ''),
  run: () => require('node:child_process').execSync('whoami'),
  net: () => new Promise((_, reject) => require('node:net').connect(80, '127.0.0.1').on('error', reject)),
  hang: () => { for (;;); },
};`,
  });
  const before = copies();
  const trial = await Trial.create(root, process.execPath, signal);
  const run = (expression, expected, tolerance) => trial.run([{ file: 'a.js', expression, expected, tolerance }], signal);
  assert.deepEqual(await run('add(2, 2)', '4'), { state: 'wrong', detail: 'add(2, 2) gives 0 but should give 4' });
  const results = await Promise.all([run('add(2, 2)', '0.4', 0.5), run('add(5, 3)', '2'), run('nope(1)', '1'), run('env()', 'false'), run('outside(' + JSON.stringify(path.join(root, 'secret.txt')) + ')', '"x"'), run('write()', '1'), run('run()', '1'), run('net()', '1'), run('hang()', '1')]);
  assert.deepEqual(results.map(r => r.state), ['pass', 'pass', 'error', 'pass', 'error', 'error', 'error', 'error', 'wrong']);
  assert.match(results[2].detail, /nope is not defined\. a\.js exports: add, env/);
  assert.match(results[8].detail, /didn't finish/);
  assert.ok(!fs.existsSync(path.join(root, 'new.txt')));
  await trial.dispose();
  assert.equal(copies(), before, 'the copy is removed');
});

test('search results, checklists and diffs are tidied for the model', async t => {
  const { root } = workspace(t, { 'src/a.ts': 'const limit = 1;\nuse(limit);\n', 'src/b.ts': 'x', 'c.md': 'limit' });
  const found = await survey(root, makeHost(), ['limit', 'use('], signal);
  assert.equal(found.text, 'src/a.ts:\n  1: const limit = 1;\n  2: use(limit);\nc.md:\n  1: limit');
  const steps = await tidy(root, [{ file: 'a.ts', change: 'one' }, { file: '/src/a.ts', change: 'two' }, { file: '../../out.ts', change: 'x' }, { file: 'src', change: 'x' }, { file: 'src/new.ts', change: 'n' }], signal);
  assert.deepEqual(steps.map(s => [s.file, s.change]), [['src/a.ts', 'one\nAlso: two'], ['src/new.ts', 'n']]);
  assert.equal(difference('a\nb\nc\n', 'a\nB\nc\n'), '- b\n+ B');
  assert.equal(difference(undefined, 'x\ny'), '+ x\n+ y');
});

const several = { kind: 'several', search: ['one'] };
const twoFiles = { 'a.js': 'const one = 1;\n', 'b.js': 'print(one);\n', 'c.js': 'log(one);\n' };
const plan = { steps: [{ file: 'a.js', change: 'rename one to uno' }, { file: 'b.js', change: 'rename one to uno' }] };

test('a change in several files is done one file at a time, and the look back finds what was missed', async t => {
  const { root, read } = workspace(t, twoFiles);
  const host = makeHost();
  const m = await model(t, [several, { similar: '' }, plan,
    ['edit_file', { path: 'a.js', old_text: 'one', new_text: 'uno' }], 'Done.',
    ['edit_file', { path: 'c.js', old_text: 'one', new_text: 'uno' }], ['edit_file', { path: 'b.js', old_text: 'one', new_text: 'uno' }], 'Done.',
    { missing: [{ file: 'c.js', change: 'rename one to uno' }] },
    ['edit_file', { path: 'c.js', old_text: 'one', new_text: 'uno' }], 'Done.']);
  const seen = await m.ask(root, host, 'Rename one to uno');
  assert.deepEqual(['a.js', 'b.js', 'c.js'].map(read), ['const uno = 1;\n', 'print(uno);\n', 'log(uno);\n']);
  assert.deepEqual(host.proposals, ['a.js', 'b.js', 'c.js'], 'a step cannot change another file');
  assert.deepEqual(seen.plan, ['done a.js', 'done b.js', 'done c.js']);
  assert.equal(seen.text, 'Done. I changed a.js, b.js, c.js.');
  const second = m.requests[5].messages;
  assert.equal(second.length, 2, 'each step starts with a fresh context');
  assert.match(second[1].content, /\[x\] 1\. a\.js[^]*- const one = 1;\n\+ const uno = 1;[^]*b\.js now contains:\n```\nprint\(one\);/);
});

test('rejecting one change stops the checklist', async t => {
  const { root, read } = workspace(t, twoFiles);
  const host = makeHost(() => false);
  const m = await model(t, [several, { similar: '' }, plan, ['edit_file', { path: 'a.js', old_text: 'one', new_text: 'uno' }]]);
  assert.match((await m.ask(root, host, 'Rename one to uno')).text, /^Stopped, because you rejected a change\. Nothing was changed/);
  assert.equal(host.proposals.length, 1);
  assert.equal(read('a.js'), twoFiles['a.js']);
});

const bug = { 'm.js': 'const add = (a, b) => a - b;\nmodule.exports = { add };\n' };
const wrong = { kind: 'wrong_result', search: ['add'] };
const check = { file: 'm.js', checks: [{ expression: 'add(2, 2)', expected: '4', tolerance: 0 }] };
const fix = to => ['edit_file', { path: 'm.js', old_text: 'a - b', new_text: to }];

test('only a fix that passes the check is shown to the user', async t => {
  const { root, read } = workspace(t, bug);
  const host = makeHost();
  const before = copies();
  const m = await model(t, [wrong, { file: 'm.js', checks: [{ ...check.checks[0], expression: 'sum(2, 2)' }] }, check, fix('a * a - b'), fix('b - a'), fix('a + b')]);
  const seen = await m.ask(root, host, 'add(2, 2) should be 4');
  assert.deepEqual(host.proposals, ['m.js'], 'the fixes that failed were never proposed');
  assert.equal(host.asked.length, 1, 'the user is asked once');
  assert.equal(read('m.js'), bug['m.js'].replace('a - b', 'a + b'));
  assert.match(seen.text, /^Fixed in m\.js, and checked by running it: add\(2, 2\) gives 4/);
  assert.match(m.requests[4].messages.at(-1).content, /only tried on a copy[^]*add\(2, 2\) gives 2 but should give 4/);
  assert.equal(copies(), before);
});

test('when no fix passes, nothing is saved and the user is told', async t => {
  const { root, read } = workspace(t, bug);
  const host = makeHost();
  const bad = Array.from({ length: 9 }, (_, i) => fix(`a - ${i + 10}`));
  const seen = await (await model(t, [wrong, check, ...bad])).ask(root, host, 'add(2, 2) should be 4');
  assert.match(seen.text, /^I couldn't fix this\. I tried 9 fixes/);
  assert.equal(host.proposals.length, 0);
  assert.equal(read('m.js'), bug['m.js']);
});

test('nothing runs without permission, and a question never changes a file', async t => {
  const { root } = workspace(t, bug);
  const host = makeHost(() => true, false);
  await (await model(t, [wrong, check, 'I looked at it.'])).ask(root, host, 'add(2, 2) should be 4');
  assert.equal(host.asked.length, 1);
  const m = await model(t, [{ kind: 'answer', search: [] }, fix('a + b'), 'It subtracts.']);
  assert.equal((await m.ask(root, host, 'What does add do?')).text, 'It subtracts.');
  assert.match(m.requests.at(-1).messages.at(-1).content, /^Error: The user only asked a question/);
  assert.equal(host.proposals.length, 0);
});

test('a project that is too big is not copied, and nothing is left on the disk', async t => {
  const big = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`data/${i}.txt`, 'x'.repeat(900_000)]));
  const { root } = workspace(t, { ...bug, ...big });
  const before = copies();
  await assert.rejects(Trial.create(root, process.execPath, signal), /too big/);
  assert.equal(copies(), before);
  const host = makeHost();
  const seen = await (await model(t, [wrong, check, 'I looked at it.'])).ask(root, host, 'add(2, 2) should be 4');
  assert.match(seen.notices[0], /too big/);
  assert.equal(seen.text, 'I looked at it.', 'the request still goes on');
});
