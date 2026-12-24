import * as http from 'node:http';
import { ChatRequest, ChatResult, Message, readAll, request } from './ollama';

const LOST = 'The strong model closed the connection before finishing its reply. It may have run out of memory. Send your message again to restart it.';

/** The engine gives every tool call an ID, and wants the same ID on its result. */
function translate(messages: Message[]) {
  let count = 0;
  let waiting: string[] = [];
  return messages.map(m => {
    if (m.role === 'tool') return { role: m.role, content: m.content, tool_call_id: waiting.shift() ?? 'none' };
    if (!m.tool_calls?.length) return { role: m.role, content: m.content };
    waiting = m.tool_calls.map(() => `call${count++}`);
    return {
      role: m.role, content: m.content,
      tool_calls: m.tool_calls.map((c, i) => ({ id: waiting[i], type: 'function', function: { name: c.function.name, arguments: JSON.stringify(c.function.arguments ?? {}) } })),
    };
  });
}

function parse(text: string): Record<string, unknown> {
  try { return JSON.parse(text || '{}'); } catch { return {}; } // The tool then says which argument is missing.
}

/** Streams one reply from the engine that runs the strong model. */
export async function chatWithEngine(req: ChatRequest): Promise<ChatResult> {
  let res: http.IncomingMessage;
  try {
    res = await request(req.baseUrl, '/v1/chat/completions', req.signal, {
      messages: translate(req.messages),
      tools: req.tools,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: req.maxOutput,
      temperature: req.temperature ?? 0.2, top_p: 0.95, top_k: 20, min_p: 0.01,
      chat_template_kwargs: { enable_thinking: req.think ?? false },
      response_format: req.format ? { type: 'json_schema', json_schema: { name: 'reply', schema: req.format } } : undefined,
    }, { Authorization: `Bearer ${req.apiKey}` });
  } catch (e) {
    if (req.signal.aborted) throw e;
    throw new Error(LOST);
  }
  if (res.statusCode !== 200) throw new Error(`Strong model error ${res.statusCode}: ${(await readAll(res)).slice(0, 500)}`);

  const message: Message = { role: 'assistant', content: '' };
  const calls: { name: string; arguments: string }[] = [];
  let finish: string | undefined;
  let usage = { prompt_tokens: 0, completion_tokens: 0 };

  const handle = (line: string) => {
    if (!line.startsWith('data: {')) return;
    const part = JSON.parse(line.slice(6));
    if (part.error) throw new Error(`Strong model error: ${part.error.message ?? JSON.stringify(part.error)}`);
    if (part.usage) usage = part.usage;
    const choice = part.choices?.[0];
    if (!choice) return;
    finish = choice.finish_reason ?? finish;
    if (choice.delta?.reasoning_content) req.onThinking?.();
    if (choice.delta?.content) {
      message.content += choice.delta.content;
      req.onText(choice.delta.content);
    }
    for (const c of choice.delta?.tool_calls ?? []) {
      const call = calls[c.index] ??= { name: '', arguments: '' };
      call.name += c.function?.name ?? '';
      call.arguments += c.function?.arguments ?? '';
    }
  };

  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for await (const chunk of res) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      lines.forEach(handle);
    }
  } catch (e) {
    if (req.signal.aborted || !(e as NodeJS.ErrnoException).code) throw e;
    throw new Error(LOST);
  }
  handle(buffer + decoder.decode());
  if (!finish) throw new Error(LOST);
  if (calls.length) message.tool_calls = calls.map(c => ({ function: { name: c.name, arguments: parse(c.arguments) } }));
  return { message, truncated: finish === 'length', promptTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens };
}
