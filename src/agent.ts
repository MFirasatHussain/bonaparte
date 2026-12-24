import * as fs from 'node:fs/promises';
import { chat, Message } from './ollama';
import { Host, resolveInside, runTool, toolDefinitions } from './tools';

export interface AgentConfig {
  baseUrl: string;
  model: string;
  contextLength: number;
  maxSteps: number;
  /** Workspace folder. Without one the agent can only chat. */
  root?: string;
  /** Text of the project map, if there is one. */
  map?: string;
}

export interface AgentEvents {
  onWaiting(): void;
  onText(text: string): void;
  onToolStart(name: string, args: Record<string, unknown>): void;
  onToolEnd(ok: boolean, output: string): void;
  onNotice(text: string): void;
}

const SYSTEM = `You are a coding agent inside VS Code. You work on the user's open project.
- Use list_files, search and read_file to look at the project. Never guess what a file contains.
- To change code, call edit_file or create_file. Don't paste the changed code into chat instead.
- Make the smallest change that does the job. Make one edit at a time.
- If a tool returns an error, read it and correct your call.
- You can't run commands or tests. Never say that you did.
- When finished, say in one or two sentences what you changed.`;
const CHAT_ONLY = 'You are a coding assistant inside VS Code. No folder is open, so you cannot see or change files. Answer briefly.';

export const MAP_FILE = 'CONTEXT.md';
const MAX_MAP_CHARS = 4000; // About 1,000 tokens, sent with every request.

/** Reads the project map from the top of the workspace. Returns undefined if there isn't a usable one. */
export async function readMap(root: string, host: Host): Promise<{ text: string; cut: boolean } | undefined> {
  try {
    const file = await resolveInside(root, MAP_FILE);
    if (!(await fs.stat(file)).isFile()) return undefined;
    const text = (await host.read(file)).trim();
    return text ? { text: text.slice(0, MAX_MAP_CHARS), cut: text.length > MAX_MAP_CHARS } : undefined;
  } catch {
    return undefined;
  }
}

const withMap = (map?: string) => map
  ? `${SYSTEM}\n\nProject map, from ${MAP_FILE}. Use it to choose which file to open first. It may be out of date, so still read a file before changing it.\n\n${map}`
  : SYSTEM;

const CHARS_PER_TOKEN = 3; // Deliberately low, so the estimate errs towards too many tokens.
const size = (m: Message) => m.content.length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + 20;

/** Drops the oldest turns, then old tool output, so that Ollama never silently cuts the prompt. */
export function fitContext(history: Message[], maxChars: number): Message[] {
  let kept = history.slice();
  const total = () => kept.reduce((n, m) => n + size(m), 0);
  while (total() > maxChars) {
    const nextTurn = kept.findIndex((m, i) => i > 0 && m.role === 'user');
    if (nextTurn < 0) break;
    kept = kept.slice(nextTurn);
  }
  const lastTool = kept.map(m => m.role).lastIndexOf('tool');
  for (let i = 0; i < lastTool && total() > maxChars; i++) {
    if (kept[i].role === 'tool') kept[i] = { ...kept[i], content: '[Old output removed to save space. Call the tool again if you need it.]' };
  }
  if (total() > maxChars) throw new Error('This request is too long for the context size. Start a new chat, or raise localAgent.contextLength.');
  return kept;
}

export class Agent {
  private history: Message[] = [];

  constructor(private readonly host: Host) {}

  reset() {
    this.history = [];
  }

  async run(prompt: string, config: AgentConfig, events: AgentEvents, signal: AbortSignal): Promise<void> {
    const tools = config.root ? toolDefinitions : undefined;
    const system: Message = { role: 'system', content: config.root ? withMap(config.map) : CHAT_ONLY };
    const maxOutput = Math.min(4096, Math.floor(config.contextLength / 4));
    const maxChars = (config.contextLength - maxOutput) * CHARS_PER_TOKEN - size(system) - JSON.stringify(tools ?? '').length;

    this.history.push({ role: 'user', content: prompt });
    let lastCall = '';
    let repeats = 0;

    for (let step = 0; step < config.maxSteps; step++) {
      events.onWaiting();
      const { message, truncated } = await chat({
        baseUrl: config.baseUrl, model: config.model, contextLength: config.contextLength, maxOutput, tools, signal,
        messages: [system, ...fitContext(this.history, maxChars)],
        onText: events.onText,
      });
      this.history.push(message);
      if (truncated) events.onNotice('The model hit its reply length limit, so this reply may be cut off.');
      if (!message.tool_calls?.length) {
        if (!message.content.trim()) events.onNotice('The model finished without a written reply.');
        return;
      }

      for (const call of message.tool_calls) {
        const { name } = call.function;
        const args = call.function.arguments ?? {};
        let output: string;
        let ok = true;
        events.onToolStart(name, args);
        try {
          signal.throwIfAborted();
          if (!config.root) throw new Error('No folder is open.');
          output = await runTool(name, args, config.root, this.host, signal);
        } catch (e) {
          ok = false;
          output = signal.aborted ? 'The user stopped this.' : `Error: ${e instanceof Error ? e.message : String(e)}`;
        }
        events.onToolEnd(ok, output);
        // Every call gets a result, even after a stop, so that the history stays valid.
        this.history.push({ role: 'tool', tool_name: name, content: output });

        const key = JSON.stringify([name, args]);
        repeats = key === lastCall ? repeats + 1 : 0;
        lastCall = key;
      }
      signal.throwIfAborted();
      if (repeats >= 2) {
        events.onNotice('Stopped: the model kept repeating the same step. Try rephrasing, or name the file to change.');
        return;
      }
    }
    events.onNotice(`Stopped after ${config.maxSteps} steps. Send "continue" to keep going.`);
  }
}
