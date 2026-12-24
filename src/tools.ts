import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** What the tools need from the editor. Tests supply their own version. */
export interface Host {
  /** Returns the file's text, including unsaved editor changes. */
  read(file: string): Promise<string>;
  /** Shows the change to the user and saves it only if they approve. */
  propose(change: { file: string; relative: string; before: string | undefined; after: string }): Promise<boolean>;
  /** Errors that the editor reports now but didn't before the last saved change, or before the whole request, if it can tell. */
  newErrors?(wholeRequest?: boolean): Promise<string[]>;
  /** Asks the user whether the project's code may be run in a copy to test a fix. */
  approveCheck?(check: string, file: string): Promise<boolean>;
}

const SKIP = new Set(['node_modules', '.git', 'out', 'dist', 'build', 'target', '.venv', 'venv', '__pycache__', '.next', 'coverage']);
const MAX_LINES = 250;
const MAX_CHARS = 10_000;
const MAX_RESULTS = 100;
const MAX_WALK = 20_000;

const tool = (name: string, description: string, properties: Record<string, { type: string; description: string }>, required: string[]) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
const str = (description: string) => ({ type: 'string', description });

export const toolDefinitions = [
  tool('list_files', 'List files in the workspace, or in one folder of it.', { folder: str('Folder relative to the workspace. Omit for the whole workspace.') }, []),
  tool('search', 'Find lines containing some text in workspace files. Case-insensitive.', { text: str('Exact text to look for, not a pattern.') }, ['text']),
  tool('read_file', 'Read a text file.', { path: str('Path relative to the workspace.'), start_line: { type: 'number', description: 'First line to read, from 1. Use it to continue a long file.' } }, ['path']),
  tool('edit_file', 'Replace text in an existing file. Read the file first. The user must approve the change.', {
    path: str('Path relative to the workspace.'),
    old_text: str('Text to replace, copied exactly from the file. It must appear only once.'),
    new_text: str('Replacement text.'),
  }, ['path', 'old_text', 'new_text']),
  tool('create_file', 'Create a new file. The user must approve it.', { path: str('Path relative to the workspace.'), content: str('Full file content.') }, ['path', 'content']),
];

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

/** Resolves a model-supplied path and refuses anything outside the workspace, including through links. */
export async function resolveInside(root: string, input: string): Promise<string> {
  const target = path.resolve(root, input);
  if (!isInside(root, target)) throw new Error(`${input} is outside the workspace.`);
  const realRoot = await fs.realpath(root);
  let existing = target;
  for (;;) {
    try {
      const real = await fs.realpath(existing);
      if (!isInside(realRoot, real)) throw new Error(`${input} is outside the workspace.`);
      return target;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      existing = path.dirname(existing);
    }
  }
}

export async function* walk(dir: string, budget = { left: MAX_WALK }): AsyncGenerator<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    if (budget.left-- <= 0) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) yield* walk(full, budget);
    } else if (e.isFile()) {
      yield full;
    }
  }
}

const MAX_OVERVIEW = 2000;

/** The project's files, one folder per line. For a big project, only its folders and how many files each has. */
export async function overview(root: string, signal: AbortSignal): Promise<string> {
  const folders = new Map<string, string[]>();
  for await (const file of walk(root)) {
    signal.throwIfAborted();
    const [dir, name] = [path.relative(root, path.dirname(file)).split(path.sep).join('/'), path.basename(file)];
    folders.set(dir, [...(folders.get(dir) ?? []), name]);
  }
  const lines = (show: (names: string[]) => string) => [...folders].sort(([a], [b]) => a < b ? -1 : 1).map(([dir, names]) => `${dir ? dir + '/' : '(top folder)'}: ${show(names)}`).join('\n');
  const full = lines(names => names.join(', '));
  if (full.length <= MAX_OVERVIEW) return full;
  const short = lines(names => `${names.length} files`);
  return short.length <= MAX_OVERVIEW ? short : short.slice(0, short.lastIndexOf('\n', MAX_OVERVIEW)) + '\n[More folders are not shown. Use list_files or search.]';
}

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') throw new Error(`"${key}" is required and must be text.`);
  return value;
}

const lineOf = (s: string, at: number) => s.slice(0, at).split('\n').length;

/**
 * Finds the text to replace. Small models often get the spaces at the start or end of a line wrong, so if there is
 * no exact match this looks for whole lines that are the same apart from that. It never guesses between two places.
 */
export function findEdit(before: string, oldText: string, newText: string): { at: number; length: number; text: string } {
  const at = before.indexOf(oldText);
  if (at >= 0) {
    const places = [at];
    for (let i = before.indexOf(oldText, at + 1); i >= 0; i = before.indexOf(oldText, i + 1)) places.push(i);
    if (places.length > 1) {
      const shown = places.slice(0, 5).map(i => lineOf(before, i)).join(', ');
      throw new Error(`old_text appears more than once, at lines ${shown}${places.length > 5 ? ' and more' : ''}. Include more surrounding lines to pick one.`);
    }
    return { at, length: oldText.length, text: newText };
  }

  const eol = before.includes('\r\n') ? '\r\n' : '\n';
  const lines = before.split(eol);
  const wanted = oldText.split(eol);
  const replacement = newText.split(eol);
  while (wanted.length && !wanted[0].trim()) { wanted.shift(); if (replacement[0]?.trim() === '') replacement.shift(); }
  while (wanted.length && !wanted.at(-1)!.trim()) { wanted.pop(); if (replacement.at(-1)?.trim() === '') replacement.pop(); }
  const found: number[] = [];
  if (wanted.length) for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (wanted.every((w, j) => w.trim() === lines[i + j].trim())) found.push(i);
  }
  if (found.length === 1) {
    const [start] = found;
    const indent = (s: string) => s.match(/^\s*/)![0];
    const real = indent(lines[start]);
    const given = indent(wanted[0]);
    // Moves the new lines by as much as the old ones were off.
    const text = replacement.map(l => !l.trim() ? l : l.startsWith(given) ? real + l.slice(given.length) : l).join(eol);
    const from = lines.slice(0, start).reduce((n, l) => n + l.length + eol.length, 0);
    return { at: from, length: lines.slice(start, start + wanted.length).join(eol).length, text };
  }
  if (found.length > 1) throw new Error(`old_text appears more than once, at lines ${found.slice(0, 5).map(i => i + 1).join(', ')}. Include more surrounding lines to pick one.`);

  // Shows the most similar place, so the model can copy it instead of reading the whole file again.
  const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);
  const target = words(wanted.join(' '));
  let best = { score: 0, line: 0 };
  for (let i = 0; i < lines.length && target.size; i++) {
    const here = words(lines.slice(i, i + wanted.length).join(' '));
    const shared = [...target].filter(w => here.has(w)).length;
    const score = shared / (target.size + here.size - shared);
    if (score > best.score) best = { score, line: i };
  }
  if (best.score < 0.4) throw new Error('old_text was not found. Read the file again and copy the text exactly.');
  const near = lines.slice(best.line, best.line + Math.min(wanted.length, 30)).join('\n').slice(0, 2000);
  throw new Error(`old_text was not found. The most similar text, at line ${best.line + 1}, is:\n${near}\nIf that is the place, copy it exactly as old_text.`);
}

/** The new text with a few lines around it, so the model can see what its edit did. */
function changedLines(after: string, at: number, length: number): string {
  const lines = after.split(/\r?\n/);
  const first = Math.max(1, lineOf(after, at) - 2);
  const last = Math.min(lines.length, lineOf(after, at + length) + 2);
  const shown = lines.slice(first - 1, last);
  const cut = shown.length > 24 ? [...shown.slice(0, 12), '…', ...shown.slice(-12)] : shown;
  return `(lines ${first}-${last})\n${cut.join('\n').slice(0, 1500)}`;
}

async function errorReport(host: Host): Promise<string> {
  const errors = await host.newErrors?.() ?? [];
  if (!errors.length) return '';
  return `\nThe editor now reports new errors. If the job isn't finished they may be expected; otherwise fix them:\n${errors.slice(0, 10).join('\n').slice(0, 1500)}`;
}

/** Runs one tool call and returns what the model should see. */
export async function runTool(name: string, args: Record<string, unknown>, root: string, host: Host, signal: AbortSignal): Promise<string> {
  const relative = (file: string) => path.relative(root, file).split(path.sep).join('/');

  switch (name) {
    case 'list_files': {
      const dir = await resolveInside(root, typeof args.folder === 'string' ? args.folder : '.');
      const found: string[] = [];
      for await (const file of walk(dir)) {
        signal.throwIfAborted();
        if (found.length === MAX_RESULTS) return found.join('\n') + `\n[Only the first ${MAX_RESULTS} files are shown. List a folder or use search.]`;
        found.push(relative(file));
      }
      return found.join('\n') || 'No files.';
    }

    case 'search': {
      const query = text(args, 'text').toLowerCase();
      if (!query.trim()) throw new Error('"text" must not be empty.');
      const found: string[] = [];
      for await (const file of walk(root)) {
        signal.throwIfAborted();
        if ((await fs.stat(file)).size > 1_000_000) continue;
        const content = await fs.readFile(file, 'utf8');
        if (content.includes('\0')) continue;
        for (const [i, line] of content.split(/\r?\n/).entries()) {
          if (!line.toLowerCase().includes(query)) continue;
          found.push(`${relative(file)}:${i + 1}: ${line.trim().slice(0, 160)}`);
          if (found.length === 50) return found.join('\n') + '\n[Only the first 50 matches are shown.]';
        }
      }
      return found.join('\n') || 'No matches.';
    }

    case 'read_file': {
      const file = await resolveInside(root, text(args, 'path'));
      const lines = (await host.read(file)).split(/\r?\n/);
      const start = Math.max(1, Math.floor(Number(args.start_line) || 1));
      if (start > lines.length) throw new Error(`The file has only ${lines.length} lines.`);
      let end = start - 1;
      let size = 0;
      while (end < lines.length && end - start + 1 < MAX_LINES && size + lines[end].length + 1 <= MAX_CHARS) size += lines[end++].length + 1;
      if (end < start) return lines[end].slice(0, MAX_CHARS) + `\n[Line ${start} is too long to show in full.]`;
      const body = lines.slice(start - 1, end).join('\n');
      return end < lines.length ? `${body}\n[Showing lines ${start}-${end} of ${lines.length}. Continue with start_line ${end + 1}.]` : body;
    }

    case 'edit_file': {
      const file = await resolveInside(root, text(args, 'path'));
      const before = await host.read(file);
      const eol = before.includes('\r\n') ? '\r\n' : '\n';
      const toEol = (s: string) => s.replace(/\r?\n/g, eol);
      const oldText = toEol(text(args, 'old_text'));
      const newText = toEol(text(args, 'new_text'));
      if (!oldText) throw new Error('"old_text" must not be empty.');
      if (oldText === newText) throw new Error('old_text and new_text are the same.');
      const { at, length, text: inserted } = findEdit(before, oldText, newText);
      const after = before.slice(0, at) + inserted + before.slice(at + length);
      if (after === before) throw new Error('This edit changes nothing. The file already has that text.');
      const approved = await host.propose({ file, relative: relative(file), before, after });
      return approved ? `The user approved the edit and it is saved. The file now has:\n${changedLines(after, at, inserted.length)}` + await errorReport(host) : 'The user rejected this edit. Nothing changed. Ask what they want instead.';
    }

    case 'create_file': {
      const file = await resolveInside(root, text(args, 'path'));
      const exists = await fs.stat(file).then(() => true, () => false);
      if (exists) throw new Error('That path already exists. Use edit_file.');
      const approved = await host.propose({ file, relative: relative(file), before: undefined, after: text(args, 'content') });
      return approved ? 'The user approved the new file and it is saved.' + await errorReport(host) : 'The user rejected this file. Nothing was created. Ask what they want instead.';
    }

    default:
      throw new Error(`There is no tool called ${name}.`);
  }
}
