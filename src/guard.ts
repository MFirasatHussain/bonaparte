import type { System } from './engine';

const GB = 1e9;

export interface GuardActions {
  /** Whether a reply is being written. */
  busy(): boolean;
  /** Unloads the model, and tells whether it was loaded. Ollama lets a reply finish first. */
  free(): Promise<boolean>;
  /** Stops the reply. */
  stop(): void;
  tell(text: string): void;
}

/** Whether the server runs on this PC. The memory of another one can't be checked. */
export function isLocal(baseUrl: string): boolean {
  try { return /^(localhost|127(\.\d+){3}|\[::1\])$/.test(new URL(baseUrl).hostname); } catch { return false; }
}

/**
 * Keeps Ollama from using up the PC while it runs the Fast model. Ollama can hold up to 8 GB of old chats in memory,
 * which Windows moves to the page file on the system drive. Unloading the model gives all of it back.
 *
 * It looks at what is left, not at what was used: loading the model alone can make the page file grow by several GB.
 */
export class MemoryGuard {
  low = { memory: 2 * GB, disk: 5 * GB };
  critical = { memory: 1 * GB, disk: 3 * GB };
  busyMs = 5000;
  idleMs = 30_000;
  /** Ollama unloads the model itself after 15 idle minutes. */
  watchMs = 16 * 60_000;
  /** Other programs may be what fills the memory. Then unloading again and again would only make replies slow. */
  againMs = 2 * 60_000;
  private timer?: NodeJS.Timeout;
  private until = 0;
  private freedAt = -Infinity;
  private round = 0;

  constructor(private readonly system: Pick<System, 'freeMemory' | 'freeDisk'>, private readonly actions: GuardActions) {}

  /** Call when the model is used. Checks now, and keeps checking while the model may be loaded. */
  watch() {
    this.until = Date.now() + this.watchMs;
    clearTimeout(this.timer);
    void this.next(++this.round);
  }

  rest() {
    this.round++;
    clearTimeout(this.timer);
  }

  private async next(round: number) {
    await this.check(() => round === this.round).catch(() => {}); // A failed check must not end the watch.
    if (round !== this.round || (!this.actions.busy() && Date.now() > this.until)) return;
    this.timer = setTimeout(() => void this.next(round), this.actions.busy() ? this.busyMs : this.idleMs);
    this.timer.unref();
  }

  private async check(current: () => boolean) {
    const disk = this.system.freeDisk();
    const memory = await this.system.freeMemory() ?? Infinity;
    if (!current()) return;
    const under = (limit: { memory: number; disk: number }) =>
      disk < limit.disk ? `the system drive has only ${(disk / GB).toFixed(1)} GB free`
        : memory < limit.memory ? `only ${(memory / GB).toFixed(1)} GB of memory is free` : undefined;

    const critical = under(this.critical);
    if (critical && this.actions.busy()) {
      this.actions.stop();
      this.actions.tell(`Bonaparte stopped this reply because ${critical}. Close some programs or free some space, then try again.`);
    }
    const why = critical ?? under(this.low);
    if (!why || (!critical && Date.now() - this.freedAt < this.againMs)) return;
    if (!(await this.actions.free())) return;
    this.freedAt = Date.now();
    if (!critical) this.actions.tell(`Bonaparte is unloading the Fast model to free memory, because ${why}. The next reply will take longer to start.`);
  }
}
