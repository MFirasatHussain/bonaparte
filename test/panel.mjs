// Stand-ins for VS Code and Ollama, for tests of the chat panel.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

export function project(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bonaparte-tests-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), typeof content === 'string' ? content : JSON.stringify(content));
  return root;
}
export const until = async (what, ms = 10_000) => { for (const end = Date.now() + ms; !what();) { assert.ok(Date.now() < end, 'took too long'); await new Promise(r => setTimeout(r, 20)); } };

/** Gives the prepared replies one after the other, and keeps the requests. With no reply left, it never answers. */
export async function ollama(t) {
  const requests = [];
  const replies = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET') return void res.end(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }));
    let body = '';
    for await (const c of req) body += c;
    requests.push(JSON.parse(body));
    if (replies.length) res.end(JSON.stringify({ message: replies.shift(), done: true }) + '\n');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests, replies };
}

/** The chat panel's own code, on a stand-in for VS Code that saves files and opens nothing. */
export function chatPanel(t, root, baseUrl, chatFile) {
  const uri = file => ({ scheme: 'file', fsPath: file, toString: () => file });
  const folder = { uri: uri(root), index: 0 };
  const vscode = {
    EventEmitter: class { listeners = []; event = f => { this.listeners.push(f); }; fire(m) { for (const f of this.listeners) f(m); } },
    Uri: { file: uri, from: uri },
    Range: class {},
    WorkspaceEdit: class { replace(u, _, text) { this.apply = () => fs.writeFileSync(u.fsPath, text); } },
    commands: { executeCommand: async () => {} },
    languages: { getDiagnostics: () => [], onDidChangeDiagnostics: () => ({ dispose() {} }) },
    window: { showTextDocument: async () => {}, tabGroups: { all: [], close: async () => {} } },
    workspace: {
      workspaceFolders: [folder],
      getConfiguration: () => ({ get: (key, other) => key === 'baseUrl' ? baseUrl : other }),
      openTextDocument: async u => ({ getText: () => fs.readFileSync(u.fsPath, 'utf8'), positionAt: () => 0, save: async () => true }),
      applyEdit: async e => { e.apply(); return true; },
    },
  };
  const load = Module._load;
  Module._load = (name, ...rest) => name === 'vscode' ? vscode : load(name, ...rest);
  t.after(() => { Module._load = load; });
  delete require.cache[require.resolve('../out/extension.js')]; // So that it gets this stand-in.
  const { ChatView } = require('../out/extension.js');
  const chat = new ChatView(uri(root), uri(root), chatFile);
  chat.guard.watch = () => {}; // The free memory of the PC that runs this must not matter.
  chat.newErrors = async () => []; // The real one waits 2 seconds for the editor.
  const posts = [];
  chat.onDidPost(m => { posts.push(m); if (m.type === 'approval') setImmediate(() => chat.receive({ type: 'decide', id: m.id, approved: chat.approve !== false })); });
  return { chat, posts, last: type => posts.findLast(m => m.type === type), count: type => posts.filter(m => m.type === type).length };
}
