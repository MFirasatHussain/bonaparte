# Developing Bonaparte

## Build and install

You need [Node.js](https://nodejs.org) 22 or later, Git, and VS Code's `code` command.

```sh
git clone https://github.com/MFirasatHussain/bonaparte.git
cd bonaparte
npm install
npm run release
```

`npm run release` runs the tests, raises the version, builds `dist/bonaparte-<version>.vsix` and installs it. If a step fails, the version number is put back.

In each open VS Code window, press `Ctrl+Shift+P` and run **Developer: Reload Window**.

To go back to an older version, run `code --install-extension dist/bonaparte-<version>.vsix --force`. To remove Bonaparte, use the Extensions panel.

## Change it

1. Edit the code.
2. Press F5. A second window runs the new code on the `sample` project. Press `Ctrl+R` there after more edits.
3. Run `npm run release` to install it.

## Code

- `src/ollama.ts`: streams replies from Ollama
- `src/engine.ts`: starts, watches and closes the strong model
- `src/guard.ts`: unloads the Fast model when memory or disk space runs low
- `src/llama.ts`: streams replies from the strong model
- `src/agent.ts`: the agent loop, system prompt, project map and compacting
- `src/harness.ts`: sorting requests, checklists, and the prompts for each step
- `src/check.ts`: the copy of the project, and the locked-down process that runs checks in it
- `src/saved.ts`: keeps the chat for the next time VS Code opens, and the earlier chats
- `src/tests.ts`: finds the project's test command, and runs it after the user agrees
- `src/context.ts`: what the model sees of the chat, and how space is freed
- `src/tools.ts`: what the model can do, and the workspace boundary
- `src/extension.ts`: chat panel, diffs, saving, and errors after an edit
- `src/voice.ts`: voice input
- `benchmarks/quick/`: the model bench
- `media/`: the chat page. `markdown.js` reads the model's formatting, `chat.js` shows it

## Tests

`npm test` needs neither VS Code nor Ollama. `test/vscode.test.js` runs in VS Code through `--extensionTestsPath`, with `sample` as the workspace. It fixes the bug in `sample/src/math.ts`, so put `a - b` back afterwards. Set `LCA_LOG` to a file to see its progress. Set `LCA_STRONG` to a model file to test Strong instead, and `LCA_PLAN=1` to test planning. When running it through F5, set `LCA_NO_CHECKER=1`, because VS Code's TypeScript checker reported nothing there.

## Compare models

`npm run bench -- --model qwen3.5:4b` gives an Ollama model 10 small tasks: explain, find, fix, edit, change several files, and one request where no file may change. It needs only Ollama and Node.js, not VS Code. Get the model first with `ollama pull`.

The model works through the same agent as in the chat, with the default settings, on temporary copies of a tiny project. Every edit is approved automatically there. The code it writes is then tested in the same locked-down process that [planning](#planning-experimental) uses.

- Each task gets 3 tries, because results vary. Change that with `--tries 5`. Three tries are still a small test, so a difference of a few tasks means little.
- A task counts as solved only if the result is right and no other file was changed. For questions, the bench only looks for the facts that a right answer must mention.
- **Failed calls** are tool calls that gave the model an error, such as a wrong path. **Steps** are the model's replies.
- A try ends after 5 minutes, and counts as not solved.
- It stops without a result if Ollama keeps failing, or if memory or disk space runs out. Unlike in VS Code, the model doesn't see new errors after an edit.

The last line fits the table in `ROADMAP.md`. The tasks are in `benchmarks/quick/tasks.mjs`.

## How it works

### After an edit

When you approve an edit, the file opens in a tab, because VS Code only checks open files for errors. If the edit causes new errors, the model sees them and can fix them. You approve that fix too.

### Running the tests

When a request has ended and at least one edit was saved, Bonaparte offers to run the project's tests. It asks once per request rather than after each edit, because tests often fail halfway through a change. Sending another message counts as a no.

- The command comes from the top folder of the project: the `test` script in `package.json` (with npm, pnpm, Yarn or Bun, depending on the lock file), `cargo test` for `Cargo.toml`, or `go test ./...` for `go.mod`. If there is none, nothing is offered. The model can't choose or change the command.
- The tests run in the real project with the user's own rights, unlike the checks in [planning](#planning-experimental). The card shows the scripts behind the command.
- They stop after 5 minutes, or when you click Stop, together with everything they started. `CI` is set, so that test runners don't wait for file changes.
- The model gets the result with the user's next message. From a long output it gets only the lines about failures and the end.

### Long chats

The model can only see a limited amount of text at once (16,384 tokens by default). The percentage under the message box shows how full that space is.

- When it's full, Bonaparte first removes old tool output, such as files it read earlier. The model can read them again.
- If that isn't enough, it compacts the chat: the model writes short notes, and those replace the older messages. Your own messages and the list of changed files are kept by the code, not the model, so a poor summary can't lose them. Long messages are shortened.
- To compact at any time, click the percentage or send `/compact`. To start over, send `/new`.

You can still read the whole chat after a compact. Only what the model sees changes.

### Keeping chats

The current chat is saved as `chat.json` in the folder that VS Code keeps for each project (`workspaceStorage`), whenever a request ends. It holds two things: what the panel showed, so that a new page can show it again, and what the model knows.

- When VS Code closes during a request, the request is stopped and the chat saved up to there. After a crash, the request that was running is missing from the chat, but edits you approved are in your files.
- The model's copy leaves out long tool output, such as files it read, because they may have changed since. It can read them again.
- A new chat moves the file to the `chats` folder next to it. Opening an earlier chat swaps the two, so a chat is always in one place. The date in the list is that of the last request.
- The 50 newest earlier chats are kept. Older ones are deleted when you start a new chat.
- The panel shows at most about 1,000 messages and steps again. In a longer chat the oldest requests are left out.

### Project map

The agent gets `CONTEXT.md` with every request. Only its first 4,000 characters are used.

### Strong

Strong runs the engine that comes with Ollama directly, because Ollama has no settings for keeping part of a model in ordinary memory. Only Bonaparte can talk to it.

### Memory guard

`src/guard.ts` watches free memory and disk space while Fast runs, and unloads the model when they run low. It looks at what is left rather than what was used, because loading the model alone can make the Windows page file grow by several GB. "Free memory" includes the page file. It doesn't run when Ollama is on another PC. Strong has its own limits in `src/engine.ts`.

### Look

Matte black in dark VS Code themes and matte white in light ones; the colors are at the top of `media/chat.css`. Only errors have a color. The hat is Napoleon's bicorne: it tips when you send a message, marches while the model works, and stamps what you approve. Animations are off if your system asks for less motion.

## Planning (experimental)

This is off, because tests haven't shown that it helps. To try it, turn on the `bonaparte.plan` setting. Bonaparte then sorts each request before it starts, which takes about a second. Small changes and questions go straight to the model. Two kinds get more help:

- **Changes in several files**, such as adding a setting or renaming something. Bonaparte searches for every place that matters and shows a checklist. Then it does one file at a time, and the model sees only what that file needs. At the end it looks back for places it missed. If you reject a change, it stops.
- **Wrong results**, such as "add(2, 2) returns 5". The model first writes a small check that shows the problem. Its fixes are tried on a temporary copy of the project, and you only see a fix that passes. If none passes, it says so and your files stay as they were.

When you ask a question or say to wait, Bonaparte blocks file changes for that request, whatever the model tries.

Checks run your project's code, so Bonaparte asks first. The code runs in a separate process that can read only the copy and your `node_modules`. It can't write files, start programs or use the network. This protects against accidents, not against code written to do harm. Files such as `.env` are left out of the copy. Checks work for JavaScript and TypeScript functions that a file exports, and not for code that needs a browser or VS Code itself.
