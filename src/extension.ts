import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { Agent, readMap } from './agent';
import { listModels } from './ollama';
import { Host } from './tools';

const DIFF_SCHEME = 'local-agent-diff';

function settings() {
  const c = vscode.workspace.getConfiguration('localAgent');
  return {
    model: c.get<string>('model', 'qwen3.5:4b'),
    baseUrl: c.get<string>('baseUrl', 'http://127.0.0.1:11434'),
    contextLength: Math.max(8192, c.get<number>('contextLength', 16384)),
    maxSteps: Math.max(1, c.get<number>('maxSteps', 15)),
  };
}

export class ChatView implements vscode.WebviewViewProvider, vscode.TextDocumentContentProvider, Host {
  private view?: vscode.WebviewView;
  private readonly agent = new Agent(this);
  private running?: { abort: AbortController; done: Promise<void> };
  private readonly approvals = new Map<string, (approved: boolean) => void>();
  private readonly diffs = new Map<string, string>();
  private nextId = 1;
  private readonly posted = new vscode.EventEmitter<any>();
  readonly onDidPost = this.posted.event;

  constructor(private readonly extensionUri: vscode.Uri) {}

  // ---- Chat panel ----

  resolveWebviewView(view: vscode.WebviewView) {
    this.view = view;
    const media = vscode.Uri.joinPath(this.extensionUri, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [media] };
    view.webview.onDidReceiveMessage(m => this.receive(m));
    const nonce = randomBytes(16).toString('hex');
    const src = (file: string) => view.webview.asWebviewUri(vscode.Uri.joinPath(media, file));
    view.webview.html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${src('chat.css')}"></head>
<body>
<main id="log" aria-live="polite"></main>
<section id="welcome">
  <div id="logo"></div>
  <h2>What are we working on?</h2>
  <p>The model runs on your own PC, and you approve every file change before it's saved.</p>
  <div id="ideas"></div>
</section>
<div id="status" role="status" hidden></div>
<form id="form">
  <textarea id="input" rows="2" aria-label="Message" placeholder="Ask about your code, or ask for a change"></textarea>
  <div class="bar"><span id="model" class="chip"></span><span id="map" class="chip" hidden></span><button id="stop" type="button" class="round secondary" title="Stop" aria-label="Stop" hidden></button><button id="send" type="submit" class="round" title="Send (Enter)" aria-label="Send"></button></div>
</form>
<script nonce="${nonce}" src="${src('markdown.js')}"></script>
<script nonce="${nonce}" src="${src('chat.js')}"></script>
</body></html>`;
  }

  private post(message: unknown) {
    this.posted.fire(message);
    void this.view?.webview.postMessage(message);
  }

  receive(m: any) {
    if (m.type === 'ready') void this.checkOllama();
    else if (m.type === 'ask') void this.ask(String(m.text));
    else if (m.type === 'stop') this.stop();
    else if (m.type === 'decide') this.approvals.get(m.id)?.(m.approved === true);
  }

  /** Reads the project map and shows under the message box whether one is in use. */
  private async loadMap(model: string): Promise<string | undefined> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const map = root ? await readMap(root, this) : undefined;
    this.post({ type: 'model', name: model, map: map && (map.cut ? 'cut' : 'full') });
    return map?.text;
  }

  async checkOllama() {
    const { baseUrl, model } = settings();
    await this.loadMap(model);
    try {
      const models = await listModels(baseUrl);
      if (!models.includes(model) && !models.includes(`${model}:latest`)) {
        this.post({ type: 'notice', text: `The model ${model} isn't installed. In a terminal, run: ollama pull ${model}` });
      }
    } catch {
      this.post({ type: 'notice', text: `Can't reach Ollama at ${baseUrl}. Start the Ollama app.` });
    }
  }

  stop() {
    this.running?.abort.abort();
    for (const decide of [...this.approvals.values()]) decide(false);
  }

  async newChat() {
    this.stop();
    await this.running?.done;
    this.agent.reset();
    this.post({ type: 'clear' });
  }

  async ask(prompt: string): Promise<void> {
    if (this.running || !prompt.trim()) return;
    const abort = new AbortController();
    const done = this.runAgent(prompt.trim(), abort);
    this.running = { abort, done };
    await done;
  }

  private async runAgent(prompt: string, abort: AbortController) {
    const config = settings();
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const active = vscode.window.activeTextEditor?.document.uri;
    const inWorkspace = active?.scheme === 'file' && vscode.workspace.getWorkspaceFolder(active)?.index === 0;
    const context = inWorkspace ? `\n\n[File open in the editor: ${vscode.workspace.asRelativePath(active, false)}]` : '';

    this.post({ type: 'user', text: prompt });
    this.post({ type: 'busy', busy: true });
    try {
      const map = await this.loadMap(config.model);
      await this.agent.run(prompt + context, { ...config, root, map }, {
        onWaiting: () => this.post({ type: 'waiting' }),
        onText: text => this.post({ type: 'text', text }),
        onToolStart: (name, args) => this.post({ type: 'tool', name, detail: String(args.path ?? args.text ?? args.folder ?? '') }),
        onToolEnd: (ok, output) => this.post({ type: 'toolEnd', ok, output: output.slice(0, 2000) }),
        onNotice: text => this.post({ type: 'notice', text }),
      }, abort.signal);
    } catch (e) {
      this.post({ type: 'notice', text: abort.signal.aborted ? 'Stopped.' : e instanceof Error ? e.message : String(e) });
    } finally {
      this.running = undefined;
      this.post({ type: 'busy', busy: false });
    }
  }

  // ---- File access and approvals ----

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.diffs.get(uri.query) ?? '';
  }

  async read(file: string): Promise<string> {
    return (await vscode.workspace.openTextDocument(vscode.Uri.file(file))).getText();
  }

  async propose({ file, relative, before, after }: Parameters<Host['propose']>[0]): Promise<boolean> {
    const id = String(this.nextId++);
    const side = (name: string) => vscode.Uri.from({ scheme: DIFF_SCHEME, path: `/${relative}`, query: `${id}-${name}` });
    this.diffs.set(`${id}-before`, before ?? '');
    this.diffs.set(`${id}-after`, after);
    try {
      const decision = new Promise<boolean>(resolve => this.approvals.set(id, resolve));
      await vscode.commands.executeCommand('vscode.diff', side('before'), side('after'), `${relative} (proposed ${before === undefined ? 'new file' : 'edit'})`, { preview: true, preserveFocus: true });
      if (this.running?.abort.signal.aborted) return false;
      this.post({ type: 'approval', id, path: relative, isNew: before === undefined });
      const approved = await decision;
      this.post({ type: 'decided', id, approved });
      if (approved) await this.save(file, before, after);
      return approved;
    } finally {
      this.approvals.delete(id);
      await this.closeDiff(id);
      this.diffs.delete(`${id}-before`);
      this.diffs.delete(`${id}-after`);
    }
  }

  private async save(file: string, before: string | undefined, after: string) {
    const uri = vscode.Uri.file(file);
    const edit = new vscode.WorkspaceEdit();
    if (before === undefined) {
      edit.createFile(uri, { overwrite: false, contents: Buffer.from(after, 'utf8') });
      if (!(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code could not create the file.');
      return;
    }
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.getText() !== before) throw new Error('The file changed while the edit was waiting for approval. Read it again.');
    edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(before.length)), after);
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code could not apply the edit.');
    if (!(await doc.save())) throw new Error('The edit is in the editor, but the file could not be saved.');
  }

  private async closeDiff(id: string) {
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t =>
      t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === DIFF_SCHEME && t.input.modified.query === `${id}-after`);
    if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
  }
}

export function activate(context: vscode.ExtensionContext) {
  const chat = new ChatView(context.extensionUri);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('localAgent.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, chat),
    vscode.commands.registerCommand('localAgent.newChat', () => chat.newChat()),
    vscode.commands.registerCommand('localAgent.open', () => vscode.commands.executeCommand('localAgent.chat.focus')),
    { dispose: () => chat.stop() },
  );
  return { chat };
}
