// Runs inside VS Code against the real Ollama model. See README.md.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

exports.run = async () => {
  const log = [];
  try {
    const { chat } = await vscode.extensions.getExtension('local-dev.local-code-agent').activate();
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file = path.join(root, 'src', 'math.ts');
    const original = fs.readFileSync(file, 'utf8');
    let approve = false;
    let approvals = 0;
    let diffShown = false;
    chat.onDidPost(m => {
      if (m.type !== 'text') log.push(JSON.stringify(m).slice(0, 400));
      if (m.type !== 'approval') return;
      approvals++;
      diffShown = vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputTextDiff);
      assert.equal(fs.readFileSync(file, 'utf8'), original, 'nothing is saved before approval');
      setTimeout(() => { if (approve) chat.receive({ type: 'decide', id: m.id, approved: true }); else chat.stop(); }, 300);
    });

    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the chat panel never loaded')), 15000);
      chat.onDidPost(m => { if (m.type === 'model') { clearTimeout(timer); resolve(); } });
    });
    await vscode.commands.executeCommand('localAgent.open');
    await ready;

    const prompt = 'The add function returns the wrong result. Find it and fix it.';
    await chat.ask(prompt);
    assert.ok(approvals > 0, 'the model proposed an edit');
    assert.equal(fs.readFileSync(file, 'utf8'), original, 'stopping saves nothing');

    await chat.newChat();
    approve = true;
    await chat.ask(prompt);
    assert.ok(diffShown, 'a diff was shown');
    assert.ok(log.some(l => l.includes('using CONTEXT.md')), 'the project map is used');
    assert.equal(fs.readFileSync(file, 'utf8'), original.replace('a - b', 'a + b'));
    assert.ok(!vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputTextDiff), 'the diff is closed');
    log.push('PASS');
  } catch (e) {
    log.push('FAIL ' + (e.stack ?? e));
    throw e;
  } finally {
    if (process.env.LCA_LOG) fs.writeFileSync(process.env.LCA_LOG, log.join('\n'));
  }
};
