import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { request } from './ollama';

const GB = 1e9;
export const STRONG_CONTEXT = 16384;

/** What the engine needs from the PC. Tests replace this. */
export interface System {
  command(): { file: string; args: string[]; env?: NodeJS.ProcessEnv; cwd?: string };
  /** Memory that programs can still ask for, including the page file. Undefined if it can't be read. */
  freeMemory(): Promise<number | undefined>;
  /** Free space on the drive with the page file. */
  freeDisk(): number;
  commandLine(pid: number): Promise<string>;
}

const powershell = (command: string) => new Promise<string>(resolve =>
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 15_000 }, (error, out) => resolve(error ? '' : out.trim())));

export const windows: System = {
  command() {
    const folder = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'lib', 'ollama');
    const file = path.join(folder, 'llama-server.exe');
    const cuda = path.join(folder, 'cuda_v13');
    if (process.platform !== 'win32' || !fs.existsSync(file) || !fs.existsSync(cuda)) {
      throw new Error('Strong needs Windows, an NVIDIA graphics card and a recent version of Ollama. Install or update Ollama, or switch back to Fast.');
    }
    return { file, args: [], cwd: folder, env: { ...process.env, PATH: `${cuda};${folder};${process.env.PATH}`, GGML_BACKEND_PATH: path.join(cuda, 'ggml-cuda.dll') } };
  },
  async freeMemory() {
    if (process.platform !== 'win32') return undefined;
    const kilobytes = Number(await powershell('(Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory'));
    return kilobytes ? kilobytes * 1024 : undefined;
  },
  freeDisk() {
    const s = fs.statfsSync(process.platform === 'win32' ? `${process.env.SystemDrive ?? 'C:'}\\` : '/');
    return s.bavail * s.bsize;
  },
  commandLine: pid => powershell(`(Get-CimInstance Win32_Process -Filter "ProcessId=${Math.floor(pid)}").CommandLine`),
};

/** A model can be split over several files, named like model-00001-of-00002.gguf. */
function missingFile(model: string): string | undefined {
  const split = /^(.*-)00001(-of-(\d{5})\.gguf)$/.exec(model);
  const files = split ? Array.from({ length: Number(split[3]) }, (_, i) => `${split[1]}${String(i + 1).padStart(5, '0')}${split[2]}`) : [model];
  return files.find(f => !fs.existsSync(f));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export interface Connection { baseUrl: string; apiKey: string }

/**
 * Runs the engine that comes with Ollama directly, because Ollama has no options for a model this large on a small PC:
 * the experts stay in ordinary memory, or on the drive when they don't fit, and the rest runs on the graphics card.
 * It uses nearly all free memory, so it only runs while needed.
 */
export class Engine {
  minMemory = 6.5 * GB;
  minDisk = 8 * GB;
  maxDiskLoss = 3 * GB;
  idleMs = 5 * 60_000;
  watchMs = 3000;
  private child?: ChildProcess;
  private starting?: Promise<Connection>;
  private users = 0;
  private idle?: NodeJS.Timeout;
  private watch?: NodeJS.Timeout;

  /** `noteFile` remembers the running engine, so that one left behind by a crash can be closed. */
  constructor(private readonly noteFile: string, private readonly onStopped: (why: string) => void, private readonly system: System = windows) {}

  get running() { return !!this.child; }

  /** Starts the engine if needed, and keeps it open until `release` is called and the idle time has passed. */
  async use(model: string, signal: AbortSignal, prepare: () => Promise<unknown> = async () => {}): Promise<Connection & { release(): void }> {
    this.users++;
    clearTimeout(this.idle);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--this.users === 0) this.waitForIdle();
    };
    try {
      signal.throwIfAborted();
      const starting = this.starting ??= this.start(model, prepare);
      // Stop ends the wait, not the loading, so the next request doesn't start from the beginning.
      const connection = await new Promise<Connection>((resolve, reject) => {
        const stopped = () => reject(signal.reason);
        signal.addEventListener('abort', stopped, { once: true });
        starting.then(resolve, reject).finally(() => signal.removeEventListener('abort', stopped));
      });
      return { ...connection, release };
    } catch (e) {
      release();
      throw e;
    }
  }

  private waitForIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.stop(), this.idleMs);
  }

  private async start(model: string, prepare: () => Promise<unknown>): Promise<Connection> {
    const attempt = {}; // Tells this start apart from a later one, if stop is called in between.
    this.attempt = attempt;
    try {
      const missing = missingFile(model);
      if (missing) throw new Error(`Can't find the model file ${missing}. Check the bonaparte.strongModel setting, or switch back to Fast.`);
      const command = this.system.command();
      await this.closeLeftover();
      await prepare();
      const memory = await this.system.freeMemory();
      if (memory !== undefined && memory < this.minMemory) {
        throw new Error(`Not enough free memory for Strong: it needs about ${this.minMemory / GB} GB and ${(memory / GB).toFixed(1)} GB is free. Close Chrome or other large programs and try again, or switch back to Fast.`);
      }
      const disk = this.system.freeDisk();
      if (disk < this.minDisk) throw new Error(`Strong wasn't started because the system drive has only ${(disk / GB).toFixed(1)} GB free. It needs ${this.minDisk / GB} GB.`);
      const port = await freePort();
      if (this.attempt !== attempt) throw new Error('Strong was closed while it was starting.');
      const apiKey = randomBytes(24).toString('hex');
      const child = spawn(command.file, [...command.args,
        '--model', model, '--alias', 'bonaparte', '--host', '127.0.0.1', '--port', String(port), '--offline', '--no-webui', '--jinja',
        '--ctx-size', String(STRONG_CONTEXT), '--parallel', '1', '--batch-size', '1024', '--ubatch-size', '1024',
        '--gpu-layers', '99', '--fit', 'off', '--n-cpu-moe', '38', '--load-mode', 'mmap', '--lazy-mode', 'on',
        // Without these, the engine keeps up to 8 GB of old chats in memory, which Windows moves to the system drive.
        '--cache-ram', '512', '--ctx-checkpoints', '4',
      ], { cwd: command.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...(command.env ?? process.env), LLAMA_API_KEY: apiKey } });
      this.child = child;
      let log = '';
      const keep = (data: Buffer) => { log = (log + data).slice(-8000); };
      child.stdout!.on('data', keep);
      child.stderr!.on('data', keep);
      let ended = false;
      const exited = new Promise<void>(resolve => {
        const end = () => { ended = true; resolve(); };
        child.once('exit', end);
        child.once('error', e => { log += `\n E ${e.message}`; end(); });
      });
      void exited.then(() => { if (this.child === child) this.forget(); });
      if (child.pid) {
        fs.mkdirSync(path.dirname(this.noteFile), { recursive: true });
        fs.writeFileSync(this.noteFile, JSON.stringify({ pid: child.pid, owner: process.pid }));
      }
      this.watch = setInterval(() => {
        const now = this.system.freeDisk();
        if (disk - now > this.maxDiskLoss) this.stop(`Strong was closed because the system drive lost ${((disk - now) / GB).toFixed(1)} GB while it ran.`);
      }, this.watchMs);

      const baseUrl = `http://127.0.0.1:${port}`;
      const giveUp = Date.now() + 300_000;
      while (!ended) {
        const status = await request(baseUrl, '/health', AbortSignal.timeout(5000)).then(res => { res.resume(); return res.statusCode; }, () => undefined);
        if (status === 200 && !ended) return { baseUrl, apiKey };
        if (Date.now() > giveUp) throw new Error("Strong didn't finish loading within 5 minutes.");
        await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 250))]);
      }
      const reason = log.split('\n').filter(l => / E |error/i.test(l)).at(-1)?.trim().slice(0, 300);
      throw new Error(`Strong stopped while it was loading.${reason ? ` ${reason}` : ' There may not be enough free memory.'}`);
    } catch (e) {
      if (this.attempt === attempt) this.stop();
      throw e;
    }
  }
  private attempt?: object;

  /** Frees the memory of an engine left behind when VS Code was closed by force. */
  async cleanUp(): Promise<void> {
    if (!this.child && !this.starting) await this.closeLeftover().catch(() => {}); // In use by another window.
  }

  /** Closes an engine that lost its VS Code window, and refuses to run two at once. */
  private async closeLeftover() {
    let note: { pid: number; owner: number };
    try { note = JSON.parse(fs.readFileSync(this.noteFile, 'utf8')); } catch { return; }
    if (!Number.isInteger(note.pid) || !alive(note.pid) || !(await this.system.commandLine(note.pid)).includes('--alias bonaparte')) return;
    if (note.owner !== process.pid && alive(note.owner)) throw new Error('Strong is already running in another VS Code window, and there is only room for one. Use it there, or switch that window to Fast.');
    process.kill(note.pid);
    fs.rmSync(this.noteFile, { force: true });
  }

  private forget() {
    clearInterval(this.watch);
    clearTimeout(this.idle);
    this.child = undefined;
    this.starting = undefined;
    fs.rmSync(this.noteFile, { force: true });
  }

  stop(why?: string) {
    this.attempt = undefined;
    clearTimeout(this.idle);
    const child = this.child;
    if (child) {
      this.forget();
      child.kill();
    }
    this.starting = undefined;
    if (why) this.onStopped(why);
  }
}
