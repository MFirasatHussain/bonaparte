import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/** What the tools need from the editor. Tests supply their own version. */
export interface Host {
  /** Returns the file's text, including unsaved editor changes. */
  read(file: string): Promise<string>;
  /** Shows the change to the user and saves it only if they approve. */
  propose(change: { file: string; relative: string; before: string | undefined; after: string }): Promise<boolean>;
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

async function* walk(dir: string, budget = { left: MAX_WALK }): AsyncGenerator<string> {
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

function text(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string') throw new Error(`"${key}" is required and must be text.`);
  return value;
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
      const at = before.indexOf(oldText);
      if (at < 0) throw new Error('old_text was not found. Read the file again and copy the text exactly.');
      if (before.indexOf(oldText, at + 1) >= 0) throw new Error('old_text appears more than once. Include more surrounding lines.');
      if (oldText === newText) throw new Error('old_text and new_text are the same.');
      const after = before.slice(0, at) + newText + before.slice(at + oldText.length);
      const approved = await host.propose({ file, relative: relative(file), before, after });
      return approved ? 'The user approved the edit and it is saved.' : 'The user rejected this edit. Nothing changed. Ask what they want instead.';
    }

    case 'create_file': {
      const file = await resolveInside(root, text(args, 'path'));
      const exists = await fs.stat(file).then(() => true, () => false);
      if (exists) throw new Error('That path already exists. Use edit_file.');
      const approved = await host.propose({ file, relative: relative(file), before: undefined, after: text(args, 'content') });
      return approved ? 'The user approved the new file and it is saved.' : 'The user rejected this file. Nothing was created. Ask what they want instead.';
    }

    default:
      throw new Error(`There is no tool called ${name}.`);
  }
}
