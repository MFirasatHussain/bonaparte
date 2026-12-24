import * as http from 'node:http';
import * as https from 'node:https';
import { chatWithEngine } from './llama';

export interface ToolCall {
  id?: string;
  function: { name: string; arguments: Record<string, unknown> };
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
  /** Marks the record that a compact leaves behind. Not sent. */
  summary?: true;
}

export interface ChatRequest {
  baseUrl: string;
  /** Set when the strong model's own engine answers instead of Ollama. */
  apiKey?: string;
  model: string;
  messages: Message[];
  tools?: unknown[];
  contextLength: number;
  maxOutput: number;
  signal: AbortSignal;
  /** Lets the model reason before it answers. Slower, but better at harder requests. */
  think?: boolean;
  /** JSON schema that the reply must follow. */
  format?: unknown;
  temperature?: number;
  onText(text: string): void;
  onThinking?(): void;
}

export interface ChatResult { message: Message; truncated: boolean; promptTokens: number; outputTokens: number }

/**
 * Uses node:http because VS Code replaces fetch, and that version hangs when the extension runs under the debugger (F5).
 * There is no timeout by default: the first load can take minutes while the GPU driver compiles.
 */
export function request(baseUrl: string, path: string, signal: AbortSignal, body?: unknown, headers: http.OutgoingHttpHeaders = {}): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const url = new URL(baseUrl.replace(/\/+$/, '') + path);
    const send = url.protocol === 'https:' ? https.request : http.request;
    const req = send(url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers }, signal }, resolve);
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

export async function readAll(res: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

const KEEP_ALIVE = '15m'; // Ollama's default is 5 minutes, which is often shorter than a pause to test a change.

/** Loads the model without asking it anything, so the first reply starts sooner. */
export async function preload(baseUrl: string, model: string, contextLength: number, signal: AbortSignal): Promise<void> {
  const res = await request(baseUrl, '/api/chat', signal, { model, messages: [], keep_alive: KEEP_ALIVE, options: { num_ctx: contextLength } });
  await readAll(res);
}

/** Frees the memory of a model, and tells whether Ollama had it loaded. If it is writing a reply, Ollama lets that finish first. */
export async function unload(baseUrl: string, model: string): Promise<boolean> {
  const signal = AbortSignal.timeout(20_000);
  const loaded = JSON.parse(await readAll(await request(baseUrl, '/api/ps', signal))) as { models?: { name: string }[] };
  // Asking Ollama to unload a model that isn't loaded would load it first.
  if (!loaded.models?.some(m => m.name === model || m.name === `${model}:latest`)) return false;
  await readAll(await request(baseUrl, '/api/generate', signal, { model, keep_alive: 0 }));
  return true;
}

/** Streams one reply. */
export async function chat(req: ChatRequest): Promise<ChatResult> {
  if (req.apiKey) return chatWithEngine(req);
  let res: http.IncomingMessage;
  try {
    res = await request(req.baseUrl, '/api/chat', req.signal, {
      model: req.model,
      messages: req.messages.map(({ summary, ...m }) => m),
      tools: req.tools,
      stream: true,
      think: req.think ?? false,
      format: req.format,
      keep_alive: KEEP_ALIVE,
      options: { num_ctx: req.contextLength, num_predict: req.maxOutput, temperature: req.temperature ?? 0.2 },
    });
  } catch (e) {
    if (req.signal.aborted) throw e;
    throw new Error(`Can't reach Ollama at ${req.baseUrl}. Start the Ollama app and try again.`);
  }
  if (res.statusCode !== 200) throw new Error(`Ollama error ${res.statusCode}: ${await readAll(res)}`);

  const message: Message = { role: 'assistant', content: '' };
  const calls: ToolCall[] = [];
  let finished = false;
  let truncated = false;
  let promptTokens = 0;
  let outputTokens = 0;

  const handle = (line: string) => {
    if (!line.trim()) return;
    const part = JSON.parse(line);
    if (part.error) throw new Error(`Ollama error: ${part.error}`);
    if (part.message?.thinking) req.onThinking?.();
    if (part.message?.content) {
      message.content += part.message.content;
      req.onText(part.message.content);
    }
    if (part.message?.tool_calls) calls.push(...part.message.tool_calls);
    if (part.done) {
      finished = true;
      truncated = part.done_reason === 'length';
      promptTokens = part.prompt_eval_count ?? 0;
      outputTokens = part.eval_count ?? 0;
    }
  };

  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop()!;
    lines.forEach(handle);
  }
  handle(buffer + decoder.decode());
  if (!finished) throw new Error('Ollama closed the connection before finishing its reply.');
  if (calls.length) message.tool_calls = calls;
  return { message, truncated, promptTokens, outputTokens };
}

export async function listModels(baseUrl: string): Promise<string[]> {
  const res = await request(baseUrl, '/api/tags', AbortSignal.timeout(10_000));
  if (res.statusCode !== 200) throw new Error(`Ollama error ${res.statusCode}`);
  const body = JSON.parse(await readAll(res)) as { models?: { name: string }[] };
  return (body.models ?? []).map(m => m.name);
}
