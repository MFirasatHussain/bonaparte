const vscode = acquireVsCodeApi();
const $ = id => document.getElementById(id);
const log = $('log');
const input = $('input');
let busy = false;
let reply; // { element, text } for the reply being streamed
let tool;
let slowTimer;

function add(className, text = '', tag = 'div') {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  log.append(el);
  if (atBottom) log.scrollTop = log.scrollHeight;
  return el;
}

function setStatus(text) {
  clearTimeout(slowTimer);
  $('status').textContent = text;
}

// Model output is only ever inserted as text, never as HTML.
function render({ element, text }) {
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  element.replaceChildren(...text.split('```').map((part, i) => {
    const el = document.createElement(i % 2 ? 'pre' : 'span');
    el.textContent = i % 2 ? part.replace(/^[\w+#.-]*\n/, '').trimEnd() : part;
    return el;
  }));
  if (atBottom) log.scrollTop = log.scrollHeight;
}

const LABELS = { list_files: 'Listed files', search: 'Searched for', read_file: 'Read', edit_file: 'Edit', create_file: 'New file' };

const handlers = {
  model: m => { $('model').textContent = m.name; },
  clear: () => { log.replaceChildren(); reply = tool = undefined; setStatus(''); },
  user: m => { add('user', m.text); log.scrollTop = log.scrollHeight; },
  busy: m => {
    busy = m.busy;
    $('send').disabled = busy;
    $('stop').hidden = !busy;
    if (!busy) { setStatus(''); reply = undefined; }
  },
  waiting: () => {
    reply = undefined;
    setStatus('Thinking…');
    slowTimer = setTimeout(() => setStatus('Loading the model. The first time can take a minute or two; stopping starts it over.'), 8000);
  },
  text: m => {
    setStatus('Writing…');
    reply ??= { element: add('text'), text: '' };
    reply.text += m.text;
    render(reply);
  },
  tool: m => {
    setStatus('Working…');
    tool = add('', '', 'details');
    const summary = document.createElement('summary');
    summary.textContent = `${LABELS[m.name] ?? m.name} ${m.detail}`.trim();
    tool.append(summary);
  },
  toolEnd: m => {
    const out = document.createElement('pre');
    out.textContent = m.output;
    tool.append(out);
    tool.classList.toggle('failed', !m.ok);
  },
  notice: m => add('notice', m.text),
  approval: m => {
    setStatus('Waiting for you');
    const card = add('approval', m.isNew ? `Create ${m.path}? Check the file in the editor.` : `Save this edit to ${m.path}? Check the diff in the editor.`);
    card.dataset.id = m.id;
    const buttons = document.createElement('div');
    buttons.className = 'buttons';
    for (const [label, approved] of [['Approve', true], ['Reject', false]]) {
      const b = document.createElement('button');
      b.textContent = label;
      if (!approved) b.className = 'secondary';
      b.onclick = () => vscode.postMessage({ type: 'decide', id: m.id, approved });
      buttons.append(b);
    }
    card.append(buttons);
    log.scrollTop = log.scrollHeight;
  },
  decided: m => {
    const card = [...log.querySelectorAll('.approval')].find(c => c.dataset.id === m.id);
    if (card) { card.className = 'notice'; card.textContent = m.approved ? 'You approved this change.' : 'Change rejected.'; }
  },
};

window.addEventListener('message', e => handlers[e.data.type]?.(e.data));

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
vscode.postMessage({ type: 'ready' });
