import { Message } from './ollama';

/** Text length of a message as sent, with a little for the markers around it. */
const size = (m: Message) => m.content.length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + 20;
const REMOVED = '[Output removed to save space. Call the tool again if you need it.]';
const KEEP_SHORT = 300; // Outputs this short, such as errors and approvals, are worth more than the space they take.
const MAX_WORDS = 600; // Of each earlier user message that a compact keeps.
const MAX_ALL_WORDS = 4000;

const shorten = (s: string, max: number) => s.length > max ? s.slice(0, max) + '…' : s;

/**
 * The chat as the model sees it. Ollama silently cuts a prompt that is too long, so this keeps it short enough.
 * Ollama also reuses its work on the part of a prompt that hasn't changed. So messages are only added at the end
 * until space runs out, and then enough is freed at once to last for several more steps.
 */
export class Conversation {
  messages: Message[] = [];
  private earlier: string[] = []; // What the user said before the last compact.
  private readonly changed = new Set<string>();
  private charsPerToken = 2.6; // Low, so the first estimates err towards too many tokens.

  /** For the next session. Long tool output is left out, because files may have changed by then. */
  toJSON() {
    const messages = this.messages.map(m => m.role === 'tool' && m.content.length > KEEP_SHORT ? { ...m, content: REMOVED } : m);
    return { messages, earlier: this.earlier, changed: [...this.changed], charsPerToken: this.charsPerToken };
  }

  /** The chat from an earlier session. Throws if it can't be used. */
  static from(saved: any): Conversation {
    const strings = (list: unknown) => Array.isArray(list) && list.every(s => typeof s === 'string');
    const messages = Array.isArray(saved?.messages) && saved.messages.every((m: any) => typeof m?.role === 'string' && typeof m.content === 'string');
    if (!messages || !strings(saved.earlier) || !strings(saved.changed) || !(saved.charsPerToken >= 1)) throw new Error('This is not a saved chat.');
    const chat = new Conversation();
    chat.messages = saved.messages;
    chat.earlier = saved.earlier;
    for (const path of saved.changed) chat.changed.add(path);
    chat.charsPerToken = saved.charsPerToken;
    return chat;
  }

  add(message: Message) {
    this.messages.push(message);
  }

  noteChange(path: string) {
    this.changed.add(path);
  }

  /** Estimated tokens, where `fixed` is the length of the system prompt and tool definitions. */
  tokens(fixed: number, messages = this.messages): number {
    return Math.ceil((fixed + messages.reduce((n, m) => n + size(m), 0)) / this.charsPerToken);
  }

  /** Learns the real size of this chat's text from Ollama's own count for the prompt that was just sent. */
  calibrate(fixed: number, promptTokens: number) {
    if (promptTokens < 200) return;
    const chars = fixed + this.messages.reduce((n, m) => n + size(m), 0);
    this.charsPerToken = Math.min(4, Math.max(1, (chars / promptTokens) * 0.95));
  }

  /** Removes tool output, oldest first, until the chat fits. The newest output always stays. */
  clearOutputs(fixed: number, target: number) {
    const newest = this.messages.map(m => m.role).lastIndexOf('tool');
    for (let i = 0; i < newest && this.tokens(fixed) > target; i++) {
      const m = this.messages[i];
      if (m.role === 'tool' && m.content.length > KEEP_SHORT) this.messages[i] = { ...m, content: REMOVED };
    }
  }

  /** The messages before the current request. These are what a compact replaces. */
  older(includeAll: boolean): Message[] {
    return includeAll ? this.messages.slice() : this.messages.slice(0, this.messages.map(m => m.role).lastIndexOf('user'));
  }

  /**
   * Replaces older messages with a short record. The user's own words and the list of changed files are kept by code,
   * because a small model's summary can leave out or change exactly the detail that matters later.
   */
  replaceOlder(count: number, notes: string) {
    const said = this.messages.slice(0, count).filter(m => m.role === 'user' && !m.summary).map(m => shorten(m.content, MAX_WORDS));
    this.earlier.push(...said);
    while (this.earlier.length > 1 && this.earlier.join('').length > MAX_ALL_WORDS) this.earlier.shift();
    const parts = ['[The earlier part of this chat was shortened to save space.]'];
    if (this.earlier.length) parts.push(`The user's earlier messages, oldest first:\n${this.earlier.map((s, i) => `${i + 1}. ${s}`).join('\n')}`);
    if (this.changed.size) parts.push(`Files changed so far: ${[...this.changed].join(', ')}`);
    if (notes) parts.push(`Notes on the work so far:\n${notes}`);
    this.messages.splice(0, count, { role: 'user', content: parts.join('\n\n'), summary: true }, { role: 'assistant', content: 'Understood.' });
  }

  /** Last resort: drops whole turns, oldest first. Returns false if the current request alone is too long. */
  dropOldest(fixed: number, limit: number): boolean {
    while (this.tokens(fixed) > limit) {
      const from = this.messages[0]?.summary && this.messages.filter(m => m.role === 'user').length > 2 ? 2 : 0; // The record goes last.
      const next = this.messages.findIndex((m, i) => i > from && m.role === 'user');
      if (next < 0) return false;
      this.messages.splice(from, next - from);
    }
    return true;
  }
}
