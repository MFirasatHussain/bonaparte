// Runs inside VS Code against the real model: Fast, or Strong if LCA_STRONG is its model file. See docs/DEVELOPMENT.md.
const vscode = require('vscode');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

exports.run = async () => {
  const log = [];
  // Written as it goes, so that a hang shows where it stopped.
  log.push = line => { if (process.env.LCA_LOG) fs.appendFileSync(process.env.LCA_LOG, line + '\n'); return Array.prototype.push.call(log, line); };
  try {
    const { chat } = await vscode.extensions.getExtension('MFirasatHussain.bonaparte').activate();
    const config = vscode.workspace.getConfiguration('bonaparte');
    const strong = process.env.LCA_STRONG;
    await config.update('strength', strong ? 'strong' : 'fast', true);
    await config.update('strongModel', strong ?? '', true);
    await config.update('plan', !!process.env.LCA_PLAN, true);
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file = path.join(root, 'src', 'math.ts');
    const original = fs.readFileSync(file, 'utf8');
    let expected = original;
    let approve = false;
    let approvals = 0;
    let diffShown = false;
    chat.onDidPost(m => {
      if (m.type !== 'text') log.push(JSON.stringify(m).slice(0, 400));
      if (m.type === 'approveCheck') setTimeout(() => chat.receive({ type: 'decide', id: m.id, approved: true }), 100);
      if (m.type !== 'approval') return;
      approvals++;
      diffShown = vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputTextDiff);
      assert.equal(fs.readFileSync(file, 'utf8'), expected, 'nothing is saved before approval');
      setTimeout(() => { if (approve) chat.receive({ type: 'decide', id: m.id, approved: true }); else chat.stop(); }, 300);
    });

    const ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the chat panel never loaded')), 15000);
      chat.onDidPost(m => { if (m.type === 'model') { clearTimeout(timer); resolve(); } });
    });
    await vscode.commands.executeCommand('bonaparte.open');
    await ready;
    await chat.newChat(); // VS Code may have reopened the chat of an earlier run.

    const prompt = 'The add function returns the wrong result. Find it and fix it.';
    await chat.ask(prompt);
    assert.ok(approvals > 0, 'the model proposed an edit');
    assert.equal(fs.readFileSync(file, 'utf8'), original, 'stopping saves nothing');

    const tabs = () => vscode.window.tabGroups.all.flatMap(g => g.tabs).map(t => t.label);
    assert.ok(!tabs().includes('math.ts'), 'a rejected edit leaves no tab behind');

    await chat.newChat();
    approve = true;
    await chat.ask(prompt);
    assert.ok(diffShown, 'a diff was shown');
    assert.ok(log.some(l => l.includes('"map":"full"')), 'the project map is used');
    assert.equal(fs.readFileSync(file, 'utf8'), original.replace('a - b', 'a + b'));
    assert.ok(!vscode.window.tabGroups.all.flatMap(g => g.tabs).some(t => t.input instanceof vscode.TabInputTextDiff), 'the diff is closed');

    if (process.env.LCA_PLAN) assert.ok(log.some(l => l.includes('"toolEnd","ok":true') && l.includes('which is right')), 'the fix was tested before it was shown');
    assert.equal(chat.engine.running, !!strong, 'only Strong runs its own engine');

    // Compact: the model writes notes, and the next request still knows what was said.
    await chat.ask('For later: my favourite number is 7261. Just say ok.');
    await chat.compact();
    assert.ok(log.some(l => l.includes('"compact","state":"done"')), 'the chat was compacted');
    let answer = '';
    const listen = chat.onDidPost(m => { if (m.type === 'text') answer += m.text; });
    await chat.ask('What is my favourite number? Answer with the number only.');
    listen.dispose();
    assert.match(answer, /7261/, 'a compact keeps what the user said');
    assert.ok(log.some(l => l.includes('"type":"usage"')), 'the space in use is shown');

    // The map button: the model writes the map, and it is in use as soon as it is approved.
    const map = path.join(root, 'CONTEXT.md');
    fs.rmSync(map);
    expected = fs.readFileSync(file, 'utf8');
    await chat.newChat();
    await chat.makeMap();
    assert.ok(log.some(l => l.includes('"map":"none"')), 'the button offers to add a map');
    assert.match(fs.readFileSync(map, 'utf8'), /math\.ts/, 'the model wrote a map');
    assert.match(log.findLast(l => l.includes('"type":"model"')), /"map":"full"/, 'the new map is in use');

    if (strong) {
      await chat.setStrength(false);
      assert.ok(!chat.engine.running, 'switching to Fast closes Strong');
      assert.ok(log.some(l => l.includes('"strong":false')), 'the button shows Fast');
    }

    // An edit that breaks the code is reported back, but errors from before it are not.
    const fixed = fs.readFileSync(file, 'utf8');
    expected = fixed;
    const started = Date.now();
    const breaking = chat.propose({ file, relative: 'src/math.ts', before: fixed, after: fixed + '\nconst wrong: number = "text";\n' });
    const waiting = new Promise(resolve => { const l = chat.onDidPost(m => { if (m.type === 'decided') { l.dispose(); resolve(); } }); });
    await waiting;
    assert.equal(await breaking, true);
    const errors = await chat.newErrors();
    assert.ok(tabs().includes('math.ts'), 'the edited file is open');
    log.push(`errors after ${Date.now() - started} ms: ${JSON.stringify(errors)}`);
    // Through F5 in a test profile, VS Code's TypeScript checker reports nothing at all, so there is nothing to pass on.
    if (process.env.LCA_NO_CHECKER) log.push('SKIPPED: errors after an edit');
    else assert.ok(errors.some(e => /math\.ts line \d+: .*not assignable/.test(e)), 'the new error is reported');

    // Voice: everything except the microphone. The stand-in types what dictation would have written.
    const settings = vscode.workspace.getConfiguration('dictation');
    await settings.update('enabled', true, true);
    await settings.update('model', 'nemotron-3.5-asr-streaming-0.6b', true);
    await settings.update('experimental.llmCleanup', false, true);
    assert.ok(await chat.voice.commands.available(), 'VS Code has dictation');
    const type = text => vscode.window.activeTextEditor.edit(e => e.insert(new vscode.Position(0, 1e6), text));
    chat.voice.commands = { available: async () => true, start: () => type('hello '), stop: async () => { setTimeout(() => type('there'), 200); } };
    await chat.voice.toggle();
    await chat.voice.toggle();
    assert.ok(log.some(l => l.includes('"state":"off","text":"hello there"')), 'the words reach the message box');
    assert.ok(!vscode.workspace.textDocuments.some(d => d.isUntitled && !d.isClosed && d.getText()), 'the dictation editor is closed');
    log.push('PASS');
  } catch (e) {
    log.push('FAIL ' + (e.stack ?? e));
    throw e;
  }
};
