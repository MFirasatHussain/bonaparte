import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { walk } from './tools';

/** One thing that should be true: an expression that uses what `file` exports, and what it should give. */
export interface Check {
  file: string;
  expression: string;
  expected: string;
  /** How far a number may be off. */
  tolerance?: number;
}

export interface CheckResult {
  /** "error" means the check itself could not run, so it says nothing about the code. */
  state: 'pass' | 'wrong' | 'error';
  detail: string;
}

const TIMEOUT = 5000;
const MAX_FILES = 5000;
const MAX_COPY = 50_000_000; // Bytes. The copy goes on the system drive.
const MIN_FREE = 2_000_000_000;
const PREFIX = 'bonaparte-';
const PRIVATE = /^\.env|\.(pem|key|pfx|p12)$/i;
const MARK = '\u0001bonaparte\u0001';

export const canCheck = (file: string) => /\.[cm]?[jt]s$/i.test(file) && !/\.d\.[cm]?ts$/i.test(file);

// Runs in a separate process that can only read the copy. Started with the paths and the checks as arguments.
const RUNNER = `
import module from 'node:module';
import net from 'node:net';
import dgram from 'node:dgram';
import path from 'node:path';
import { inspect } from 'node:util';
import { pathToFileURL } from 'node:url';
const [, , copy, realRoot, json] = process.argv;
let wasBlocked = false;
const blocked = () => { wasBlocked = true; throw new Error('Checks cannot use the network.'); };
net.Socket.prototype.connect = blocked;
net.Server.prototype.listen = blocked;
dgram.Socket.prototype.send = blocked;
dgram.Socket.prototype.bind = blocked;

// Finds TypeScript files imported without their extension, and packages in the real project's node_modules.
module.registerHooks?.({ resolve(name, context, next) {
  try { return next(name, context); } catch (error) {
    const local = name.startsWith('.');
    const tries = local ? [name + '.ts', name + '.js', name.replace(/js$/, 'ts'), name + '/index.ts', name + '/index.js'] : [name];
    const from = local ? context : { ...context, parentURL: pathToFileURL(path.join(realRoot, 'node_modules', 'x.js')).href };
    for (const t of tries) try { return next(t, from); } catch {}
    throw error;
  }
} });

const show = v => inspect(v, { depth: 4, maxArrayLength: 20, maxStringLength: 400, breakLength: 160 }).slice(0, 700);
function same(a, b, off) {
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b) || a === b || Math.abs(a - b) <= off;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return a === b;
  if (Array.isArray(a) !== Array.isArray(b) || a.constructor?.name !== b.constructor?.name) return false;
  if (a instanceof Date) return +a === +b;
  if (a instanceof Map || a instanceof Set) return same([...a], [...b], off);
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => k in b && same(a[k], b[k], off));
}
/** The first call in an expression without what follows it: f(1).at(-1) gives f(1). */
function firstCall(code) {
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '(') depth++;
    else if (code[i] === ')' && --depth === 0) return i < code.trimEnd().length - 1 ? code.slice(0, i + 1) : undefined;
  }
}

const { checks } = JSON.parse(json);
let state = 'pass';
const lines = [];
try {
  for (const c of checks) {
    const loaded = await import(pathToFileURL(path.join(copy, c.file)).href);
    const all = { ...loaded };
    const inner = loaded.default;
    if (inner && (typeof inner === 'object' || typeof inner === 'function')) Object.assign(all, inner);
    const names = Object.keys(all).filter(n => /^[A-Za-z_$][\\w$]*$/.test(n) && n !== 'default' && n !== 'm');
    const evaluate = code => new Function('m', ...names, 'return (' + code + '\\n)')(all, ...names.map(n => all[n]));
    let expected;
    try { expected = new Function('return (' + c.expected + '\\n)')(); } catch (e) { throw new Error('"expected" is not a plain value: ' + e.message); }
    let actual, threw;
    try { actual = await evaluate(c.expression); } catch (e) { threw = e; }
    if (threw) {
      // A name that doesn't exist is the check's mistake. Any other error comes from the code.
      if (threw instanceof SyntaxError || threw instanceof ReferenceError || /is not a function/.test(threw.message)) throw new Error(threw.message + '. ' + c.file + ' exports: ' + (names.join(', ') || 'nothing'));
      if (threw.code === 'ERR_ACCESS_DENIED' || wasBlocked) throw new Error('This code uses files, programs or the network, which checks cannot do.');
      state = 'wrong';
      lines.push(c.expression + ' failed with ' + threw + '. It should give ' + show(expected));
      continue;
    }
    if (same(actual, expected, Math.max(c.tolerance || 0, 1e-9))) { lines.push(c.expression + ' gives ' + show(actual) + ', which is right'); continue; }
    state = 'wrong';
    lines.push(c.expression + ' gives ' + show(actual) + ' but should give ' + show(expected));
    const call = firstCall(c.expression);
    if (call) try { lines.push('For reference, ' + call + ' gives ' + show(await evaluate(call))); } catch {}
  }
} catch (e) {
  state = 'error';
  lines.length = 0;
  lines.push(String(e?.message ?? e).split('\\n')[0]);
}
process.stdout.write('${MARK}' + JSON.stringify({ state, detail: lines.join('\\n') }) + '\\n', () => process.exit(0));
`;

/** Removes copies that were left behind when VS Code was closed during a check. */
async function removeOld(temp: string) {
  for (const name of await fs.readdir(temp)) {
    if (!/^bonaparte-\w{6}$/.test(name)) continue;
    const old = path.join(temp, name);
    const info = await fs.lstat(old).catch(() => undefined);
    if (info?.isDirectory() && Date.now() - info.mtimeMs > 3_600_000) await fs.rm(old, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * A temporary copy of the project in which fixes are tried out. The user's own files are never touched.
 * Checks run in a Node process that can read only this copy and the project's packages, and can't write files,
 * start programs or use the network. That stops accidents. It is not a wall against hostile code, so the user is asked first.
 */
export class Trial {
  private constructor(private readonly base: string, private readonly root: string, private readonly runtime: string) {}

  private get copy() { return path.join(this.base, 'project'); }

  static async create(root: string, runtime: string, signal: AbortSignal): Promise<Trial> {
    const temp = await fs.realpath(os.tmpdir());
    await removeOld(temp);
    const disk = await fs.statfs(temp);
    if (disk.bavail * disk.bsize < MIN_FREE) throw new Error('The drive for temporary files is almost full, so the fix was not tested. Free some space and try again.');
    const base = await fs.mkdtemp(path.join(temp, PREFIX));
    const trial = new Trial(base, await fs.realpath(root), runtime);
    try {
      let count = 0;
      let bytes = 0;
      for await (const file of walk(root)) {
        signal.throwIfAborted();
        const { size } = await fs.stat(file);
        if (PRIVATE.test(path.basename(file)) || size > 1_000_000) continue;
        bytes += size;
        if (++count > MAX_FILES || bytes > MAX_COPY) throw new Error('The project is too big to copy for a check.');
        const target = path.join(trial.copy, path.relative(root, file));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.copyFile(file, target);
      }
      await fs.writeFile(path.join(base, 'run.mjs'), RUNNER);
      return trial;
    } catch (e) {
      await trial.dispose();
      throw e;
    }
  }

  /** `relative` must already be known to be inside the workspace. */
  async write(relative: string, content: string) {
    const file = path.join(this.copy, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }

  run(checks: Check[], signal: AbortSignal): Promise<CheckResult> {
    return new Promise((resolve, reject) => {
      const readable = [this.base, path.join(this.root, 'node_modules')].map(p => `--allow-fs-read=${p}${path.sep}*`);
      const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: '1' }; // The user's own variables may hold secrets.
      for (const name of ['SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'TZ', 'LANG']) if (process.env[name]) env[name] = process.env[name];
      const child = spawn(this.runtime, ['--permission', ...readable, '--experimental-transform-types', '--no-warnings',
        path.join(this.base, 'run.mjs'), this.copy, this.root, JSON.stringify({ checks })],
        { cwd: this.copy, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      let late = false;
      const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, TIMEOUT);
      const stop = () => child.kill('SIGKILL');
      signal.addEventListener('abort', stop);
      if (signal.aborted) stop();
      child.stdout.on('data', d => { if (out.length < 200_000) out += d; });
      child.stderr.on('data', d => { if (err.length < 20_000) err += d; });
      child.on('error', reject);
      child.on('close', () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', stop);
        if (signal.aborted) return reject(signal.reason);
        if (late) return resolve({ state: 'wrong', detail: `${checks[0].expression} didn't finish within ${TIMEOUT / 1000} seconds. The code may loop forever.` });
        const line = out.split('\n').find(l => l.includes(MARK));
        if (line) return resolve(JSON.parse(line.slice(line.indexOf(MARK) + MARK.length)));
        resolve({ state: 'error', detail: err.split('\n').find(l => /Error|bad option/.test(l))?.trim() ?? 'The check could not run.' });
      });
    });
  }

  async dispose() {
    await fs.rm(this.base, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
