import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Check } from './check';
import { Host, resolveInside, runTool, walk } from './tools';

// What surrounds the model on harder requests: sorting the request, a checklist, and one small job at a time.
// Small models do well at one focused edit and badly at holding a whole job in mind, so the code keeps track instead.

export interface Step { file: string; change: string; state: 'todo' | 'doing' | 'done' | 'skipped' }
export interface Edit { path: string; diff: string }
export type Kind = 'answer' | 'small' | 'several' | 'wrong_result';

const text = { type: 'string' };
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties) });
const list = (items: unknown, maxItems: number) => ({ type: 'array', items, maxItems });

export const SORT = {
  format: object({ kind: { type: 'string', enum: ['answer', 'small', 'several', 'wrong_result'] }, search: list(text, 4) }),
  prompt: (request: string) => `Sort this request. Don't do it yet.

Request: ${request}

kind is one of:
- "answer": nothing in the project may change now. The user asks a question, wants an explanation, a suggestion or a plan, tells you something to remember for later, or says to wait or just say ok.
- "several": the user wants a change that has to be made in more than one place, such as adding a setting, an option, a command or a category, or renaming something that is used in several files.
- "wrong_result": the user says that code gives a wrong result, and wants it fixed.
- "small": any other change, or a go-ahead such as "yes, do that". Use this when you are not sure.
search: up to 4 names or words to look for in the code, copied from the request. Most specific first.`,
};

export const SIMILAR = {
  format: object({ similar: text }),
  prompt: (request: string, found: string) => `The user's request: ${request}

Lines in the project that may matter:
${found}

If the request adds something new, such as a setting, an option, a command or a category, name one existing item of the same kind, exactly as it is written in the code. The places where that item appears show where the new one has to go. Pick one with a distinctive name. If the request adds nothing new, give an empty text.`,
};

export const PLAN = {
  format: object({ steps: list(object({ file: text, change: text }), 8) }),
  prompt: (request: string, found: string) => `The user's request: ${request}

Lines in the project that may matter:
${found}

Write the checklist for this request: one step for each file that has to change, with every change that file needs. Put files that define something before files that use it.
- change says exactly what to add or replace, with the names and values from the request.
- Something new has to be added in each place where an existing item of the same kind is defined, read, passed on, used or documented.
- Only list files that must change. Leave out tests, unless the request mentions them or they use a name that is being renamed.`,
};

export const REVIEW = {
  format: object({ missing: list(object({ file: text, change: text }), 4) }),
  prompt: (request: string, edits: Edit[], found: string, errors: string[]) => `The user's request: ${request}

These changes were made for it:
${showEdits(edits)}

Lines in the project now:
${found}
${errors.length ? `\nThe editor reports these new errors, which must be fixed:\n${errors.slice(0, 8).join('\n').slice(0, 1200)}\n` : ''}
List only places that still must change for the request to work. If nothing is missing, give an empty list. Don't list improvements, tests or anything that the request didn't ask for.`,
};

export const CHECK = {
  format: object({ file: text, checks: list(object({ expression: text, expected: text, tolerance: { type: 'number' } }), 3) }),
  prompt: (request: string, found: string) => `The user's request: ${request}

${found}

Write a check that shows the problem: it fails now, and passes once the code is right.
- file: the file that exports the function with the problem.
- expression: one JavaScript expression that calls the exported function by its name, with the inputs from the request. Example: total([1, 2]).at(-1)
- expected: what the request says it should give, as a plain JavaScript value that doesn't use the project's code. Example: 3 or Math.log(6) or ["a", "b"]
- tolerance: how far a number may be off. Use 0 for exact values. If the request says "about", use half of the last digit it gives, so 0.05 for 19.3.
Use what the request says is right, not what the code does now.`,
};

const MAX_EDIT = 1500;
export const showEdits = (edits: Edit[]) => edits.map(e => `${e.path}:\n${e.diff}`).join('\n\n').slice(-6000) || '(none)';

/** The lines that differ, without the unchanged start and end. */
export function difference(before: string | undefined, after: string): string {
  const a = before === undefined ? [] : before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [...a.slice(start, a.length - end).map(l => `- ${l}`), ...b.slice(start, b.length - end).map(l => `+ ${l}`)].join('\n').slice(0, MAX_EDIT);
}

/** Lines that contain any of the terms, grouped by file. A very common term is cut short instead of filling the space. */
export async function survey(root: string, host: Host, terms: string[], signal: AbortSignal, max = 60): Promise<{ text: string; files: string[] }> {
  const files = new Map<string, Map<number, string>>();
  const hits = new Map<string, number>();
  const wanted = [...new Set(terms.map(t => t.trim()).filter(t => t.length > 1 && t.length < 80))].slice(0, 6);
  for (const term of wanted) {
    const found = (await runTool('search', { text: term }, root, host, signal)).split('\n').map(l => l.match(/^(.+?):(\d+): (.*)$/)).filter(m => m !== null);
    const perFile = new Map<string, number>();
    for (const [, file, line, code] of found.slice(0, 50)) {
      const n = (perFile.get(file) ?? 0) + 1;
      perFile.set(file, n);
      if (n > 6) continue;
      if (!files.has(file)) files.set(file, new Map());
      files.get(file)!.set(Number(line), code.slice(0, 140));
    }
    // A file counts for more when it matches a term that few files have.
    for (const file of perFile.keys()) hits.set(file, (hits.get(file) ?? 0) + 1 / perFile.size);
  }
  const order = [...files.keys()].sort((a, b) => hits.get(b)! - hits.get(a)!);
  const lines: string[] = [];
  for (const file of order) {
    lines.push(`${file}:`);
    for (const [n, code] of [...files.get(file)!].sort((a, b) => a[0] - b[0])) lines.push(`  ${n}: ${code}`);
    if (lines.length > max) break;
  }
  return { text: lines.slice(0, max).join('\n') || '(nothing found)', files: order };
}

/** A file's text if it is short enough to show whole. */
export async function shortFile(root: string, host: Host, file: string, max = 11_000): Promise<string | undefined> {
  try {
    const content = await host.read(await resolveInside(root, file));
    return content.length <= max ? content.replace(/\r\n/g, '\n') : undefined;
  } catch {
    return undefined;
  }
}

/** Keeps steps for files that are in the workspace, or can be created there, with one step for each file. */
export async function tidy(root: string, wanted: { file: string; change: string }[] | undefined, signal: AbortSignal): Promise<Step[]> {
  const steps: Step[] = [];
  for (const { file, change } of wanted ?? []) {
    if (!file?.trim() || !change?.trim()) continue;
    let name = file.trim().replace(/^\.?[\\/]+/, '').split(path.sep).join('/');
    try {
      if ((await fs.stat(await resolveInside(root, name)).catch(() => undefined))?.isDirectory()) continue;
      if (!name.includes('/') && !(await exists(root, name))) name = await byName(root, name, signal) ?? name;
    } catch {
      continue;
    }
    const same = steps.find(s => s.file === name);
    if (same) same.change += `\nAlso: ${change.trim()}`;
    else steps.push({ file: name, change: change.trim(), state: 'todo' });
  }
  return steps;
}

export const exists = async (root: string, file: string) => fs.stat(await resolveInside(root, file)).then(s => s.isFile(), () => false);

/** The path of the only file with this name. The model often leaves out the folder. */
async function byName(root: string, name: string, signal: AbortSignal): Promise<string | undefined> {
  const found: string[] = [];
  for await (const file of walk(root)) {
    signal.throwIfAborted();
    if (path.basename(file) === name) found.push(path.relative(root, file).split(path.sep).join('/'));
  }
  return found.length === 1 ? found[0] : undefined;
}

const TICK = { todo: '[ ]', doing: '[>]', done: '[x]', skipped: '[-]' };
export const showSteps = (steps: Step[]) => steps.map((s, i) => `${TICK[s.state]} ${i + 1}. ${s.file}: ${s.change}`).join('\n');

/** The whole prompt for one step. It starts from nothing, so it carries everything the model needs. */
export function stepPrompt(request: string, steps: Step[], step: Step, edits: Edit[], content: string | undefined, isNew: boolean, found: string): string {
  return [
    `The user's request: ${request}`,
    `It is done one file at a time. The checklist, where [x] is done:\n${showSteps(steps)}`,
    edits.length ? `Changes already made in this request. Use the same names:\n${showEdits(edits)}` : '',
    isNew ? `${step.file} doesn't exist yet.` : content !== undefined ? `${step.file} now contains:\n\`\`\`\n${content}\n\`\`\`` : `${step.file} is long. These lines may matter. Read the part you need before you edit it:\n${found}`,
    `Do only step ${steps.indexOf(step) + 1} now, in ${step.file}: ${step.change}\n${isNew ? 'Create it with create_file.' : 'Use edit_file, once for each place that has to change.'} Leave the rest of the file alone. The other files are handled in other steps. When this file is right, reply with one short sentence and no tool call.`,
  ].filter(Boolean).join('\n\n');
}

export const describe = (checks: Check[]) => checks.map(c => `${c.expression} should give ${c.expected}${c.tolerance ? ` (within ${c.tolerance})` : ''}`).join('\n');

export function fixPrompt(request: string, checks: Check[], result: string, content: string | undefined, found: string, tried: string[]): string {
  return [
    `The user's request: ${request}`,
    content !== undefined ? `${checks[0].file} now contains:\n\`\`\`\n${content}\n\`\`\`` : `Lines that may matter. Read the code before you edit it:\n${found}`,
    `This was really run, and shows the problem:\n${result}`,
    tried.length ? `These fixes were tried and did NOT work, so the mistake is somewhere else:\n${tried.join('\n\n')}` : '',
    `Find the cause. Work through the code with the values above, one line at a time, and compare each line with what its comments and names say it should do. The mistake is usually in one small expression. Don't rewrite code that is already right, and don't write code that only suits these inputs.
Then fix it with one edit_file call. Your fix is tried on a copy of the project straight away, and you are told what the code gives.`,
  ].filter(Boolean).join('\n\n');
}
