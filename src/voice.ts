import * as vscode from 'vscode';

const START = 'workbench.action.editorDictation.start';
const STOP = 'workbench.action.editorDictation.stop';
const LOCAL_MODEL = 'nemotron-3.5-asr-streaming-0.6b';

/**
 * Voice input through VS Code's own dictation. VS Code doesn't let a panel like ours use the microphone, but it can
 * dictate into an editor. So this opens an empty editor, dictates there, and hands the text to the message box.
 */
export class Voice {
  /** Replaced in tests, which have no microphone. */
  commands = {
    available: async () => (await vscode.commands.getCommands(true)).includes(START),
    start: () => vscode.commands.executeCommand(START),
    stop: () => vscode.commands.executeCommand(STOP),
  };
  private session?: { doc: vscode.TextDocument; closed: vscode.Disposable };

  constructor(private readonly report: (state: 'on' | 'off', text?: string) => void, private readonly notice: (text: string) => void) {}

  async toggle() {
    if (this.session) await this.finish();
    else await this.begin();
  }

  private async begin() {
    if (!(await this.commands.available())) return this.notice("This version of VS Code doesn't have dictation. Update VS Code to use voice input.");
    if (!(await this.keepLocal())) return;
    const doc = await vscode.workspace.openTextDocument({ language: 'plaintext', content: '' });
    await vscode.window.showTextDocument(doc, { preview: true });
    this.session = { doc, closed: vscode.workspace.onDidCloseTextDocument(d => { if (d === doc) this.end(); }) };
    this.report('on');
    try {
      await this.commands.start();
    } catch (e) {
      this.notice(`Dictation didn't start: ${e instanceof Error ? e.message : String(e)}`);
      await this.finish();
    }
  }

  /** VS Code can send dictated text or audio to an online service. Bonaparte only dictates once that is off. */
  private async keepLocal(): Promise<boolean> {
    const settings = vscode.workspace.getConfiguration('dictation');
    const local = () => settings.get('model') === LOCAL_MODEL && settings.get('experimental.llmCleanup') === false && settings.get('enabled') === true;
    if (local()) return true;
    const change = 'Keep it on this PC';
    const answer = await vscode.window.showInformationMessage('Set up voice input?', {
      modal: true,
      detail: "Bonaparte uses VS Code's dictation. By default, VS Code can send what you say to an online service, for example to tidy up the text. "
        + 'This changes your VS Code dictation settings so that speech is only processed on this PC. It affects dictation everywhere in VS Code. '
        + 'The first time, VS Code also downloads its speech model.',
    }, change);
    if (answer !== change) return false;
    await settings.update('enabled', true, vscode.ConfigurationTarget.Global);
    await settings.update('model', LOCAL_MODEL, vscode.ConfigurationTarget.Global);
    await settings.update('experimental.llmCleanup', false, vscode.ConfigurationTarget.Global);
    const now = vscode.workspace.getConfiguration('dictation');
    const done = now.get('model') === LOCAL_MODEL && now.get('experimental.llmCleanup') === false;
    if (!done) this.notice("VS Code's dictation settings couldn't be changed, so voice input stays off.");
    return done;
  }

  private async finish() {
    const doc = this.session?.doc;
    if (!doc) return;
    // The last words can arrive a moment after dictation stops.
    const settled = new Promise<void>(resolve => {
      let timer = setTimeout(done, 2500);
      const changes = vscode.workspace.onDidChangeTextDocument(e => { if (e.document === doc) { clearTimeout(timer); timer = setTimeout(done, 600); } });
      function done() { changes.dispose(); resolve(); }
    });
    try {
      await this.commands.stop();
    } catch {
      // Dictation had already ended.
    }
    await settled;
    const text = doc.getText().trim();
    this.end(text);
    if (doc.isClosed) return;
    await vscode.window.showTextDocument(doc, { preview: true });
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    await vscode.commands.executeCommand('bonaparte.chat.focus');
  }

  private end(text?: string) {
    this.session?.closed.dispose();
    this.session = undefined;
    this.report('off', text);
  }
}
