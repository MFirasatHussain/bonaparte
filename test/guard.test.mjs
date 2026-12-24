// The memory guard for Fast, with made-up memory and disk numbers: node --test test/guard.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { MemoryGuard, isLocal } = require('../out/guard.js');
const { unload } = require('../out/ollama.js');
globalThis.fetch = () => new Promise(() => {}); // As under the F5 debugger.

const wait = ms => new Promise(r => setTimeout(r, ms));

function setup(t, over = {}) {
  const pc = { memory: 8e9, disk: 50e9, busy: true, loaded: true, checks: 0, ...over };
  const did = [];
  const guard = new MemoryGuard({ freeMemory: async () => { pc.checks++; if (pc.broken) throw new Error('no'); return pc.memory; }, freeDisk: () => pc.disk }, {
    busy: () => pc.busy,
    free: async () => { if (!pc.loaded) return false; pc.loaded = false; did.push('free'); return true; },
    stop: () => { pc.busy = false; did.push('stop'); },
    tell: text => did.push(text),
  });
  Object.assign(guard, { busyMs: 10, idleMs: 10 });
  t.after(() => guard.rest());
  return { pc, did, guard };
}

test('does nothing while there is room, or when the memory is unknown', async t => {
  for (const memory of [8e9, undefined]) {
    const { did, guard, pc } = setup(t, { memory });
    guard.watch();
    await wait(60);
    assert.deepEqual(did, []);
    assert.ok(pc.checks > 1);
  }
});

test('unloads without stopping the reply when memory or disk space is low', async t => {
  for (const [over, text] of [[{ memory: 1.5e9 }, /only 1\.5 GB of memory/], [{ disk: 4e9 }, /system drive has only 4\.0 GB/]]) {
    const { did, guard, pc } = setup(t, over);
    guard.watch();
    await wait(30);
    pc.loaded = true; // The next step loads it again. It isn't unloaded over and over.
    await wait(60);
    assert.equal(did.length, 2);
    assert.equal(did[0], 'free');
    assert.match(did[1], text);
    assert.ok(pc.busy);
  }
});

test('stops the reply when memory or disk space is nearly gone, even right after an unload', async t => {
  for (const change of [{ memory: 0.5e9 }, { disk: 2e9 }]) {
    const { did, guard, pc } = setup(t, { memory: 1.5e9 });
    guard.watch();
    await wait(30);
    Object.assign(pc, change, { loaded: true });
    await wait(60);
    assert.deepEqual([did[2], did[4], did.length], ['stop', 'free', 5]);
    assert.match(did[3], /stopped this reply/);
  }
});

test('says nothing when there is no model to unload, and survives a failed check', async t => {
  const { did, guard, pc } = setup(t, { memory: 0.5e9, busy: false, loaded: false, broken: true });
  guard.watch();
  await wait(40);
  pc.broken = false;
  await wait(40);
  assert.deepEqual(did, []);
  assert.ok(pc.checks > 3);
});

test('stops checking when told to, and after the model has been idle', async t => {
  const a = setup(t), b = setup(t, { busy: false });
  a.guard.watch();
  a.guard.watch(); // Only one watch runs.
  a.guard.rest();
  b.guard.watchMs = 30;
  b.guard.watch();
  await wait(100);
  const seen = [a.pc.checks, b.pc.checks];
  await wait(60);
  assert.deepEqual([a.pc.checks, b.pc.checks], seen);
  assert.equal(seen[0], 2);
});

test('only guards an Ollama on this PC', () => {
  for (const url of ['http://127.0.0.1:11434', 'http://localhost:11434/', 'http://[::1]:11434']) assert.ok(isLocal(url), url);
  for (const url of ['http://192.168.1.5:11434', 'https://localhost.example.com', 'nonsense']) assert.ok(!isLocal(url), url);
});

test('unloads only a model that is loaded, because asking would load it', async t => {
  const calls = [];
  const server = http.createServer(async (q, w) => {
    let body = '';
    for await (const c of q) body += c;
    calls.push(q.url + body);
    w.end(q.url === '/api/ps' ? '{"models":[{"name":"a:latest"}]}' : '{}');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal(await unload(url, 'b'), false);
  assert.equal(await unload(url, 'a'), true);
  assert.deepEqual(calls, ['/api/ps', '/api/ps', '/api/generate{"model":"a","keep_alive":0}']);
});
