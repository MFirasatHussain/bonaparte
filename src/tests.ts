import { ChildProcess, execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

export interface TestCommand {
  command: string;
  /** What the project's own scripts make of that command, if it goes through any. */
  scripts: string;
}

export interface TestResult {
  state: 'passed' | 'failed' | 'late' | 'stopped';
  output: string;
}

const MAX_OUTPUT = 500_000;

/** How this project runs its tests, or undefined if it doesn't say. */
export async function testCommand(root: string): Promise<TestCommand | undefined> {
  const has = (name: string) => fs.access(path.join(root, name)).then(() => true, () => false);
  const scripts = await fs.readFile(path.join(root, 'package.json'), 'utf8').then(text => JSON.parse(text.replace(/^\uFEFF/, ''))?.scripts, () => undefined).catch(() => undefined);
  // "no test specified" is in the script that npm init writes, which only fails.
  if (typeof scripts?.test === 'string' && scripts.test.trim() && !scripts.test.includes('no test specified')) {
    const command = await has('pnpm-lock.yaml') ? 'pnpm test' : await has('yarn.lock') ? 'yarn test' : await has('bun.lock') || await has('bun.lockb') ? 'bun run test' : 'npm test';
    return { command, scripts: ['pretest', 'test', 'posttest'].filter(n => typeof scripts[n] === 'string').map(n => `${n}: ${scripts[n]}`).join('\n') };
  }
  if (await has('Cargo.toml')) return { command: 'cargo test', scripts: '' };
  if (await has('go.mod')) return { command: 'go test ./...', scripts: '' };
  return undefined;
}

/** Ends the command and everything it started. The shell alone would leave the tests running. */
function kill(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
  else try { process.kill(-child.pid, 'SIGKILL'); } catch { /* It has ended already. */ }
}

/** Runs a command from `testCommand` in the project itself. Only call this after the user agreed to it. */
export function runTests(command: string, root: string, signal: AbortSignal, timeout = 300_000): Promise<TestResult> {
  return new Promise(resolve => {
    if (signal.aborted) return resolve({ state: 'stopped', output: '' });
    // Without CI, some test runners keep waiting for file changes. VS Code's own variables can break programs that use Electron.
    const env: NodeJS.ProcessEnv = { ...process.env, CI: 'true' };
    for (const name of Object.keys(env)) if (/^(VSCODE_|ELECTRON_)/.test(name)) delete env[name];
    const child = spawn(command, { cwd: root, env, shell: true, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    let ended: 'late' | 'stopped' | undefined;
    const keep = (text: string) => { output = (output + text).slice(-MAX_OUTPUT); };
    child.stdout.setEncoding('utf8').on('data', keep);
    child.stderr.setEncoding('utf8').on('data', keep);
    const end = (why: 'late' | 'stopped') => { ended ??= why; kill(child); };
    const stop = () => end('stopped');
    const timer = setTimeout(() => end('late'), timeout);
    signal.addEventListener('abort', stop);
    let leftover: NodeJS.Timeout | undefined;
    const finish = (code: number | null) => {
      clearTimeout(timer);
      clearTimeout(leftover);
      signal.removeEventListener('abort', stop);
      resolve({ state: ended ?? (code === 0 ? 'passed' : 'failed'), output: stripVTControlCharacters(output).replace(/\r\n/g, '\n').trim() });
    };
    child.on('error', e => { keep(e.message); finish(null); });
    child.on('close', finish);
    // Something the tests left running can hold the output open, so this doesn't wait for it long.
    child.on('exit', code => { leftover = setTimeout(() => { kill(child); finish(code); }, 1000); });
  });
}

/** The part of a long output that says what failed, for the model: lines about failures with what follows them, then the end. */
export function failures(output: string): string {
  if (output.length <= 3000) return output;
  const lines = output.split('\n').map(l => l.slice(0, 300));
  const wanted = new Set<number>();
  lines.forEach((line, i) => {
    if (!/not ok|fail|error|panic|[✖✗✕×]/i.test(line) || /^\s*(ok\b|pass\b|[✔✓√]|# Subtest)/i.test(line)) return;
    for (let j = i; j < Math.min(i + 9, lines.length); j++) wanted.add(j);
  });
  const found = [...wanted].sort((a, b) => a - b).map(i => lines[i]).join('\n').slice(0, 2000);
  return `${found}\n…\n${output.slice(-1000)}`;
}
