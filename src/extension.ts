import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Agent, AgentConfig, AgentEvents, mapPrompt, readMap } from './agent';
import { Engine, STRONG_CONTEXT, windows } from './engine';
import { isLocal, MemoryGuard } from './guard';
import { listModels, preload, unload } from './ollama';
import { earlierChats, loadChat, Post, pruneChats, record, saveChat, shelveChat, swapChat } from './saved';
import { failures, runTests, TestCommand, testCommand } from './tests';
import { Host } from './tools';
import { Voice } from './voice';

const DIFF_SCHEME = 'bonaparte-diff';

function settings() {
  const c = vscode.workspace.getConfiguration('bonaparte');
  return {
    model: c.get<string>('model', 'qwen3.5:4b'),
    baseUrl: c.get<string>('baseUrl', 'http://127.0.0.1:11434'),
    contextLength: Math.max(8192, c.get<number>('contextLength', 16384)),
    maxSteps: Math.max(1, c.get<number>('maxSteps', 25)),
    think: c.get<boolean>('think', false),
    plan: c.get<boolean>('plan', false),
    strong: c.get<string>('strength', 'fast') === 'strong',
    strongModel: c.get<string>('strongModel', '').trim(),
  };
}

export class ChatView implements vscode.WebviewViewProvider, vscode.TextDocumentContentProvider, Host {
  private view?: vscode.WebviewView;
  private agent = new Agent(this);
  private running?: { abort: AbortController; done: Promise<void> };
  private readonly approvals = new Map<string, (approved: boolean) => void>();
  private readonly diffs = new Map<string, string>();
  private errorsBefore = new Map<string, string>();
  private errorsAtStart = new Map<string, string>();
  private edited = false; // Whether an edit was saved since the tests were last offered.
  private offer?: (approved: boolean) => void; // An offer to run the tests that has no answer yet.
  private tested = ''; // The last test result, until the model has been told.
  private posts: Post[] = []; // The chat as the panel shows it.
  private reopened = false; // Whether the chat is from an earlier session, until the user has been told.
  private saveFailed = false;
  private warmedAt = 0;
  private thinkingShown = false;
  private nextId = 1;
  private readonly posted = new vscode.EventEmitter<any>();
  readonly onDidPost = this.posted.event;
  readonly voice = new Voice((state, text) => this.post({ type: 'voice', state, text }), text => this.post({ type: 'notice', text }));

  readonly engine: Engine;
  readonly guard = new MemoryGuard(windows, {
    busy: () => !!this.running,
    free: () => { const { baseUrl, model } = settings(); return unload(baseUrl, model); },
    stop: () => this.stop(),
    tell: text => this.post({ type: 'notice', text }),
  });

  /** The chat is kept in `chatFile`. Without one, such as when no folder is open, it ends with VS Code. */
  constructor(private readonly extensionUri: vscode.Uri, storage: vscode.Uri, private readonly chatFile?: string) {
    this.engine = new Engine(path.join(storage.fsPath, 'engine.json'), why => this.post({ type: 'notice', text: why }));
    const saved = chatFile ? loadChat(chatFile) : undefined;
    if (!saved) return;
    try {
      this.agent.restore(saved.agent);
      ({ posts: this.posts, tested: this.tested, nextId: this.nextId } = saved);
      this.reopened = true;
    } catch {
      // It can't be used, so this starts a new chat.
    }
  }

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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource}; font-src ${view.webview.cspSource}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${src('chat.css')}"></head>
<body>
<main id="log" aria-live="polite"></main>
<section id="welcome">
  <div id="logo"></div>
  <h2>Bonaparte</h2>
  <p>What are we conquering today?</p>
  <p class="promise">Runs on your own PC. You approve every change.</p>
  <div id="ideas"></div>
</section>
<div id="status"><span id="status-text" role="status"></span></div>
<form id="form">
  <textarea id="input" rows="2" aria-label="Message" placeholder="Ask about your code, or ask for a change"></textarea>
  <div class="bar"><button id="model" type="button" class="ghost" hidden></button><button id="map" type="button" class="ghost" hidden></button><button id="usage" type="button" class="ghost" hidden></button><button id="think" type="button" class="ghost" aria-pressed="false" hidden></button><button id="mic" type="button" class="round ghost" title="Speak" aria-label="Speak" aria-pressed="false"></button><button id="stop" type="button" class="round secondary" title="Stop" aria-label="Stop" hidden></button><button id="send" type="submit" class="round" title="Send (Enter)" aria-label="Send"></button></div>
</form>
<script nonce="${nonce}" src="${src('markdown.js')}"></script>
<script nonce="${nonce}" src="${src('chat.js')}"></script>
</body></html>`;
  }

  private post(message: Post) {
    // Outside a request, notices are about this moment, such as that Ollama isn't running.
    if (message.type !== 'notice' || this.running) this.posts = record(this.posts, message);
    this.posted.fire(message);
    void this.view?.webview.postMessage(message);
  }

  receive(m: any) {
    if (m.type === 'ready') {
      this.showChat();
      void this.checkOllama();
    }
    else if (m.type === 'ask') void this.ask(String(m.text));
    else if (m.type === 'typing') void this.warmUp();
    else if (m.type === 'think') void this.setThink(m.on === true);
    else if (m.type === 'strength') void this.setStrength(m.strong === true);
    else if (m.type === 'voice') void this.voice.toggle();
    else if (m.type === 'map') void this.makeMap();
    else if (m.type === 'compact') void this.compact();
    else if (m.type === 'stop') this.stop();
    else if (m.type === 'decide') this.approvals.get(m.id)?.(m.approved === true);
  }

  /** Fills a new page with the chat so far: after a restart, or when VS Code loads the panel again. */
  private showChat() {
    if (!this.posts.length) return;
    this.post({ type: 'restore', posts: this.posts, busy: !!this.running });
    if (this.reopened) this.post({ type: 'notice', text: 'This is your last chat. Send a message to go on with it, or click + to start a new one.' });
    this.reopened = false;
  }

  private saveChat() {
    if (!this.chatFile || !this.posts.some(p => p.type === 'user')) return;
    try {
      saveChat(this.chatFile, { version: 1, posts: this.posts, agent: this.agent.save(), tested: this.tested, nextId: this.nextId });
    } catch (e) {
      if (!this.saveFailed) this.post({ type: 'notice', text: `This chat can't be kept for when you reopen VS Code. ${e instanceof Error ? e.message : e}` });
      this.saveFailed = true;
    }
  }

  /** Stops the current request, and waits until the chat has been saved. */
  async close() {
    this.stop();
    await this.running?.done;
  }

  /** Reads the project map and shows under the message box whether there is one. */
  private async loadMap(): Promise<string | undefined> {
    const { model, strong, strongModel } = settings();
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const map = root ? await readMap(root, this) : undefined;
    this.post({ type: 'model', strong, name: strong ? path.basename(strongModel) : model, map: root && (!map ? 'none' : map.cut ? 'cut' : 'full') });
    return map?.text;
  }

  async checkOllama() {
    const { baseUrl, model, think, strong } = settings();
    this.post({ type: 'think', on: think });
    await this.loadMap();
    if (strong) return; // Ollama isn't needed, and the engine checks its own files when it starts.
    try {
      const models = await listModels(baseUrl);
      if (!models.includes(model) && !models.includes(`${model}:latest`)) {
        this.post({ type: 'notice', text: `The model ${model} isn't installed. In a terminal, run: ollama pull ${model}` });
      }
    } catch {
      this.post({ type: 'notice', text: `Can't reach Ollama at ${baseUrl}. Start the Ollama app.` });
    }
  }

  /** Loads the model when the user starts to type, which hides most of the wait before the first reply. */
  private async warmUp() {
    if (this.running || Date.now() - this.warmedAt < 60_000) return;
    this.warmedAt = Date.now();
    const { baseUrl, model, contextLength, strong } = settings();
    try {
      if (strong) return (await this.connect(AbortSignal.timeout(300_000))).release();
      if (isLocal(baseUrl)) this.guard.watch();
      await preload(baseUrl, model, contextLength, AbortSignal.timeout(300_000));
    } catch {
      // The request itself will show what is wrong.
    }
  }

  /** Tells the panel once per reply that the model is loaded and working. */
  private showThinking() {
    if (this.thinkingShown) return;
    this.thinkingShown = true;
    this.post({ type: 'thinking' });
  }

  private async setThink(on: boolean) {
    await vscode.workspace.getConfiguration('bonaparte').update('think', on, vscode.ConfigurationTarget.Global);
    this.post({ type: 'think', on: settings().think });
  }

  /** Starts the strong model if it isn't running. Fast is closed first, because both don't fit in memory. */
  private connect(signal: AbortSignal) {
    const { baseUrl, model, strongModel } = settings();
    this.guard.rest(); // Strong has its own limits.
    return this.engine.use(strongModel, signal, () => unload(baseUrl, model).catch(() => {})); // Without Ollama there is nothing to close.
  }

  /** Switches between the small model in Ollama and the large one. */
  async setStrength(strong: boolean) {
    if (this.running) return;
    const config = vscode.workspace.getConfiguration('bonaparte');
    if (strong && !settings().strongModel) {
      const picked = await vscode.window.showOpenDialog({ title: 'Choose the model file for Strong (the first one, if it has several parts)', openLabel: 'Use this model', filters: { 'GGUF models': ['gguf'] } });
      if (!picked) return;
      await config.update('strongModel', picked[0].fsPath, vscode.ConfigurationTarget.Global);
    }
    await config.update('strength', strong ? 'strong' : 'fast', vscode.ConfigurationTarget.Global);
    if (!strong) this.engine.stop();
    this.warmedAt = 0;
    await this.checkOllama();
  }

  stop() {
    this.running?.abort.abort();
    for (const decide of [...this.approvals.values()]) decide(false);
  }

  async newChat() {
    this.stop();
    await this.running?.done;
    this.agent.reset();
    this.edited = false;
    this.tested = '';
    this.posts = [];
    this.reopened = false;
    this.post({ type: 'clear' });
    if (!this.chatFile) return;
    try {
      shelveChat(this.chatFile);
      pruneChats(this.chatFile);
    } catch (e) {
      void vscode.window.showErrorMessage(`The last chat couldn't be added to your earlier chats. ${e instanceof Error ? e.message : e}`);
    }
  }

  /** Shows the earlier chats of this project, to open or delete one. */
  chooseChat() {
    const { chatFile } = this;
    if (!chatFile) return void vscode.window.showInformationMessage('Bonaparte only keeps chats when a folder is open.');
    const bin = { iconPath: new vscode.ThemeIcon('trash'), tooltip: 'Delete this chat' };
    const list = () => earlierChats(chatFile).map(({ file, title, at }) => ({
      file,
      label: title.replace(/\s+/g, ' ').slice(0, 100).replace(/\$\([\w~-]+\)/g, '\\$&'), // VS Code would show $(name) as an icon.
      description: new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
      buttons: [bin],
    }));
    const failed = (e: unknown) => void vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
    const items = list();
    if (!items.length) return void vscode.window.showInformationMessage('There are no earlier chats in this project yet. A chat goes there when you start a new one.');
    const pick = vscode.window.createQuickPick<typeof items[number]>();
    pick.placeholder = 'Open an earlier chat';
    pick.keepScrollPosition = true;
    pick.items = items;
    pick.onDidTriggerItemButton(({ item }) => {
      try {
        fs.rmSync(item.file, { force: true });
        pick.items = list();
        if (!pick.items.length) pick.hide();
      } catch (e) {
        failed(e);
      }
    });
    pick.onDidAccept(() => {
      const [item] = pick.selectedItems;
      if (!item) return;
      pick.hide();
      this.openChat(item.file).catch(failed);
    });
    pick.onDidHide(() => pick.dispose());
    pick.show();
  }

  /** Goes on with an earlier chat. The current one takes its place in the list. If this throws, the current chat stays open. */
  private async openChat(file: string) {
    this.stop();
    await this.running?.done;
    const saved = loadChat(file);
    if (!saved || !this.chatFile) throw new Error("This chat can't be read.");
    const agent = new Agent(this);
    agent.restore(saved.agent);
    swapChat(this.chatFile, file);
    this.agent = agent;
    this.edited = false;
    ({ posts: this.posts, tested: this.tested } = saved);
    this.nextId = Math.max(this.nextId, saved.nextId);
    this.reopened = false;
    this.post({ type: 'clear' });
    this.showChat();
    await vscode.commands.executeCommand('bonaparte.chat.focus');
  }

  async ask(prompt: string): Promise<void> {
    const command = prompt.trim().toLowerCase();
    if (command === '/new') return this.newChat();
    if (command === '/compact') return this.compact();
    if (!command) return;
    await this.start(signal => this.runAgent(prompt.trim(), signal));
    await this.offerTests();
  }

  /** Asks whether to run the project's tests, once a request that changed files has ended. Any other request counts as a no. */
  private async offerTests() {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const found = this.edited && root ? await testCommand(root) : undefined;
    if (!root || !found || !this.edited || this.running) return;
    this.edited = false;
    const id = String(this.nextId++);
    this.offer = approved => {
      this.offer = undefined;
      this.approvals.delete(id);
      this.post({ type: 'decided', id, approved });
      if (approved) void this.test(found, root);
    };
    this.approvals.set(id, this.offer);
    this.post({ type: 'offerTests', id, ...found });
  }

  private async test({ command }: TestCommand, root: string) {
    await this.start(async signal => {
      this.post({ type: 'tool', name: 'tests', detail: command });
      const { state, output } = await runTests(command, root, signal);
      const shown = output.length > 20_000 ? `[Only the end is shown.]\n${output.slice(-20_000)}` : output || 'No output.';
      this.post({ type: 'toolEnd', ok: state === 'passed', open: state !== 'passed', output: shown });
      signal.throwIfAborted();
      const result = { passed: 'passed', failed: 'failed', late: "didn't finish within 5 minutes", stopped: '' }[state];
      this.post({ type: 'notice', text: state === 'passed' ? 'The tests passed.' : `The tests ${result}. The model sees the output with your next message, so you can just ask it to fix this.` });
      this.tested = `\n\n[After your last change the user ran "${command}". The tests ${result}.${state === 'passed' ? '' : ` Output:\n${failures(output)}`}]`;
    });
  }

  /** Has the model write the project map, or bring it up to date. */
  async makeMap(): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!root) return;
    await this.start(async signal => {
      const exists = !!(await readMap(root, this));
      this.post({ type: 'user', text: exists ? 'Update the project map' : 'Create a project map' });
      const { config, events, release } = await this.prepare(signal);
      try {
        this.errorsAtStart = this.errors();
        await this.agent.run(mapPrompt(exists), { ...config, plan: false }, events, signal);
      } finally {
        release();
        await this.loadMap();
      }
    });
  }

  /** Shortens the chat so far to notes, which frees space and makes the next replies start sooner. */
  async compact(): Promise<void> {
    await this.start(async signal => {
      const { config, events, release } = await this.prepare(signal);
      try {
        if (!(await this.agent.compact(config, events, signal))) this.post({ type: 'notice', text: 'There is nothing to compact yet.' });
      } finally {
        release();
      }
    });
  }

  /** Runs one job at a time, and shows its errors in the chat. */
  private async start(job: (signal: AbortSignal) => Promise<void>) {
    if (this.running) return;
    this.offer?.(false);
    const abort = new AbortController();
    const done = (async () => {
      this.post({ type: 'busy', busy: true });
      try {
        await job(abort.signal);
      } catch (e) {
        this.post({ type: 'notice', text: abort.signal.aborted ? 'Stopped.' : e instanceof Error ? e.message : String(e) });
      } finally {
        this.saveChat();
        this.running = undefined;
        this.post({ type: 'busy', busy: false });
      }
    })();
    this.running = { abort, done };
    await done;
  }

  private async prepare(signal: AbortSignal): Promise<{ config: AgentConfig; events: AgentEvents; release(): void }> {
    const { strong, strongModel, ...config } = settings();
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    const map = await this.loadMap();
    if (strong && !this.engine.running) this.post({ type: 'starting' });
    const engine = strong ? await this.connect(signal) : undefined;
    if (!strong && isLocal(config.baseUrl)) this.guard.watch();
    return {
      config: { ...config, ...(engine && { baseUrl: engine.baseUrl, apiKey: engine.apiKey, model: 'bonaparte', contextLength: STRONG_CONTEXT }), root, map, runtime: process.execPath },
      release: () => engine?.release(),
      events: {
        onWaiting: () => { this.thinkingShown = false; this.post({ type: 'waiting' }); },
        onThinking: () => this.showThinking(),
        onText: text => this.post({ type: 'text', text }),
        onToolStart: (name, args) => this.post({ type: 'tool', name, detail: String(args.path ?? args.text ?? args.folder ?? '') }),
        onToolEnd: (ok, output) => this.post({ type: 'toolEnd', ok, output: output.slice(0, 2000) }),
        onNotice: text => this.post({ type: 'notice', text }),
        onUsage: (used, limit) => this.post({ type: 'usage', used, limit }),
        onCompact: state => this.post({ type: 'compact', state }),
        onPlan: steps => this.post({ type: 'plan', steps }),
      },
    };
  }

  private async runAgent(prompt: string, signal: AbortSignal) {
    const active = vscode.window.activeTextEditor?.document.uri;
    const inWorkspace = active?.scheme === 'file' && vscode.workspace.getWorkspaceFolder(active)?.index === 0;
    const context = inWorkspace ? `\n\n[File open in the editor: ${vscode.workspace.asRelativePath(active, false)}]` : '';

    this.edited = false;
    this.post({ type: 'user', text: prompt });
    const { config, events, release } = await this.prepare(signal);
    try {
      this.errorsAtStart = this.errors();
      const { tested } = this;
      this.tested = '';
      await this.agent.run(prompt + context + tested, config, events, signal);
    } finally {
      if (signal.aborted) this.edited = false; // The work may be half done.
      release();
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
    // VS Code only checks files that are open in a tab. Opening it now also shows which errors were there before the edit.
    const uri = vscode.Uri.file(file);
    const wasOpen = this.fileTabs(uri).length > 0;
    let saved = false;
    try {
      if (before !== undefined && !wasOpen) await vscode.window.showTextDocument(uri, { preview: false, preserveFocus: true });
      const decision = new Promise<boolean>(resolve => this.approvals.set(id, resolve));
      await vscode.commands.executeCommand('vscode.diff', side('before'), side('after'), `${relative} (proposed ${before === undefined ? 'new file' : 'edit'})`, { preview: true, preserveFocus: true });
      if (this.running?.abort.signal.aborted) return false;
      this.post({ type: 'approval', id, path: relative, isNew: before === undefined });
      const approved = await decision;
      this.post({ type: 'decided', id, approved });
      if (approved) {
        this.errorsBefore = this.errors();
        await this.save(file, before, after);
        saved = this.edited = true;
      }
      return approved;
    } finally {
      this.approvals.delete(id);
      await this.closeDiff(id);
      if (saved) await vscode.window.showTextDocument(uri, { preview: false, preserveFocus: true });
      else if (before !== undefined && !wasOpen) await vscode.window.tabGroups.close(this.fileTabs(uri).filter(t => !t.isDirty), true);
      this.diffs.delete(`${id}-before`);
      this.diffs.delete(`${id}-after`);
    }
  }

  /** Fixes are tested by running the project's own code, which needs the user's agreement each time. */
  async approveCheck(check: string, file: string): Promise<boolean> {
    if (this.running?.abort.signal.aborted) return false;
    const id = String(this.nextId++);
    try {
      const decision = new Promise<boolean>(resolve => this.approvals.set(id, resolve));
      this.post({ type: 'approveCheck', id, check, path: file });
      const approved = await decision;
      this.post({ type: 'decided', id, approved });
      return approved;
    } finally {
      this.approvals.delete(id);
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

  // ---- Errors after an edit ----

  /** Errors in the workspace, by a key that stays the same when lines move. */
  private errors(): Map<string, string> {
    const found = new Map<string, string>();
    for (const [uri, list] of vscode.languages.getDiagnostics()) {
      if (uri.scheme !== 'file' || vscode.workspace.getWorkspaceFolder(uri)?.index !== 0) continue;
      const name = vscode.workspace.asRelativePath(uri, false);
      for (const d of list) {
        if (d.severity === vscode.DiagnosticSeverity.Error) found.set(`${name}: ${d.message}`, `${name} line ${d.range.start.line + 1}: ${d.message}`);
      }
    }
    return found;
  }

  async newErrors(wholeRequest = false): Promise<string[]> {
    // The editor checks the code in the background and doesn't say when it has finished.
    // So this waits for its results to settle, or gives up if none come.
    const signal = this.running?.abort.signal;
    await new Promise<void>(resolve => {
      let timer = setTimeout(finish, 2000);
      const last = setTimeout(finish, 4000);
      const changes = vscode.languages.onDidChangeDiagnostics(() => { clearTimeout(timer); timer = setTimeout(finish, 500); });
      signal?.addEventListener('abort', finish);
      function finish() {
        clearTimeout(timer);
        clearTimeout(last);
        changes.dispose();
        signal?.removeEventListener('abort', finish);
        resolve();
      }
    });
    return [...this.errors()].filter(([key]) => !(wholeRequest ? this.errorsAtStart : this.errorsBefore).has(key)).map(([, text]) => text);
  }

  private fileTabs(uri: vscode.Uri): vscode.Tab[] {
    return vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t => t.input instanceof vscode.TabInputText && t.input.uri.toString() === uri.toString());
  }

  private async closeDiff(id: string) {
    const tabs = vscode.window.tabGroups.all.flatMap(g => g.tabs).filter(t =>
      t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === DIFF_SCHEME && t.input.modified.query === `${id}-after`);
    if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
  }
}

let active: ChatView | undefined;

export function activate(context: vscode.ExtensionContext) {
  // VS Code keeps a storage folder for each project, outside the project itself.
  const chat = active = new ChatView(context.extensionUri, context.globalStorageUri, context.storageUri && path.join(context.storageUri.fsPath, 'chat.json'));
  void chat.engine.cleanUp();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('bonaparte.chat', chat, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.workspace.registerTextDocumentContentProvider(DIFF_SCHEME, chat),
    vscode.commands.registerCommand('bonaparte.newChat', () => chat.newChat()),
    vscode.commands.registerCommand('bonaparte.chats', () => chat.chooseChat()),
    vscode.commands.registerCommand('bonaparte.open', () => vscode.commands.executeCommand('bonaparte.chat.focus')),
    { dispose: () => { chat.stop(); chat.engine.stop(); chat.guard.rest(); } },
  );
  return { chat };
}

/** VS Code waits a few seconds for this when it closes. */
export const deactivate = () => active?.close();
