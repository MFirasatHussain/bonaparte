import * as fs from 'node:fs';
import * as path from 'node:path';

/** A message to the chat page. */
export interface Post { type: string; [key: string]: any }

export interface SavedChat {
  version: 1;
  /** What the chat page showed, so that it can show it again. */
  posts: Post[];
  /** What the model knows of the chat. */
  agent: unknown;
  /** A test result that the model hasn't been told yet. */
  tested: string;
  /** Cards of a new session must not get the ID of an old one. */
  nextId: number;
}

const SHOWN = new Set(['user', 'text', 'tool', 'toolEnd', 'notice', 'approval', 'approveCheck', 'offerTests', 'decided', 'plan', 'usage']);

/** Adds a message to the list if it is part of the chat, and not just a state of the page. Returns the new list. */
export function record(posts: Post[], m: Post, max = 1000): Post[] {
  if (!SHOWN.has(m.type) && !(m.type === 'compact' && m.state === 'done')) return posts;
  const last = posts.at(-1);
  // A reply arrives in hundreds of pieces.
  if (m.type === 'text' && last?.type === 'text') return [...posts.slice(0, -1), { ...last, text: last.text + m.text }];
  if (m.type === 'usage') posts = posts.filter(p => p.type !== 'usage');
  if (m.type === 'user' && posts.length >= max) {
    // A very long chat loses its oldest requests. Cutting inside one would leave results without their tool.
    const from = posts.findIndex((p, i) => p.type === 'user' && i >= posts.length - max / 2);
    posts = from < 0 ? [] : posts.slice(from);
  }
  return [...posts, m];
}

/** Returns undefined if there is no saved chat, or not a usable one. */
export function loadChat(file: string): SavedChat | undefined {
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as SavedChat;
    const usable = saved.version === 1 && Array.isArray(saved.posts) && saved.posts.every(p => typeof p?.type === 'string')
      && typeof saved.tested === 'string' && Number.isInteger(saved.nextId);
    return usable ? saved : undefined;
  } catch {
    return undefined;
  }
}

/** Writes a second file first, so that a crash can't leave half a chat. It doesn't wait, because VS Code may be closing. */
export function saveChat(file: string, chat: SavedChat) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(chat));
  fs.renameSync(`${file}.new`, file);
}

/** Earlier chats are in a folder next to the current one. */
const earlierFolder = (file: string) => path.join(path.dirname(file), 'chats');

export interface EarlierChat { file: string; title: string; at: number }

function byAge(file: string): { file: string; at: number }[] {
  const folder = earlierFolder(file);
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder).filter(name => name.endsWith('.json'))
    .map(name => ({ file: path.join(folder, name), at: fs.statSync(path.join(folder, name)).mtimeMs }))
    .sort((a, b) => b.at - a.at);
}

/** The earlier chats, newest first. The title is the first request. Damaged files are left out. */
export function earlierChats(file: string): EarlierChat[] {
  return byAge(file).flatMap(chat => {
    const title = loadChat(chat.file)?.posts.find(p => p.type === 'user')?.text;
    return typeof title === 'string' ? [{ ...chat, title }] : [];
  });
}

/** Moves the current chat to the earlier ones. It keeps its date, which is that of its last request. */
export function shelveChat(file: string) {
  fs.rmSync(`${file}.new`, { force: true });
  if (!fs.existsSync(file)) return;
  fs.mkdirSync(earlierFolder(file), { recursive: true });
  let id = Date.now();
  while (fs.existsSync(path.join(earlierFolder(file), `${id}.json`))) id++;
  fs.renameSync(file, path.join(earlierFolder(file), `${id}.json`));
}

/** Makes an earlier chat the current one, and the current one an earlier one. */
export function swapChat(file: string, earlier: string) {
  shelveChat(file);
  fs.renameSync(earlier, file);
}

/** Deletes the oldest of the earlier chats if there are too many. */
export function pruneChats(file: string, max = 50) {
  for (const chat of byAge(file).slice(max)) fs.rmSync(chat.file, { recursive: true, force: true });
}
