const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const log = $('log');
const input = $('input');
let busy = false;
let reply; // { element, text } for the reply being streamed
let drawing; // Pending animation frame for that reply
let tool;
let slowTimer;

// ---- Building blocks. Everything from the model or the project is inserted as text, never as HTML. ----

const ICONS = {
  folder: 'M1.75 4.25v8a1 1 0 0 0 1 1h10.5a1 1 0 0 0 1-1v-6.5a1 1 0 0 0-1-1H8L6.5 3.25H2.75a1 1 0 0 0-1 1Z',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM10.3 10.3l3.45 3.45',
  file: 'M9 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V5.5L9 1.75ZM9 1.75V5.5h3.75',
  edit: 'M10.75 2.75l2.5 2.5-8 8-3.25.75.75-3.25 8-8ZM9 4.5 11.5 7',
  add: 'M9 1.75H4.25a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V5.5L9 1.75ZM8 6.75v4.5M5.75 9h4.5',
  check: 'M3 8.5 6.25 11.75 13 4.75',
  cross: 'M4 4l8 8M12 4l-8 8',
  info: 'M8 14.25A6.25 6.25 0 1 0 8 1.75a6.25 6.25 0 0 0 0 12.5ZM8 7.25v3.75M8 5v.01',
  copy: 'M5.75 5.75h7.5v7.5h-7.5zM10.25 5.75v-3h-7.5v7.5h3',
  chevron: 'M6 4l4 4-4 4',
  send: 'M8 13V3.25M3.75 7.5 8 3.25l4.25 4.25',
  stop: 'M4.5 4.5h7v7h-7z',
  chip: 'M4.25 4.25h7.5v7.5h-7.5zM6.25 1.75v2.5M9.75 1.75v2.5M6.25 11.75v2.5M9.75 11.75v2.5M1.75 6.25h2.5M1.75 9.75h2.5M11.75 6.25h2.5M11.75 9.75h2.5',
  map: 'M1.75 3.75 6 2.25l4 1.5 4.25-1.5v10L10 13.75l-4-1.5-4.25 1.5v-10ZM6 2.25v10M10 3.75v10',
  agent: 'M2.75 2.75h10.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1ZM4.75 6 6.75 8l-2 2M8.5 10.25h2.75',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', `icon ${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

function make(tag, className = '', ...children) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

function button(className, name, label, onclick) {
  const b = make('button', className, icon(name), label);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}

/** Changes the log, and keeps it scrolled to the end if it was there before. */
function update(change) {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const result = change();
  if (atBottom) log.scrollTop = log.scrollHeight;
  return result;
}
const add = el => update(() => { log.append(el); return el; });

// ---- Replies ----

const inline = pieces => pieces.map(p =>
  typeof p === 'string' ? p : p.code !== undefined ? make('code', '', p.code) : p.bold ? make('strong', '', ...inline(p.bold)) : make('em', '', p.italic));

function codeBlock({ language, text }) {
  const copy = button('ghost', 'copy', 'Copy', async () => {
    try {
      await navigator.clipboard.writeText(text);
      copy.replaceChildren(icon('check'), 'Copied');
    } catch {
      copy.replaceChildren(icon('cross'), "Couldn't copy");
    }
    setTimeout(() => copy.replaceChildren(icon('copy'), 'Copy'), 1500);
  });
  return make('div', 'code', make('div', 'code-bar', make('span', '', language || 'code'), copy), make('pre', '', text));
}

function list({ items }) {
  const top = make('div');
  const open = []; // Lists from the outermost to the current one: { indent, element }
  for (const item of items) {
    while (open.length && item.indent < open.at(-1).indent) open.pop();
    let level = open.at(-1);
    const tag = item.number === undefined ? 'UL' : 'OL';
    if (level && item.indent < level.indent + 2 && level.element.tagName !== tag) { open.pop(); level = open.at(-1); }
    if (!level || item.indent >= level.indent + 2) {
      const element = make(tag);
      if (item.number !== undefined) element.start = item.number;
      (level?.element.lastElementChild ?? top).append(element);
      open.push(level = { indent: item.indent, element });
    }
    level.element.append(make('li', '', ...inline(item.content)));
  }
  return top;
}

const BLOCKS = {
  code: codeBlock,
  list,
  heading: b => make('h3', '', ...inline(b.content)),
  rule: () => make('hr'),
  text: b => make('p', '', ...inline(b.content)),
  table: b => make('div', 'table', make('table', '',
    make('thead', '', make('tr', '', ...b.head.map(c => make('th', '', ...inline(c))))),
    make('tbody', '', ...b.rows.map(r => make('tr', '', ...r.map(c => make('td', '', ...inline(c)))))))),
};

function drawReply() {
  cancelAnimationFrame(drawing);
  drawing = undefined;
  if (reply) update(() => reply.element.replaceChildren(...parseMarkdown(reply.text).map(b => BLOCKS[b.type](b))));
}
function endReply() {
  if (drawing !== undefined) drawReply();
  reply = undefined;
}

// ---- Messages from the extension ----

function setStatus(text) {
  clearTimeout(slowTimer);
  $('status').textContent = text;
  $('status').hidden = !text;
}

const TOOLS = {
  list_files: ['folder', 'Listed files'],
  search: ['search', 'Searched for'],
  read_file: ['file', 'Read'],
  edit_file: ['edit', 'Edit'],
  create_file: ['add', 'New file'],
};

const handlers = {
  model: m => {
    $('model').replaceChildren(icon('chip'), make('span', '', m.name));
    $('map').hidden = !m.map;
    $('map').replaceChildren(icon('map'), make('span', '', m.map === 'cut' ? 'CONTEXT.md (start only)' : 'CONTEXT.md'));
    $('map').title = m.map === 'cut' ? 'The project map is too long, so only the first 4,000 characters are used.' : 'The project map is sent with every request.';
  },
  clear: () => { reply = tool = undefined; log.replaceChildren(); setStatus(''); input.focus(); },
  user: m => { add(make('div', 'user', m.text)); log.scrollTop = log.scrollHeight; },
  busy: m => {
    busy = m.busy;
    $('send').hidden = busy;
    $('stop').hidden = !busy;
    if (!busy) { setStatus(''); endReply(); }
  },
  waiting: () => {
    endReply();
    setStatus('Thinking…');
    slowTimer = setTimeout(() => setStatus('Loading the model. The first time can take a minute or two; stopping starts it over.'), 8000);
  },
  text: m => {
    setStatus('Writing…');
    reply ??= { element: add(make('div', 'reply')), text: '' };
    reply.text += m.text;
    drawing ??= requestAnimationFrame(drawReply);
  },
  tool: m => {
    endReply();
    setStatus('Working…');
    const [name, label] = TOOLS[m.name] ?? ['agent', m.name];
    const summary = make('summary', '', icon(name), make('span', 'tool-name', `${label} `, make('span', 'detail', m.detail)), icon('chevron'));
    tool = add(make('details', 'tool', summary));
  },
  toolEnd: m => update(() => {
    tool.append(make('pre', '', m.output));
    if (m.ok) return;
    tool.classList.add('failed');
    tool.querySelector('.tool-name').append(' (failed)');
  }),
  notice: m => add(make('div', 'notice', icon('info'), make('span', '', m.text))),
  approval: m => {
    setStatus('');
    const decide = approved => () => vscode.postMessage({ type: 'decide', id: m.id, approved });
    const card = add(make('div', 'approval',
      make('div', 'approval-title', icon(m.isNew ? 'add' : 'edit'), make('span', '', m.isNew ? 'Create ' : 'Save the edit to ', make('strong', '', m.path), '?')),
      make('p', '', m.isNew ? 'Check the file in the editor first.' : 'Check the diff in the editor first.'),
      make('div', 'buttons', button('primary', 'check', 'Approve', decide(true)), button('secondary', 'cross', 'Reject', decide(false)))));
    card.dataset.id = m.id;
    card.dataset.path = m.path;
    log.scrollTop = log.scrollHeight;
  },
  decided: m => {
    const card = [...log.querySelectorAll('.approval')].find(c => c.dataset.id === m.id);
    if (!card) return;
    card.className = `decided ${m.approved ? 'approved' : 'rejected'}`;
    card.replaceChildren(icon(m.approved ? 'check' : 'cross'), make('span', '', m.approved ? 'You approved the change to ' : 'Rejected the change to ', make('span', 'detail', card.dataset.path)));
  },
};

window.addEventListener('message', e => handlers[e.data.type]?.(e.data));

// ---- Input ----

$('form').addEventListener('submit', e => {
  e.preventDefault();
  const text = input.value.trim();
  if (busy || !text) return;
  vscode.postMessage({ type: 'ask', text });
  input.value = '';
});
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); }
});
$('stop').addEventListener('click', () => vscode.postMessage({ type: 'stop' }));

$('send').append(icon('send'));
$('stop').append(icon('stop'));
$('logo').append(icon('agent'));
for (const [name, text] of [
  ['folder', 'Explain how this project works'],
  ['file', 'Explain the file I have open'],
  ['search', 'Look for bugs in the file I have open'],
]) $('ideas').append(button('idea', name, text, () => { input.value = text; input.focus(); }));

vscode.postMessage({ type: 'ready' });
