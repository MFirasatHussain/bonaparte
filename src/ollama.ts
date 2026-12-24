import * as http from 'node:http';
import * as https from 'node:https';

export interface ToolCall {
  id?: string;
  function: { name: string; arguments: Record<string, unknown> };
}

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
}

export interface ChatRequest {
  baseUrl: string;
  model: string;
  messages: Message[];
  tools?: unknown[];
  contextLength: number;
  maxOutput: number;
  signal: AbortSignal;
  onText(text: string): void;
}

/**
 * Uses node:http because VS Code replaces fetch, and that version hangs when the extension runs under the debugger (F5).
 * There is no timeout by default: the first load can take minutes while the GPU driver compiles.
 */
function request(baseUrl: string, path: string, signal: AbortSignal, body?: unknown): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const url = new URL(baseUrl.replace(/\/+$/, '') + path);
    const send = url.protocol === 'https:' ? https.request : http.request;
    const req = send(url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, signal }, resolve);
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

async function readAll(res: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of res) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

/** Streams one reply. */
export async function chat(req: ChatRequest): Promise<{ message: Message; truncated: boolean }> {
  let res: http.IncomingMessage;
  try {
    res = await request(req.baseUrl, '/api/chat', req.signal, {
      model: req.model,
      messages: req.messages,
      tools: req.tools,
      stream: true,
      think: false,
      options: { num_ctx: req.contextLength, num_predict: req.maxOutput, temperature: 0.2 },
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

  const handle = (line: string) => {
    if (!line.trim()) return;
    const part = JSON.parse(line);
    if (part.error) throw new Error(`Ollama error: ${part.error}`);
    if (part.message?.content) {
      message.content += part.message.content;
      req.onText(part.message.content);
    }
    if (part.message?.tool_calls) calls.push(...part.message.tool_calls);
    if (part.done) {
      finished = true;
      truncated = part.done_reason === 'length';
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
  return { message, truncated };
}

export async function listModels(baseUrl: string): Promise<string[]> {
  const res = await request(baseUrl, '/api/tags', AbortSignal.timeout(10_000));
  if (res.statusCode !== 200) throw new Error(`Ollama error ${res.statusCode}`);
  const body = JSON.parse(await readAll(res)) as { models?: { name: string }[] };
  return (body.models ?? []).map(m => m.name);
}
