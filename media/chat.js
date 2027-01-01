const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const log = $('log');
const input = $('input');
let busy = false;
let reply; // { element, text } for the reply being streamed
let drawing; // Pending animation frame for that reply
let tool;
let plan; // The element with the checklist of the current request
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
  compact: 'M8 1.75v4M5.75 3.75 8 6l2.25-2.25M8 14.25v-4M5.75 12.25 8 10l2.25 2.25M2.75 8h10.5',
  think: 'M6 12.25h4M6.75 14.25h2.5M8 1.75a4.25 4.25 0 0 0-2.5 7.7c.4.3.5.6.5 1v.3h4v-.3c0-.4.1-.7.5-1A4.25 4.25 0 0 0 8 1.75Z',
  mic: 'M8 10.25a2.25 2.25 0 0 0 2.25-2.25V4a2.25 2.25 0 0 0-4.5 0v4A2.25 2.25 0 0 0 8 10.25ZM3.75 7.75a4.25 4.25 0 0 0 8.5 0M8 12v2.25M5.75 14.25h4.5',
  run: 'M5 3.25v9.5l7.5-4.75L5 3.25Z',
  list: 'M2.5 4.25l1 1 1.75-2M2.5 9.75l1 1 1.75-2M7.75 4.5h5.75M7.75 10h5.75',
  send: 'M8 13V3.25M3.75 7.5 8 3.25l4.25 4.25',
  stop: 'M4.5 4.5h7v7h-7z',
  dot: 'M8 10.25a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5Z',
  chip: 'M4.25 4.25h7.5v7.5h-7.5zM6.25 1.75v2.5M9.75 1.75v2.5M6.25 11.75v2.5M9.75 11.75v2.5M1.75 6.25h2.5M1.75 9.75h2.5M11.75 6.25h2.5M11.75 9.75h2.5',
  map: 'M1.75 3.75 6 2.25l4 1.5 4.25-1.5v10L10 13.75l-4-1.5-4.25 1.5v-10ZM6 2.25v10M10 3.75v10',
  hat: 'M1 20C5 24 9 21 12 16 15 10 19 5 24 5s9 5 12 11c3 5 7 8 11 4 1 10-6 16-13 15-3-2-6-3-10-3s-7 1-10 3C7 36 0 30 1 20ZM31 14.5a3.6 3.6 0 1 0 0 7.2 3.6 3.6 0 0 0 0-7.2ZM31 16.6a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3ZM30 23h2l1.6 7.2-2-.8Z', // Napoleon's bicorne
  agent: 'M2.75 2.75h10.5a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1H2.75a1 1 0 0 1-1-1v-8.5a1 1 0 0 1 1-1ZM4.75 6 6.75 8l-2 2M8.5 10.25h2.75',
};

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', name === 'hat' ? '0 4 48 32' : '0 0 16 16');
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
  $('status').classList.toggle('marching', !!text); // It stands still while it waits for the user.
  if ($('status-text').textContent !== text) $('status-text').textContent = text;
}

/** The hat on the message box greets each request. */
function tipHat() {
  const hat = $('status').querySelector('.hat');
  hat.classList.remove('tip');
  hat.getBoundingClientRect(); // Lets the animation start again.
  hat.classList.add('tip');
}

const TOOLS = {
  list_files: ['folder', 'Listed files'],
  search: ['search', 'Searched for'],
  read_file: ['file', 'Read'],
  edit_file: ['edit', 'Edit'],
  create_file: ['add', 'New file'],
  check: ['run', 'Ran check:'],
  tests: ['run', 'Ran tests:'],
};

const handlers = {
  model: m => {
    $('model').hidden = false;
    $('model').dataset.strong = m.strong ? 'yes' : '';
    $('model').replaceChildren(icon('chip'), make('span', '', m.strong ? 'Strong' : 'Fast'));
    $('model').title = m.strong
      ? `Strong: ${m.name}. Better at harder requests, but slower, and other programs may slow down while it runs. It closes after 5 idle minutes. Click for Fast.`
      : `Fast: ${m.name}. Good for questions and small edits. Click for Strong, which is better at harder requests but slower and uses nearly all free memory.`;
    $('map').hidden = !m.map;
    $('make-map').hidden = m.map !== 'none';
    $('map').replaceChildren(icon('map'), make('span', '', { none: 'Add map', cut: 'CONTEXT.md (start only)', full: 'CONTEXT.md' }[m.map] ?? ''));
    $('map').title = {
      none: 'Have the model write CONTEXT.md, a short map of your project that helps it find the right file. You approve it before it is saved.',
      cut: 'CONTEXT.md, the project map, is too long, so only the first 4,000 characters are used. Click to have the model update it.',
      full: 'CONTEXT.md, the project map, is sent with every request. Click to have the model update it.',
    }[m.map] ?? '';
    $('map').setAttribute('aria-label', m.map === 'none' ? 'Add a project map' : 'Update the project map, CONTEXT.md');
  },
  clear: () => { reply = tool = plan = undefined; log.replaceChildren(); setStatus(''); $('usage').hidden = true; input.focus(); },
  /** Shows a chat again from the messages that made it, on a page that was just loaded. */
  restore: m => {
    reply = tool = plan = undefined;
    log.replaceChildren();
    for (const post of m.posts) {
      if (post.type === 'user') handlers.busy({ busy: false }); // Ends the request before it.
      handlers[post.type]?.(post);
    }
    handlers.busy(m);
    log.scrollTop = log.scrollHeight;
  },
  usage: m => {
    const percent = Math.min(100, Math.round((m.used / m.limit) * 100));
    $('usage').hidden = false;
    $('usage').replaceChildren(icon('compact'), `${percent}%`);
    $('usage').title = `The chat uses ${percent}% of the space the model has. Old tool output is removed when it's full. Click to compact the chat now.`;
    $('usage').setAttribute('aria-label', `${percent}% of context used. Compact the chat`);
  },
  voice: m => {
    const on = m.state === 'on';
    $('mic').classList.toggle('on', on);
    $('mic').setAttribute('aria-pressed', on);
    $('mic').title = on ? 'Finish, and put the text in the message box' : 'Speak';
    if (m.text) { input.value = input.value.trim() ? `${input.value.trimEnd()} ${m.text}` : m.text; }
    if (!on) input.focus();
  },
  compact: m => {
    if (m.state === 'start') { endReply(); setStatus('Compacting the chat…'); return; }
    setStatus('');
    add(make('div', 'notice', icon('compact'), make('span', '', 'Earlier messages were shortened to notes for the model. You can still read them here.')));
  },
  user: m => { plan = undefined; add(make('div', 'user', m.text)); log.scrollTop = log.scrollHeight; tipHat(); },
  busy: m => {
    busy = m.busy;
    if (!busy) tool?.classList.remove('running');
    $('send').hidden = busy;
    $('stop').hidden = !busy;
    $('model').disabled = $('map').disabled = busy;
    if (!busy) { setStatus(''); endReply(); }
  },
  waiting: () => {
    endReply();
    setStatus('Marching…');
    slowTimer = setTimeout(() => setStatus($('model').dataset.strong ? 'Still marching… Strong takes longer, mostly to read files.' : 'Loading the model. The first time can take a minute or two; stopping starts it over.'), 8000);
  },
  starting: () => setStatus('Starting the strong model. This can take a minute or so.'),
  thinking: () => setStatus('Planning the campaign…'),
  think: m => {
    $('think').hidden = false;
    $('think').setAttribute('aria-pressed', m.on);
    $('think').replaceChildren(icon('think'), make('span', '', 'Think'));
    $('think').title = m.on ? 'On: the model reasons before each step. Slower, but better at harder requests.' : 'Off: faster replies. Turn on for harder requests.';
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
    tool = add(make('details', 'tool running', summary));
  },
  toolEnd: m => update(() => {
    tool.append(make('pre', '', m.output));
    tool.classList.remove('running');
    if (m.open) { tool.open = true; tool.lastChild.scrollTop = tool.lastChild.scrollHeight; }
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
  approveCheck: m => {
    setStatus('');
    const decide = approved => () => vscode.postMessage({ type: 'decide', id: m.id, approved });
    const card = add(make('div', 'approval',
      make('div', 'approval-title', icon('run'), make('span', '', 'Run ', make('strong', '', m.path), ' to test the fix?')),
      make('pre', 'check', m.check),
      make('p', '', "This check, any corrected version of it and the fixes run in a temporary copy of your project. They can't change your files, start programs or use the network."),
      make('div', 'buttons', button('primary', 'check', 'Run it', decide(true)), button('secondary', 'cross', "Don't run", decide(false)))));
    card.dataset.id = m.id;
    card.dataset.path = m.path;
    card.dataset.check = 'yes';
    log.scrollTop = log.scrollHeight;
  },
  offerTests: m => {
    const decide = approved => () => vscode.postMessage({ type: 'decide', id: m.id, approved });
    const card = add(make('div', 'approval',
      make('div', 'approval-title', icon('run'), make('span', '', 'Run the tests with ', make('strong', '', m.command), '?')),
      ...(m.scripts ? [make('pre', 'check', m.scripts)] : []),
      make('p', '', 'This runs your project\'s own code in your real project folder, and it can do anything that you can.'),
      make('div', 'buttons', button('primary', 'check', 'Run tests', decide(true)), button('secondary', 'cross', 'Not now', decide(false)))));
    card.dataset.id = m.id;
    card.dataset.path = m.command;
    card.dataset.tests = 'yes';
    log.scrollTop = log.scrollHeight;
  },
  plan: m => update(() => {
    endReply();
    plan ??= log.appendChild(make('section', 'plan'));
    const done = m.steps.filter(s => s.state === 'done' || s.state === 'skipped').length;
    const steps = m.steps.map(s => {
      const item = make('li', s.state, icon({ done: 'check', skipped: 'cross', doing: 'chevron', todo: 'dot' }[s.state]), make('div', '', make('span', 'detail', s.file), make('p', '', s.change)));
      item.setAttribute('aria-label', `${s.file}: ${{ done: 'done', skipped: 'not changed', doing: 'in progress', todo: 'to do' }[s.state]}`);
      return item;
    });
    plan.replaceChildren(make('div', 'plan-title', icon('list'), make('span', '', 'Plan'), make('span', 'count', `${done} of ${m.steps.length}`)), make('ol', '', ...steps));
  }),
  decided: m => {
    const card = [...log.querySelectorAll('.approval')].find(c => c.dataset.id === m.id);
    if (!card) return;
    card.className = `decided ${m.approved ? 'approved' : 'rejected'}`;
    const [yes, no] = card.dataset.tests ? ['You agreed to run ', 'Not running '] : card.dataset.check ? ['You let the check run on ', 'Not running '] : ['You approved the change to ', 'Rejected the change to '];
    card.replaceChildren(icon(m.approved ? 'hat' : 'cross'), make('span', '', m.approved ? yes : no, make('span', 'detail', card.dataset.path)));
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
input.addEventListener('input', () => { if (input.value) vscode.postMessage({ type: 'typing' }); });
input.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); }
});
$('usage').addEventListener('click', () => { if (!busy) vscode.postMessage({ type: 'compact' }); });
$('map').addEventListener('click', () => { if (!busy) vscode.postMessage({ type: 'map' }); });
$('stop').addEventListener('click', () => vscode.postMessage({ type: 'stop' }));

$('think').addEventListener('click', () => vscode.postMessage({ type: 'think', on: $('think').getAttribute('aria-pressed') !== 'true' }));
$('model').addEventListener('click', () => vscode.postMessage({ type: 'strength', strong: !$('model').dataset.strong }));
$('mic').addEventListener('click', () => vscode.postMessage({ type: 'voice' }));

$('mic').append(icon('mic'));
$('send').append(icon('send'));
$('stop').append(icon('stop'));
$('logo').append(icon('hat'));
$('status').prepend(icon('hat'));
$('status').firstChild.addEventListener('animationend', e => e.currentTarget.classList.remove('tip'));
for (const [name, text] of [
  ['folder', 'Explain how this project works'],
  ['file', 'Explain the file I have open'],
  ['search', 'Look for bugs in the file I have open'],
]) $('ideas').append(button('idea', name, text, () => { input.value = text; input.focus(); }));
const makeMap = button('idea', 'map', 'Create a project map', () => $('map').click());
makeMap.id = 'make-map';
makeMap.hidden = true;
makeMap.title = 'Writes CONTEXT.md, which helps the model find the right file';
$('ideas').append(makeMap);

vscode.postMessage({ type: 'ready' });
