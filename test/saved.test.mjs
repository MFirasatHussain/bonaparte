// Keeping the chat for the next session. VS Code and Ollama have a small stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { chatPanel, ollama, project, until } from './panel.mjs';
const require = createRequire(import.meta.url);
const { earlierChats, loadChat, pruneChats, record, saveChat, shelveChat } = require('../out/saved.js');

const says = content => ({ content });
const calls = (name, args) => ({ content: '', tool_calls: [{ function: { name, arguments: args } }] });
const edit = calls('edit_file', { path: 'a.js', old_text: 'n = 1', new_text: 'n = 2' });

/** A project, and a function that starts VS Code on it. Each start is a new session. */
async function setup(t) {
  const root = project(t, { 'a.js': `let n = 1;\n${'// filler\n'.repeat(60)}` });
  const file = path.join(project(t, {}), 'storage', 'chat.json'); // VS Code doesn't create the folder.
  const model = await ollama(t);
  return { root, file, ...model, open: () => chatPanel(t, root, model.baseUrl, file) };
}

test('after a restart the panel shows the last chat, and the model still knows it', async t => {
  const { root, file, requests, replies, open } = await setup(t);
  const first = open();
  first.chat.receive({ type: 'ready' });
  assert.equal(first.count('restore'), 0, 'nothing to show yet');
  replies.push(calls('read_file', { path: 'a.js' }), edit, says('Done.'));
  await first.chat.ask('Make n 2');

  const second = open();
  second.chat.receive({ type: 'ready' });
  const { posts, busy } = second.last('restore');
  assert.equal(busy, false);
  assert.deepEqual(posts.filter(p => p.type !== 'usage').map(p => p.type), ['user', 'tool', 'toolEnd', 'tool', 'approval', 'decided', 'toolEnd', 'text']);
  assert.equal(posts[0].text, 'Make n 2');
  assert.match(second.last('notice').text, /^This is your last chat/);
  assert.ok(second.chat.nextId > Number(posts.find(p => p.type === 'approval').id), 'an old card can never answer a new one');

  replies.push(says('2'));
  await second.chat.ask('What is n now?');
  const sent = requests.at(-1).messages;
  assert.deepEqual(sent.map(m => m.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'user']);
  assert.match(sent[3].content, /^\[Output removed/, 'a file it read earlier may have changed');
  assert.match(sent[5].content, /^The user approved/);

  // The panel loads again in the same session: the whole chat is there, without the message about the last chat.
  second.chat.receive({ type: 'ready' });
  assert.equal(second.last('restore').posts.filter(p => p.type === 'user').length, 2);
  assert.equal(second.posts.filter(p => p.text?.startsWith('This is your last chat')).length, 1);
  assert.ok(!second.last('restore').posts.some(p => p.text?.startsWith('This is your last chat')));

  await second.chat.newChat();
  assert.ok(!fs.existsSync(file), 'the next session starts with the new chat');
  const third = open();
  third.chat.receive({ type: 'ready' });
  assert.equal(third.count('restore'), 0);
  assert.match(fs.readFileSync(path.join(root, 'a.js'), 'utf8'), /^let n = 2;/);
  assert.deepEqual(fs.readdirSync(root), ['a.js'], 'nothing is written to the project');
});

test('closing VS Code during a request keeps the chat up to there, and saves no edit', async t => {
  const { root, requests, replies, open } = await setup(t);
  const first = open();
  replies.push(says('Hello.'), calls('read_file', { path: 'a.js' })); // Then the model is still at work.
  await first.chat.ask('Hi');
  const asked = first.chat.ask('Make n 2');
  await until(() => requests.length === 3);
  await first.chat.close();
  await asked;

  const second = open();
  second.chat.receive({ type: 'ready' });
  assert.deepEqual(second.last('restore').posts.filter(p => p.type === 'user').map(p => p.text), ['Hi', 'Make n 2']);
  replies.push(edit);
  second.chat.approve = false;
  const waiting = second.chat.ask('Go on');
  await until(() => requests.length === 5);
  assert.deepEqual(requests[3].messages.map(m => m.role), ['system', 'user', 'assistant', 'user', 'assistant', 'tool', 'user']);
  await second.chat.close();
  await waiting;
  assert.match(fs.readFileSync(path.join(root, 'a.js'), 'utf8'), /^let n = 1;/);
});

test('a test result that the model has not seen yet survives a restart', async t => {
  const { root, requests, replies, open } = await setup(t);
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "console.log(41); process.exit(1)"' } }));
  const first = open();
  replies.push(edit, says('Done.'));
  await first.chat.ask('Make n 2');
  first.chat.receive({ type: 'decide', id: first.last('offerTests').id, approved: true });
  await until(() => !first.last('busy').busy);
  const second = open();
  replies.push(says('Ok.'));
  await second.chat.ask('Fix it');
  assert.match(requests.at(-1).messages.at(-1).content, /^Fix it[^]*The tests failed[^]*41/);
});

test('a damaged file starts a new chat, and a chat that cannot be saved still works', async t => {
  const { file, replies, open } = await setup(t);
  const good = { version: 1, posts: [{ type: 'user', text: 'x' }], agent: { messages: [], earlier: [], changed: [], charsPerToken: 3 }, tested: '', nextId: 4 };
  saveChat(file, good);
  assert.deepEqual(loadChat(file), good);
  for (const bad of ['', '{"version":1', 'null', ...[{ version: 2 }, { posts: [null] }, { nextId: undefined }, { agent: null }, { agent: { ...good.agent, messages: [{}] } }].map(b => JSON.stringify({ ...good, ...b }))]) {
    fs.writeFileSync(file, bad);
    const { chat, count } = open();
    chat.receive({ type: 'ready' });
    assert.equal(count('restore'), 0, bad);
    assert.equal(chat.nextId, 1, bad);
  }
  fs.rmSync(file);
  fs.mkdirSync(path.join(file, 'in the way'), { recursive: true });
  const { chat, posts, last } = open();
  replies.push(says('Hello.'), says('Hello.'));
  await chat.ask('Hi');
  await chat.ask('Hi');
  assert.equal(posts.filter(p => p.type === 'notice' && /^This chat can't be kept/.test(p.text)).length, 1, 'said once');
  assert.equal(last('busy').busy, false);
});

test('a new chat keeps the one before it, and an earlier chat can be opened and deleted', async t => {
  const { file, requests, replies, open } = await setup(t);
  const { chat, posts, shown, last } = open();
  const labels = () => { chat.chooseChat(); return shown.pick.items.map(i => i.label); };
  chat.chooseChat();
  assert.match(shown.messages.at(-1), /^There are no earlier chats/);

  replies.push(says('One.'), edit, says('Two.'), says('Three.'));
  await chat.ask('First\n  chat');
  await chat.newChat();
  await chat.newChat(); // An empty chat is not kept.
  await chat.ask('What does $(document) do?');
  const { nextId } = chat;
  await chat.newChat();
  await chat.ask('Third');
  assert.deepEqual(labels(), ['What does \\$(document) do?', 'First chat'], 'newest first, without the current one');

  const from = posts.length;
  shown.pick.choose(1);
  await until(() => last('restore'));
  assert.equal(shown.pick.open, false);
  assert.deepEqual(posts.slice(from).map(p => p.type), ['clear', 'restore'], 'the page drops the chat before it');
  assert.deepEqual(last('restore').posts.filter(p => p.type !== 'usage').map(p => p.text), ['First\n  chat', 'One.']);
  assert.equal(chat.nextId, nextId, 'IDs are not used twice');
  assert.deepEqual(labels(), ['Third', 'What does \\$(document) do?'], 'the two chats changed places');

  replies.push(says('Four.'));
  await chat.ask('Go on');
  assert.deepEqual(requests.at(-1).messages.slice(1).map(m => m.content.split('\n')[0]), ['First', 'One.', 'Go on'], 'the model knows this chat and no other');
  const next = open(); // VS Code starts again.
  next.chat.receive({ type: 'ready' });
  assert.equal(next.last('restore').posts.findLast(p => p.type === 'text').text, 'Four.');

  next.chat.chooseChat();
  next.shown.pick.trash(0);
  assert.deepEqual(next.shown.pick.items.map(i => i.label), ['What does \\$(document) do?']);
  next.shown.pick.trash(0);
  assert.equal(next.shown.pick.open, false, 'nothing left to choose');
  assert.deepEqual(earlierChats(file), []);
  assert.ok(loadChat(file), 'the current chat is still there');
});

test('opening an earlier chat stops the request, and a chat that cannot be read changes nothing', async t => {
  const { root, file, requests, replies, open } = await setup(t);
  const { chat, shown, last, count } = open();
  replies.push(says('One.'), edit);
  await chat.ask('First');
  await chat.newChat();
  const asked = chat.ask('Make n 2');
  await until(() => requests.length === 3); // The edit was approved, and the model is at work again.
  chat.chooseChat();
  shown.pick.choose(0);
  await asked;
  await until(() => last('restore'));
  assert.equal(last('restore').busy, false);
  assert.equal(count('offerTests'), 0);
  assert.match(fs.readFileSync(path.join(root, 'a.js'), 'utf8'), /^let n = 2;/);
  const [stopped] = earlierChats(file);
  assert.equal(stopped.title, 'Make n 2');
  assert.equal(loadChat(stopped.file).posts.at(-1).text, 'Stopped.');

  chat.chooseChat();
  const good = loadChat(stopped.file);
  for (const bad of ['{', JSON.stringify({ ...good, agent: null })]) {
    fs.writeFileSync(stopped.file, bad);
    const before = [count('clear'), shown.messages.length];
    shown.pick.choose(0);
    await until(() => shown.messages.length > before[1]);
    assert.equal(count('clear'), before[0]);
    assert.equal(loadChat(file).posts[0].text, 'First');
  }
  assert.ok(fs.existsSync(stopped.file));
});

test('only the newest earlier chats are kept', t => {
  const file = path.join(project(t, {}), 'chat.json');
  for (let i = 0; i < 5; i++) {
    saveChat(file, { version: 1, posts: [{ type: 'user', text: `${i}` }], agent: {}, tested: '', nextId: 1 });
    fs.utimesSync(file, 1000 + (i * 7) % 5, 1000 + (i * 7) % 5); // Ages 0, 2, 4, 1, 3
    shelveChat(file);
  }
  pruneChats(file, 3);
  assert.deepEqual(earlierChats(file).map(c => c.title), ['2', '4', '1']);
});

test('what is kept of the page: whole replies, one usage, and whole requests when it gets too long', () => {
  const all = (posts, max) => posts.reduce((list, p) => record(list, p, max), []);
  assert.deepEqual(all([{ type: 'busy' }, { type: 'text', text: 'a' }, { type: 'usage', used: 1 }, { type: 'thinking' }, { type: 'usage', used: 2 }, { type: 'text', text: 'b' }, { type: 'text', text: 'c' }]),
    [{ type: 'text', text: 'a' }, { type: 'usage', used: 2 }, { type: 'text', text: 'bc' }]);
  const long = all(Array.from({ length: 40 }, (_, i) => [{ type: 'user', text: `${i}` }, { type: 'tool' }, { type: 'toolEnd' }]).flat(), 30);
  assert.ok(long.length <= 33);
  assert.equal(long[0].type, 'user');
  assert.equal(long.at(-3).text, '39');
});
