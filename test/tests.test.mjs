// Offering and running the project's tests. Needs neither VS Code nor Ollama: both have a small stand-in here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { failures, runTests, testCommand } = require('../out/tests.js');

const never = new AbortController().signal;
function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaparte-tests-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), typeof content === 'string' ? content : JSON.stringify(content));
  return root;
}
const scripts = s => ({ 'package.json': { scripts: s } });
const until = async (what, ms = 10_000) => { for (const end = Date.now() + ms; !what();) { assert.ok(Date.now() < end, 'took too long'); await new Promise(r => setTimeout(r, 20)); } };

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

/** The chat panel's own code, on a stand-in for VS Code that saves files and opens nothing. */
function chatPanel(t, root, baseUrl) {
  const uri = file => ({ scheme: 'file', fsPath: file, toString: () => file });
  const folder = { uri: uri(root), index: 0 };
  const vscode = {
    EventEmitter: class { fire() {} },
    Uri: { file: uri, from: uri },
    Range: class {},
    WorkspaceEdit: class { replace(u, _, text) { this.apply = () => fs.writeFileSync(u.fsPath, text); } },
    commands: { executeCommand: async () => {} },
    languages: { getDiagnostics: () => [], onDidChangeDiagnostics: () => ({ dispose() {} }) },
    window: { showTextDocument: async () => {}, tabGroups: { all: [], close: async () => {} } },
    workspace: {
      workspaceFolders: [folder],
      getConfiguration: () => ({ get: (key, other) => key === 'baseUrl' ? baseUrl : other }),
      openTextDocument: async u => ({ getText: () => fs.readFileSync(u.fsPath, 'utf8'), positionAt: () => 0, save: async () => true }),
      applyEdit: async e => { e.apply(); return true; },
    },
  };
  const load = Module._load;
  Module._load = (name, ...rest) => name === 'vscode' ? vscode : load(name, ...rest);
  t.after(() => { Module._load = load; });
  const { ChatView } = require('../out/extension.js');
  const chat = new ChatView(uri(root), uri(root));
  chat.guard.watch = () => {}; // The free memory of the PC that runs this must not matter.
  chat.newErrors = async () => []; // The real one waits 2 seconds for the editor.
  const posts = [];
  chat.post = m => { posts.push(m); if (m.type === 'approval') setImmediate(() => chat.receive({ type: 'decide', id: m.id, approved: chat.approve !== false })); };
  return { chat, posts, last: type => posts.findLast(m => m.type === type), count: type => posts.filter(m => m.type === type).length };
}

test('after an approved edit the chat offers the tests, runs them only on a yes, and tells the model once', async t => {
  const root = project(t, { 'a.js': 'let n = 1;', 'run.js': 'require("fs").appendFileSync("ran", "x"); console.log("n is wrong"); process.exit(1)', ...scripts({ test: 'node run.js' }) });
  const ran = () => fs.existsSync(path.join(root, 'ran')) ? fs.readFileSync(path.join(root, 'ran'), 'utf8').length : 0;
  const requests = [];
  let replies = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    res.end(JSON.stringify({ message: replies.shift(), done: true }) + '\n');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { chat, posts, last, count } = chatPanel(t, root, `http://127.0.0.1:${server.address().port}`);
  const says = { content: 'Done.' };
  const edit = (from, to) => ({ content: '', tool_calls: [{ function: { name: 'edit_file', arguments: { path: 'a.js', old_text: `n = ${from}`, new_text: `n = ${to}` } } }] });
  const asked = () => requests.at(-1).messages.findLast(m => m.role === 'user').content;
  const idle = () => until(() => !last('busy').busy);

  replies = [says];
  await chat.ask('What is n?');
  assert.equal(count('offerTests'), 0, 'no edit, no offer');

  chat.approve = false;
  replies = [edit(1, 2), says];
  await chat.ask('Make it 2');
  assert.equal(count('offerTests'), 0, 'a rejected edit, no offer');
  chat.approve = true;

  // Two edits in one request give one offer, after the last reply.
  replies = [edit(1, 2), edit(2, 3), says];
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
  replies = [edit(3, 4), says, says];
  await chat.ask('Make it 4');
  const second = last('offerTests').id;
  await chat.ask('Thanks');
  assert.deepEqual(last('decided'), { type: 'decided', id: second, approved: false });
  chat.receive({ type: 'decide', id: second, approved: true });
  assert.equal(count('offerTests'), 2, 'and it is not offered again without a new edit');
  assert.equal(ran(), 0);

  replies = [edit(4, 5), says, says, says];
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
  replies = [edit(5, 6), says];
  await chat.ask('Make it 6');
  await chat.newChat();
  assert.equal(posts.at(-1).type, 'clear');
  chat.receive({ type: 'decide', id: last('offerTests').id, approved: true });
  await new Promise(r => setTimeout(r, 200));
  assert.equal(ran(), 1);
});
