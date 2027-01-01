import * as fs from 'node:fs/promises';
import { canCheck, Check, CheckResult, Trial } from './check';
import { Conversation } from './context';
import { CHECK, describe, difference, Edit, exists, fixPrompt, Kind, PLAN, REVIEW, shortFile, SIMILAR, SORT, Step, stepPrompt, survey, tidy } from './harness';
import { chat, Message } from './ollama';
import { Host, resolveInside, runTool, overview, toolDefinitions } from './tools';

export interface AgentConfig {
  baseUrl: string;
  /** Set when the strong model's own engine answers instead of Ollama. */
  apiKey?: string;
  model: string;
  contextLength: number;
  maxSteps: number;
  temperature?: number;
  think?: boolean;
  /** Sort each request first, and give harder ones a checklist or a check. */
  plan?: boolean;
  /** Program that runs checks: Node, or an Electron app such as VS Code. */
  runtime?: string;
  /** Workspace folder. Without one the agent can only chat. */
  root?: string;
  /** Text of the project map, if there is one. */
  map?: string;
}

export interface AgentEvents {
  onWaiting(): void;
  /** The model is reasoning. Called often. */
  onThinking?(): void;
  onText(text: string): void;
  onToolStart(name: string, args: Record<string, unknown>): void;
  onToolEnd(ok: boolean, output: string): void;
  onNotice(text: string): void;
  /** Tokens in use, out of the most the chat can use. */
  onUsage?(used: number, limit: number): void;
  onCompact?(state: 'start' | 'done'): void;
  /** The checklist for this request, sent again whenever it changes. */
  onPlan?(steps: Step[]): void;
}

const SYSTEM = `You are a coding agent inside VS Code. You work on the user's open project.
- Look at the project with search and read_file before you answer or change anything. Never guess what a file contains.
- Every request is about the code in this project, never about you or your own tools, even if the names are alike.
- To find something, search for a word or phrase from the request first. If the request quotes text, search for exactly that text. If nothing is found, try another word that the code might use.
- When the user asks for a change, make it with edit_file or create_file. Don't ask first and don't paste the code into chat: the user sees every change and approves it before it is saved.
- Don't change any file when the user only asks a question, or says to wait or not to change anything yet. Just answer.
- Make the smallest change that does the whole job. Change only what was asked. When asked to change a label or text, leave IDs, variable names and other code alone.
- Make one edit at a time. Change every place that needs it, then stop. Don't edit text that is already right.
- Only create a file if the user asks for one or the job needs it. Never create files for your own notes.
- If a tool returns an error, read it and correct your call.
- You can't run commands or tests. Never say that you did.
- When finished, say in one or two sentences what you changed.`;
const CHAT_ONLY = 'You are a coding assistant inside VS Code. No folder is open, so you cannot see or change files. Answer briefly.';

const MAP_FILE = 'CONTEXT.md';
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

const MAP_RULES = `Write one line per file, like this:
- path/name.js: what is in it, with the main function names, element IDs or settings that other files use.
Copy names exactly from the files. Leave out files that only hold data, dependencies or generated output. Keep the whole map under 30 lines, with no other headings or explanations.`;

/** The request behind the map button. The model reads the project and writes the map, and the user approves it like any other file. */
export const mapPrompt = (exists: boolean) => exists
  ? `Bring ${MAP_FILE}, the project map, up to date. Read it, list the files, and read the files it describes. Then use edit_file to add files that are missing, remove files that are gone and correct lines that are wrong. Leave right lines alone. If everything is right, change nothing and say so. Change no other file.\n\n${MAP_RULES}`
  : `Create ${MAP_FILE} at the top of the project: a short map that says what lives where. List the files and read the ones with the project's own code first. In a large project, read only the most important ones, 12 at most. Then create the file with create_file. Change no other file.\n\n${MAP_RULES}`;

const withMap = (map?: string, files?: string) => `${SYSTEM}${files ? `\n\nFiles in the project when this chat began:\n${files}` : ''}${map
  ? `\n\nProject map, from ${MAP_FILE}. Use it to choose which file to open first. It may be out of date, so still read a file before changing it.\n\n${map}` : ''}`;

const COMPACT = `Pause the work. Write notes so that you can continue later without seeing this chat. Use short bullet points under these headings:
Goal: what the user wants.
Decisions: names, values and rules the user gave, copied exactly.
Done: what was changed, and in which file.
Findings: facts about the code that were hard to find, with file names.
Next: what is left to do, or "nothing".
Write only what the chat shows. Don't call a tool.`;

export class Agent {
  private chat = new Conversation();
  private files?: string; // Read once per chat, because changing the start of the prompt makes Ollama read all of it again.

  constructor(private readonly host: Host) {}

  reset() {
    this.chat = new Conversation();
    this.files = undefined;
  }

  /** What the model knows of the chat, to keep for the next session. */
  save(): unknown {
    return this.chat.toJSON();
  }

  /** Goes on with a saved chat. Throws if it can't be used, and then the chat stays as it was. */
  restore(saved: unknown) {
    this.chat = Conversation.from(saved);
    this.files = undefined; // The project may have changed since.
  }

  /** What is the same in every request, and how much room it leaves. */
  private setup(config: AgentConfig) {
    const tools = config.root ? toolDefinitions : undefined;
    const system: Message = { role: 'system', content: config.root ? withMap(config.map, this.files) : CHAT_ONLY };
    const maxOutput = Math.min(4096, Math.floor(config.contextLength / 4));
    return { tools, system, maxOutput, fixed: system.content.length + JSON.stringify(tools ?? '').length, limit: config.contextLength - maxOutput };
  }

  /** Replaces older messages with notes. Without `all`, the current request stays as it is. */
  async compact(config: AgentConfig, events: AgentEvents, signal: AbortSignal, all = true): Promise<boolean> {
    const { tools, system, fixed, limit } = this.setup(config);
    const older = this.chat.older(all);
    if (older.length < 2 || (older.length === 2 && older[0].summary)) return false;
    events.onCompact?.('start');
    // The same start as the chat's own requests, so Ollama can reuse its work on it.
    const { message } = await chat({
      baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, contextLength: config.contextLength, maxOutput: 700, tools, signal,
      messages: [system, ...older, { role: 'user', content: COMPACT }],
      onText() {},
    });
    this.chat.replaceOlder(older.length, message.content.trim());
    events.onCompact?.('done');
    events.onUsage?.(this.chat.tokens(fixed), limit);
    return true;
  }

  /** Frees space before a request when the chat is nearly full: old tool output first, then older messages. */
  private async makeRoom(config: AgentConfig, events: AgentEvents, signal: AbortSignal) {
    const { fixed, limit } = this.setup(config);
    if (this.chat.tokens(fixed) <= limit) return;
    const target = Math.floor(limit * 0.6);
    this.chat.clearOutputs(fixed, target);
    if (this.chat.tokens(fixed) > target) await this.compact(config, events, signal, false);
    if (!this.chat.dropOldest(fixed, limit)) throw new Error('This request is too long for the context size. Start a new chat, or raise bonaparte.contextLength.');
  }

  async run(prompt: string, config: AgentConfig, events: AgentEvents, signal: AbortSignal): Promise<void> {
    if (config.root) this.files ??= await overview(config.root, signal);
    const { fixed, limit } = this.setup(config);
    // Files read for earlier requests are mostly a distraction now, and small models do better with less to look through.
    if (this.chat.tokens(fixed) > limit * 0.5) this.chat.clearOutputs(fixed, limit * 0.3);
    this.chat.add({ role: 'user', content: prompt });
    if (!config.root || !config.plan) return void await this.loop(this.chat, this.host, config, events, signal);

    await this.makeRoom(config, events, signal);
    events.onWaiting();
    const sorted = await this.ask<{ kind: Kind; search: string[] }>(this.chat.messages.slice(0, -1), SORT.prompt(prompt), SORT.format, config, signal);
    const job: Job = { prompt, search: sorted?.search ?? [], root: config.root, config, events, signal };
    if (sorted?.kind === 'answer') {
      const readOnly: Host = { ...this.wrap(), propose: async () => { throw new Error('The user only asked a question or said to wait, so no file may change now. Answer in words. If they did want this change, ask them to say so.'); } };
      return void await this.loop(this.chat, readOnly, config, events, signal);
    }
    const summary = sorted?.kind === 'several' ? await this.byChecklist(job) : sorted?.kind === 'wrong_result' ? await this.byCheck(job) : undefined;
    // Neither way fits every request. If one doesn't, the model works freely, as it does for small changes.
    if (summary === undefined) return void await this.loop(this.chat, this.host, config, events, signal);
    events.onText(summary);
    this.chat.add({ role: 'assistant', content: summary });
    events.onUsage?.(this.chat.tokens(fixed), limit);
  }

  private wrap(): Host {
    return { read: f => this.host.read(f), propose: c => this.host.propose(c), newErrors: all => this.host.newErrors?.(all) ?? Promise.resolve([]) };
  }

  /** Asks for a short answer in a fixed form. Returns undefined if the model can't give one. */
  private async ask<T>(before: Message[], prompt: string, format: unknown, config: AgentConfig, signal: AbortSignal): Promise<T | undefined> {
    const { tools, system } = this.setup(config);
    const { message } = await chat({
      baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, contextLength: config.contextLength, maxOutput: 900, tools, signal, format, temperature: 0,
      messages: [system, ...before, { role: 'user', content: prompt }], onText() {},
    });
    try {
      return JSON.parse(message.content) as T;
    } catch {
      return undefined;
    }
  }

  // ---- Changes in several files: a checklist, then one file at a time with only what that file needs ----

  private async byChecklist({ prompt, search, root, config, events, signal }: Job): Promise<string | undefined> {
    let terms = search;
    let found = await survey(root, this.host, terms, signal);
    const like = (await this.ask<{ similar: string }>([], SIMILAR.prompt(prompt, found.text), SIMILAR.format, config, signal))?.similar;
    if (like) {
      terms = [like, like.split('.').at(-1)!, ...terms];
      found = await survey(root, this.host, terms, signal);
    }
    const planned = await this.ask<{ steps: Step[] }>([], PLAN.prompt(prompt, found.text), PLAN.format, config, signal);
    const steps = await tidy(root, planned?.steps, signal);
    if (steps.length < 2) return undefined;

    const edits: Edit[] = [];
    const work = async (step: Step): Promise<boolean> => {
      step.state = 'doing';
      events.onPlan?.(steps);
      const isNew = !(await exists(root, step.file));
      let rejected = false;
      const before = edits.length;
      const host: Host = {
        ...this.wrap(),
        propose: async change => {
          if (change.relative !== step.file) throw new Error(`This step is only about ${step.file}. ${change.relative} is handled in another step. Finish ${step.file}, then reply without a tool call.`);
          const approved = await this.host.propose(change);
          if (approved) edits.push({ path: change.relative, diff: difference(change.before, change.after) });
          else rejected = true;
          return approved;
        },
      };
      const talk = new Conversation();
      const lines = await survey(root, this.host, terms, signal);
      talk.add({ role: 'user', content: stepPrompt(prompt, steps, step, edits, await shortFile(root, this.host, step.file), isNew, lines.text) });
      await this.loop(talk, host, { ...config, maxSteps: 8 }, { ...events, onText() {}, onNotice() {}, onUsage: undefined }, signal, () => rejected);
      step.state = edits.length > before ? 'done' : 'skipped';
      events.onPlan?.(steps);
      return !rejected;
    };
    const stopped = () => `Stopped, because you rejected a change. ${edits.length ? `Already saved: ${names(edits)}.` : 'Nothing was changed.'} Tell me what you want instead.`;
    for (const step of steps) if (!(await work(step))) return stopped();

    // One look back over the whole job, with fresh search results, because the first list often misses a place.
    const errors = await this.host.newErrors?.(true) ?? [];
    found = await survey(root, this.host, terms, signal, 80);
    events.onWaiting();
    const review = await this.ask<{ missing: Step[] }>([], REVIEW.prompt(prompt, edits, found.text, errors), REVIEW.format, config, signal);
    for (const step of await tidy(root, review?.missing, signal)) {
      steps.push(step);
      if (!(await work(step))) return stopped();
    }
    if (!edits.length) return 'I went through the checklist, but found nothing to change.';
    const left = steps.filter(s => s.state === 'skipped');
    return `Done. I changed ${names(edits)}.${left.length ? ` I left ${left.map(s => s.file).join(', ')} as it was.` : ''}`;
  }

  // ---- Wrong results: a check that fails first, then fixes tried on a copy until one passes ----

  private async byCheck({ prompt, search, root, config, events, signal }: Job): Promise<string | undefined> {
    if (!config.runtime || !this.host.approveCheck) return undefined;
    const found = await survey(root, this.host, search, signal);
    const likely = found.files.filter(canCheck).filter(f => !/(^|[./\\])(test|tests|spec)[./\\]/i.test(f))[0];
    if (!likely) return undefined;
    const code = await shortFile(root, this.host, likely);
    const about = `Lines in the project that may matter:\n${found.text}${code ? `\n\n${likely} contains:\n\`\`\`\n${code}\n\`\`\`` : ''}`;

    let trial: Trial | undefined;
    let allowed = false;
    let checks: Check[] = [];
    let result: CheckResult | undefined;
    const run = async (): Promise<CheckResult> => {
      events.onToolStart('check', { text: describe(checks) });
      const r = await trial!.run(checks, signal);
      events.onToolEnd(r.state !== 'error', r.detail);
      return r;
    };
    try {
      const talk: Message[] = [];
      let ask = CHECK.prompt(prompt, about);
      for (let i = 0; i < 3 && result?.state !== 'wrong'; i++) {
        const answer = await this.ask<{ file: string; checks: Check[] }>(talk, ask, CHECK.format, config, signal);
        if (!answer) return undefined;
        talk.push({ role: 'user', content: ask }, { role: 'assistant', content: JSON.stringify(answer) });
        const file = (await tidy(root, [{ file: answer.file, change: '-' }], signal))[0]?.file;
        if (!file || !canCheck(file) || !(await exists(root, file)) || !answer.checks.length) { ask = 'That file or check can\'t be used. Give a JavaScript or TypeScript file from the project, and at least one check.'; continue; }
        checks = answer.checks.map(c => ({ ...c, file }));
        if (!allowed) {
          if (!(await this.host.approveCheck(describe(checks), file))) return undefined;
          allowed = true;
          try {
            trial = await Trial.create(root, config.runtime, signal);
          } catch (e) {
            signal.throwIfAborted();
            events.onNotice(e instanceof Error ? e.message : String(e));
            return undefined;
          }
        }
        events.onWaiting();
        await trial!.write(file, await this.host.read(await resolveInside(root, file)));
        result = await run();
        if (result.state === 'error') ask = `The check could not run: ${result.detail}\nWrite it again, and correct that.`;
        if (result.state === 'pass') ask = `The check passes already, so it doesn't show the problem: ${result.detail}\nWrite one that fails while the code is wrong. Use the exact input and result from the request.`;
      }
      if (result?.state !== 'wrong') {
        events.onNotice('I couldn\'t write a check that shows this problem, so this fix won\'t be tested.');
        return undefined;
      }
      return await this.fix({ prompt, search, root, config, events, signal }, checks, result.detail, found.text, trial!, run);
    } finally {
      await trial?.dispose();
    }
  }

  private async fix({ prompt, root, config, events, signal }: Job, checks: Check[], wrong: string, found: string, trial: Trial, run: () => Promise<CheckResult>): Promise<string> {
    const tried: string[] = [];
    let outcome = 'open' as 'open' | 'saved' | 'rejected';
    let saved: Edit | undefined;
    let passed = '';
    const isOpen = () => outcome === 'open'; // Changed by propose, below.
    // Starts over with a clean slate and the list of failed fixes, because a small model sticks to its first idea.
    for (let round = 0; round < 3 && isOpen(); round++) {
      let left = 3;
      const host: Host = {
        ...this.wrap(),
        propose: async change => {
          await trial.write(change.relative, change.after);
          const result = await run();
          const diff = difference(change.before, change.after);
          if (result.state !== 'pass') {
            if (change.before !== undefined) await trial.write(change.relative, change.before);
            tried.push(diff.slice(0, 600));
            left--;
            throw new Error(`This fix was only tried on a copy, and it doesn't work. ${change.relative} is unchanged.\n${result.detail}\nThe mistake is somewhere else. Try a different fix, as one edit to the original code.`);
          }
          passed = result.detail;
          const approved = await this.host.propose(change);
          outcome = approved ? 'saved' : 'rejected';
          saved = { path: change.relative, diff };
          return approved;
        },
      };
      const talk = new Conversation();
      talk.add({ role: 'user', content: fixPrompt(prompt, checks, wrong, await shortFile(root, this.host, checks[0].file), found, tried.slice(-4)) });
      await this.loop(talk, host, { ...config, maxSteps: 8, think: config.think || round > 0, temperature: round ? 0.7 : 0.2 },
        { ...events, onText() {}, onNotice() {}, onUsage: undefined }, signal, () => !isOpen() || left <= 0);
    }
    const ended = outcome as string;
    if (ended === 'saved') return `Fixed in ${saved!.path}, and checked by running it: ${passed.split('\n')[0]}.\n\n\`\`\`diff\n${saved!.diff}\n\`\`\``;
    if (ended === 'rejected') return 'You rejected the fix, so nothing was changed. It did pass the check. Tell me what you want instead.';
    return `I couldn't fix this. I tried ${tried.length} ${tried.length === 1 ? 'fix' : 'fixes'} on a copy of the project, and none passed the check, so your files are unchanged.\n\n${wrong}`;
  }

  // ---- The model with its tools, until it stops asking for them ----

  private async loop(talk: Conversation, host: Host, config: AgentConfig, events: AgentEvents, signal: AbortSignal, done?: () => boolean): Promise<void> {
    const { tools, system, maxOutput, fixed, limit } = this.setup(config);
    const main = talk === this.chat;
    let lastCall = '';
    let repeats = 0;
    let retried = false;

    for (let step = 0; step < config.maxSteps; step++) {
      if (main) await this.makeRoom(config, events, signal);
      else if (talk.tokens(fixed) > limit) talk.clearOutputs(fixed, limit * 0.6);
      events.onWaiting();
      const { message, truncated, promptTokens, outputTokens } = await chat({
        baseUrl: config.baseUrl, apiKey: config.apiKey, model: config.model, contextLength: config.contextLength, maxOutput, tools, signal, temperature: config.temperature,
        messages: [system, ...talk.messages],
        think: config.think && !retried, onText: events.onText, onThinking: events.onThinking,
      });
      talk.calibrate(fixed, promptTokens);
      if (!message.content.trim() && !message.tool_calls?.length && !truncated && !retried) {
        retried = true; // Sometimes the model thinks and then says nothing. Asking again usually works.
        continue;
      }
      talk.add(message);
      events.onUsage?.(promptTokens + outputTokens, limit);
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
          if (done?.()) throw new Error('This step has ended.');
          if (!config.root) throw new Error('No folder is open.');
          output = await runTool(name, args, config.root, host, signal);
          if (output.startsWith('The user approved')) this.chat.noteChange(String(args.path));
        } catch (e) {
          ok = false;
          output = signal.aborted ? 'The user stopped this.' : `Error: ${e instanceof Error ? e.message : String(e)}`;
        }
        events.onToolEnd(ok, output);
        // Every call gets a result, even after a stop, so that the history stays valid.
        talk.add({ role: 'tool', tool_name: name, content: output });

        const key = JSON.stringify([name, args]);
        repeats = key === lastCall ? repeats + 1 : 0;
        lastCall = key;
      }
      signal.throwIfAborted();
      if (done?.()) return;
      if (repeats >= 2) {
        events.onNotice('Stopped: the model kept repeating the same step. Try rephrasing, or name the file to change.');
        return;
      }
    }
    events.onNotice(`Stopped after ${config.maxSteps} steps. Send "continue" to keep going.`);
  }
}

interface Job { prompt: string; search: string[]; root: string; config: AgentConfig; events: AgentEvents; signal: AbortSignal }

const names = (edits: Edit[]) => [...new Set(edits.map(e => e.path))].join(', ');
