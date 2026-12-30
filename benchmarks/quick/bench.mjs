// npm run bench -- --model <name> [--tries 3] [--url http://127.0.0.1:11434]
// Gives an Ollama model 10 small tasks through Bonaparte's own agent, on temporary copies. See docs/DEVELOPMENT.md.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { project, tasks } from './tasks.mjs';
const require = createRequire(import.meta.url);
const { Agent } = require('../../out/agent.js');
const { Trial } = require('../../out/check.js');
const { windows } = require('../../out/engine.js');
const { isLocal, MemoryGuard } = require('../../out/guard.js');
const { listModels, preload, unload } = require('../../out/ollama.js');
const { walk } = require('../../out/tools.js');

const LIMIT = 300; // Seconds for one task.
const SETTINGS = { contextLength: 16384, maxSteps: 25 }; // The defaults of the extension.

/** Why the task isn't solved, or undefined if it is. */
async function judge(task, before, root, reply, signal) {
  const after = {};
  for await (const file of walk(root)) after[path.relative(root, file).split(path.sep).join('/')] = await fs.readFile(file, 'utf8');
  const extra = Object.keys(after).filter(f => after[f] !== before[f] && !task.change?.includes(f));
  if (extra.length) return `changed ${extra.join(', ')}, which it shouldn't`;
  if (task.reply?.some(r => !r.test(reply))) return 'the answer is missing something';
  const left = task.gone && Object.keys(after).filter(f => task.gone.test(after[f]));
  if (left?.length) return `not done in ${left.join(', ')}`;
  if (!task.checks) return undefined;
  // The model's code runs in the same locked-down process that the extension uses for checks.
  const trial = await Trial.create(root, process.execPath, signal);
  try {
    const { state, detail } = await trial.run(task.checks, signal);
    if (/bad option/.test(detail)) throw new Error('This version of Node is too old for the bench. Install the newest Node 22 or later.');
    return state === 'pass' ? undefined : detail.split('\n').find(l => !l.endsWith('which is right'));
  } finally {
    await trial.dispose();
  }
}

/** One try at one task. */
async function attempt(task, config, stop) {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'bonaparte-')); // Copies with this name are cleaned up later if this is closed halfway.
  const result = { steps: 0, calls: 0, failed: 0 };
  try {
    const files = { ...project, ...task.files };
    for (const [name, text] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await fs.writeFile(path.join(root, name), text);
    }
    const host = {
      read: file => fs.readFile(file, 'utf8'),
      async propose({ file, after }) { // Approves everything, because these are only copies.
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, after);
        return true;
      },
    };
    let reply = '';
    const late = AbortSignal.timeout(LIMIT * 1000);
    const start = performance.now();
    try {
      await new Agent(host).run(task.prompt, { ...config, root }, {
        onWaiting() { result.steps++; reply = ''; },
        onText(text) { reply += text; },
        onToolStart() { result.calls++; },
        onToolEnd(ok) { if (!ok) result.failed++; },
        onNotice() {},
      }, AbortSignal.any([late, stop]));
    } catch (e) {
      stop.throwIfAborted();
      if (!late.aborted) result.error = e;
      result.why = late.aborted ? `not finished after ${LIMIT} seconds` : e.message;
    } finally {
      result.seconds = (performance.now() - start) / 1000;
    }
    result.why ??= await judge(task, files, root, reply, stop);
    return result;
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

export async function bench({ model, tries = 3, url = 'http://127.0.0.1:11434', system = windows, print = console.log }) {
  const models = await listModels(url).catch(() => { throw new Error(`Can't reach Ollama at ${url}. Start the Ollama app and try again.`); });
  if (!models.includes(model) && !models.includes(`${model}:latest`)) throw new Error(`The model ${model} isn't installed. Run: ollama pull ${model}`);

  const stop = new AbortController();
  let busy = true;
  const guard = new MemoryGuard(system, {
    busy: () => busy,
    free: () => unload(url, model),
    stop: () => stop.abort(new Error('Stopped, because memory or disk space ran out.')),
    tell: print,
  });
  if (isLocal(url)) guard.watch();
  const row = (...cells) => print(cells.map((c, i) => String(c).padEnd([16, 5, 8, 14, 7, 9][i] ?? 0)).join('').trimEnd());
  const results = [];
  let errors = 0;
  try {
    print(`Loading ${model}. This can take a minute or two.`);
    await preload(url, model, SETTINGS.contextLength, stop.signal);
    row('Task', 'Try', 'Solved', 'Failed calls', 'Steps', 'Seconds');
    for (let n = 1; n <= tries; n++) for (const task of tasks) {
      const r = await attempt(task, { ...SETTINGS, baseUrl: url, model }, stop.signal);
      results.push(r);
      row(task.name, n, r.why ? 'no' : 'yes', `${r.failed} of ${r.calls}`, r.steps, r.seconds.toFixed(1), r.why?.split('\n')[0].slice(0, 120) ?? '');
      // Ollama can fail on a badly written tool call, which counts against the model. Anything else would spoil the result.
      errors = r.error ? errors + 1 : 0;
      if (errors === 3 || /^Can't reach|^Ollama error 4/.test(r.error?.message)) throw new Error(`Stopped, so there is no result. ${r.error.message}`);
    }
  } catch (e) {
    stop.signal.throwIfAborted(); // Gives the reason instead of "aborted".
    throw e;
  } finally {
    busy = false;
    guard.rest();
    await unload(url, model).catch(() => {}); // Nothing watches the memory after this.
  }
  const sum = key => results.reduce((n, r) => n + r[key], 0);
  const today = new Date();
  const date = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(n => String(n).padStart(2, '0')).join('-');
  print('\nFor the table in ROADMAP.md:');
  print(`| ${model} | ${results.filter(r => !r.why).length} of ${results.length} | ${sum('failed')} of ${sum('calls')} | ${(sum('seconds') / results.length).toFixed(1)} | ${date} |`);
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(await fs.realpath(process.argv[1])).href) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: 'string' }, tries: { type: 'string' }, url: { type: 'string' } } });
    // PowerShell can swallow the "--", and then npm passes on only the values.
    const model = values.model ?? positionals[0];
    const tries = Number(values.tries ?? positionals[1] ?? 3);
    if (!model || !Number.isInteger(tries) || tries < 1) throw new Error('Use: npm run bench -- --model <name> [--tries 3]');
    await bench({ model, tries, url: values.url });
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
