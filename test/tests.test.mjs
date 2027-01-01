// Offering and running the project's tests. Needs neither VS Code nor Ollama: both have a small stand-in here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chatPanel, ollama, project, until } from './panel.mjs';
const require = createRequire(import.meta.url);
const { failures, runTests, testCommand } = require('../out/tests.js');

const never = new AbortController().signal;
const scripts = s => ({ 'package.json': { scripts: s } });

test('the test command comes from the project, and the scripts behind it are shown', async t => {
  const command = files => testCommand(project(t, files));
  assert.deepEqual(await command(scripts({ pretest: 'tsc', test: 'node --test' })), { command: 'npm test', scripts: 'pretest: tsc\ntest: node --test' });
  assert.equal((await command({ ...scripts({ test: 'x' }), 'pnpm-lock.yaml': '' })).command, 'pnpm test');
  assert.equal((await command({ ...scripts({ test: 'x' }), 'yarn.lock': '' })).command, 'yarn test');
  assert.equal((await command({ ...scripts({ test: 'x' }), 'bun.lock': '' })).command, 'bun run test');
  assert.deepEqual(await command({ 'Cargo.toml': '' }), { command: 'cargo test', scripts: '' });
  assert.equal((await command({ 'go.mod': '', ...scripts({ build: 'x' }) })).command, 'go test ./...');
  for (const none of [{}, scripts({ test: 'echo "Error: no test specified" && exit 1' }), scripts({ build: 'x' }), { 'package.json': 'null' }, { 'package.json': '{ broken' }])
    assert.equal(await command(none), undefined);
});

test('tests run in the project, and their result and output come back', async t => {
  const root = project(t, {
    'pass.js': 'console.log("\\x1b[32mfine\\x1b[0m", process.env.CI, process.env.VSCODE_X, require("fs").existsSync("pass.js"))',
    'fail.js': 'console.error("1 is not 2"); process.exit(3)',
  });
  process.env.VSCODE_X = 'x';
  t.after(() => { delete process.env.VSCODE_X; });
  assert.deepEqual(await runTests('node pass.js', root, never), { state: 'passed', output: 'fine true undefined true' });
  assert.deepEqual(await runTests('node fail.js', root, never), { state: 'failed', output: '1 is not 2' });
  assert.equal((await runTests('no-such-program-here', root, never)).state, 'failed');
});

test('stopping or running out of time ends the tests and what they started', async t => {
  // The outer program starts another one, which keeps writing to a file for as long as it lives.
  const root = project(t, {
    'inner.js': 'setInterval(() => require("fs").appendFileSync("alive", "."), 20)',
    'outer.js': 'console.log("begin"); require("child_process").spawn(process.execPath, ["inner.js"], { stdio: "inherit" }); setInterval(() => {}, 1000)',
    'leaves.js': 'require("child_process").spawn(process.execPath, ["inner.js"], { stdio: "inherit" }).unref(); console.log("done"); setTimeout(() => process.exit(0), 300)',
  });
  const alive = path.join(root, 'alive');
  const isDead = async () => {
    await new Promise(r => setTimeout(r, 300));
    const { size } = fs.statSync(alive);
    await new Promise(r => setTimeout(r, 300));
    assert.equal(fs.statSync(alive).size, size, 'nothing is left running');
    fs.rmSync(alive);
  };
  const stop = new AbortController();
  const stopped = runTests('node outer.js', root, stop.signal);
  await until(() => fs.existsSync(alive));
  stop.abort();
  assert.deepEqual(await stopped, { state: 'stopped', output: 'begin' });
  await isDead();

  assert.equal((await runTests('node outer.js', root, never, 1500)).state, 'late');
  await isDead();

  // On Windows a program that outlives its parent can't be found again, so there only the result is checked.
  if (process.platform === 'win32') return;
  assert.deepEqual(await runTests('node leaves.js', root, never), { state: 'passed', output: 'done' });
  await isDead();
});

test('the model gets the lines about failures from a long output', () => {
  assert.equal(failures('short'), 'short');
  const passing = from => Array.from({ length: 200 }, (_, i) => `ok ${from + i} - handles errors`).join('\n');
  const text = failures(`${passing(1)}\nnot ok 201 - adds\n  expected: 4\n  actual: 0\n${passing(202)}\n# fail 1`);
  assert.match(text, /^not ok 201 - adds\n {2}expected: 4\n {2}actual: 0\n/);
  assert.match(text, /# fail 1$/);
  assert.ok(text.length <= 3010);
});

test('after an approved edit the chat offers the tests, runs them only on a yes, and tells the model once', async t => {
  const root = project(t, { 'a.js': 'let n = 1;', 'run.js': 'require("fs").appendFileSync("ran", "x"); console.log("n is wrong"); process.exit(1)', ...scripts({ test: 'node run.js' }) });
  const ran = () => fs.existsSync(path.join(root, 'ran')) ? fs.readFileSync(path.join(root, 'ran'), 'utf8').length : 0;
  const { baseUrl, requests, replies } = await ollama(t);
  const { chat, posts, last, count } = chatPanel(t, root, baseUrl);
  const says = { content: 'Done.' };
  const edit = (from, to) => ({ content: '', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'a.js', old_text: `n = ${from}`, new_text: `n = ${to}` } } }] });
  const asked = () => requests.at(-1).messages.findLast(m => m.role === 'user').content;
  const idle = () => until(() => !last('busy').busy);

  replies.push(says);
  await chat.ask('What is n?');
  assert.equal(count('offerTests'), 0, 'no edit, no offer');

  chat.approve = false;
  replies.push(edit(1, 2), says);
  await chat.ask('Make it 2');
  assert.equal(count('offerTests'), 0, 'a rejected edit, no offer');
  chat.approve = true;

  // Two edits in one request give one offer, after the last reply.
  replies.push(edit(1, 2), edit(2, 3), says);
  await chat.ask('Make it 2, then 3');
  assert.equal(count('offerTests'), 1);
  assert.equal(posts.at(-1).type, 'offerTests');
  assert.deepEqual([last('offerTests').command, last('offerTests').scripts], ['npm test', 'test: node run.js']);

  const first = last('offerTests').id;
  chat.receive({ type: 'decide', id: first, approved: false });
  chat.receive({ type: 'decide', id: first, approved: true });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(ran(), 0, 'a no stays a no');

  // Sending another message is a no as well.
  replies.push(edit(3, 4), says, says);
  await chat.ask('Make it 4');
  const second = last('offerTests').id;
  await chat.ask('Thanks');
  assert.deepEqual(last('decided'), { type: 'decided', id: second, approved: false });
  chat.receive({ type: 'decide', id: second, approved: true });
  assert.equal(count('offerTests'), 2, 'and it is not offered again without a new edit');
  assert.equal(ran(), 0);

  replies.push(edit(4, 5), says, says, says);
  await chat.ask('Make it 5');
  chat.receive({ type: 'decide', id: last('offerTests').id, approved: true });
  await idle();
  assert.equal(ran(), 1);
  assert.equal(last('toolEnd').ok, false);
  assert.match(last('toolEnd').output, /n is wrong/);
  assert.match(last('notice').text, /^The tests failed\./);
  await chat.ask('Fix it');
  assert.match(asked(), /^Fix it\n\n\[After your last change the user ran "npm test"\. The tests failed\. Output:\n[^]*n is wrong/);
  await chat.ask('Thanks');
  assert.equal(asked(), 'Thanks', 'the model hears it once');

  // A new chat takes the offer back.
  replies.push(edit(5, 6), says);
  await chat.ask('Make it 6');
  await chat.newChat();
  assert.equal(posts.at(-1).type, 'clear');
  chat.receive({ type: 'decide', id: last('offerTests').id, approved: true });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(ran(), 1);
});
