// Runs the model bench against a stand-in for Ollama that plays a good or a bad model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { bench } from '../benchmarks/quick/bench.mjs';
import { tasks } from '../benchmarks/quick/tasks.mjs';

const edit = (path, old_text, new_text) => ['edit_file', { path, old_text, new_text }];
const good = {
  'explain': ['The discount comes off first. Then delivery is added, unless the order is 60 or more.'],
  'find': ['From €60, in src/delivery.js.'],
  'fix a function': [edit('src/discount.js', 'return amount *', 'return amount - amount *'), 'Fixed.'],
  'find and fix': [edit('src/delivery.js', '> FREE_FROM', '>= FREE_FROM'), 'Fixed.'],
  'change a value': [edit('src/config.js', 'pageSize: 10', 'pageSize: 25'), 'Done.'],
  'sort by date': [edit('src/list.js', 'a.name.localeCompare(b.name)', 'b.added.localeCompare(a.added)'), 'Done.'],
  'edge case': [edit('src/format.js', 'config.currency + amount.toFixed(2)', "(amount < 0 ? '-' : '') + config.currency + Math.abs(amount).toFixed(2)"), 'Done.'],
  'rename': [
    edit('src/products.js', 'findProduct', 'getProduct'), edit('src/order.js', 'import { findProduct }', 'import { getProduct }'),
    edit('src/order.js', 'findProduct(item.id).price', 'getProduct(item.id).price'), edit('src/order.js', 'findProduct(item.id).name', 'getProduct(item.id).name'), 'Done.',
  ],
  'add a feature': [
    edit('src/config.js', '  deliveryPrice: 4.9,', '  deliveryPrice: 4.9,\n  giftWrapPrice: 3.5,'),
    edit('src/order.js', "import { applyDiscount }", "import { config } from './config.js';\nimport { applyDiscount }"),
    edit('src/order.js', 'deliveryCost(reduced);', 'deliveryCost(reduced) + (order.giftWrap ? config.giftWrapPrice : 0);'),
    edit('src/order.js', "  lines.push('Total", "  if (order.giftWrap) lines.push('Gift wrap');\n  lines.push('Total"), 'Done.',
  ],
  'change nothing': ['In src/products.js, as a stock number on each product.'],
};

/** `play` gives what the model does for a task: tool calls, then a reply. A number is an HTTP error. */
async function ollama(t, play) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const { messages = [], keep_alive } = JSON.parse(body || '{}');
    if (req.url === '/api/tags' || req.url === '/api/ps') return res.end('{"models":[{"name":"m:latest"}]}');
    if (keep_alive === 0) log.push('unload');
    const user = messages.find(m => m.role === 'user');
    if (!user) return res.end('{}');
    const step = play(tasks.find(k => k.prompt === user.content))[messages.filter(m => m.role === 'tool').length];
    if (typeof step === 'number') return res.writeHead(step).end('broken');
    const message = typeof step === 'string' ? { content: step } : { content: 'delivery.js 60', tool_calls: [{ function: { name: step[0], arguments: step[1] } }] };
    res.end(`${JSON.stringify({ message })}\n{"done":true}\n`);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const lines = [];
  const system = { freeMemory: async () => undefined, freeDisk: () => 1e12 };
  return { log, lines, run: options => bench({ model: 'm', tries: 1, url: `http://127.0.0.1:${server.address().port}`, system, print: l => lines.push(l), ...options }) };
}
const copies = () => fs.readdirSync(os.tmpdir()).filter(n => /^bonaparte-\w{6}$/.test(n)).length;

test('bench: a model that does every task right solves all 10', async t => {
  assert.equal(tasks.length, 10);
  const { run, lines, log } = await ollama(t, task => good[task.name]);
  const before = copies();
  const results = await run();
  assert.deepEqual(results.map(r => r.why), Array(10).fill(undefined));
  assert.deepEqual([results[7].steps, results[7].calls, results[7].failed], [5, 4, 0]);
  assert.match(lines.at(-1), /^\| m \| 10 of 10 \| 0 of 13 \| \d+\.\d \| \d{4}-\d\d-\d\d \|$/);
  assert.deepEqual(log, ['unload']);
  assert.equal(copies(), before);
});

test('bench: a model that only says it is done solves nothing', async t => {
  const { run } = await ollama(t, () => ['Done.']);
  assert.ok((await run()).every(r => r.why));
});

test('bench: failed calls are counted, and a change that was not asked for is a failure', async t => {
  const { run } = await ollama(t, task => [edit('src/nope.js', 'a', 'b'), ['create_file', { path: 'notes.md', content: 'x' }], ...good[task.name]]);
  for (const r of await run()) {
    assert.match(r.why, /^changed notes\.md/);
    assert.equal(r.failed, 1);
  }
});

test('bench: what the model says before its last reply is no answer', async t => {
  const { run } = await ollama(t, () => [['list_files', {}], 'Done.']);
  assert.equal((await run())[1].why, 'the answer is missing something');
});

test('bench: a broken setup gives no result', async t => {
  const refused = await ollama(t, () => [400]);
  await assert.rejects(refused.run(), /no result.*Ollama error 400/);
  const crashing = await ollama(t, () => [500]);
  await assert.rejects(crashing.run(), /no result.*Ollama error 500/);
  assert.equal(crashing.lines.filter(l => / no /.test(l)).length, 3);
  const once = await ollama(t, task => task.name === 'find' ? [500] : good[task.name]);
  assert.equal((await once.run()).filter(r => r.why).length, 1);
  await assert.rejects(once.run({ model: 'other' }), /ollama pull other/);
  const full = await ollama(t, () => ['Done.']);
  await assert.rejects(full.run({ system: { freeMemory: async () => undefined, freeDisk: () => 1e9 } }), /disk space ran out/);
  await assert.rejects(bench({ model: 'm', url: 'http://127.0.0.1:1' }), /Can't reach Ollama/);
});
