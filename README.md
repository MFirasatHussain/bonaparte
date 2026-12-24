# Bonaparte

A VS Code sidebar agent that runs on a local Ollama model. It can list, search and read files, and propose edits or new files. You approve every change in a diff first.

## Use it

1. Start Ollama, and check that `ollama list` shows `qwen3.5:4b`.
2. Open a project folder in VS Code and trust it.
3. Open any file, then click the `>_` button at the top right of the editor. Or press Ctrl+Shift+P and run "Bonaparte: Open Chat".

## Fast and Strong

The button at the bottom left of the message box switches between two models:

- **Fast** is the Ollama model (`qwen3.5:4b`). Use it for questions and small edits.
- **Strong** is a much larger model, for harder requests such as changes in several files. In tests on one laptop (RTX 4050 with 6 GB, 16 GB of RAM), Qwen4 35B solved 13 of 16 coding tasks and Fast solved 9, with one try each. Results vary between tries. It writes 10 to 25 tokens (short pieces of words) a second, and starting it can take a minute.

Strong needs Windows, an NVIDIA card, Ollama and about 24 GB of disk space for the model. To set it up, download both files of `UD-IQ2_XXS` from [unsloth/Qwen4-35B-A3B-GGUF](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) into one folder. Then click **Fast** and choose the first file.

Strong uses nearly all free memory, so other programs may slow down while it runs. To limit this, Bonaparte:

- closes the Fast model first, and doesn't start Strong with less than 6.5 GB of free memory or 8 GB free on the system drive
- closes Strong after 5 idle minutes, when you switch to Fast, and when VS Code closes
- closes Strong if the system drive loses 3 GB while it runs
- runs it in one VS Code window at a time

It runs the engine that comes with Ollama directly, because Ollama has no settings for this. Only Bonaparte can talk to it.

## Planning (experimental)

This is off, because tests haven't shown that it helps. To try it, turn on the `bonaparte.plan` setting. Bonaparte then sorts each request before it starts, which takes about a second. Small changes and questions go straight to the model. Two kinds get more help:

- **Changes in several files**, such as adding a setting or renaming something. Bonaparte searches for every place that matters and shows a checklist. Then it does one file at a time, and the model sees only what that file needs. At the end it looks back for places it missed. If you reject a change, it stops.
- **Wrong results**, such as "add(2, 2) returns 5". The model first writes a small check that shows the problem. Its fixes are tried on a temporary copy of the project, and you only see a fix that passes. If none passes, it says so and your files stay as they were.

When you ask a question or say to wait, Bonaparte blocks file changes for that request, whatever the model tries.

Checks run your project's code, so Bonaparte asks first. The code runs in a separate process that can read only the copy and your `node_modules`. It can't write files, start programs or use the network. This protects against accidents, not against code written to do harm. Files such as `.env` are left out of the copy. Checks work for JavaScript and TypeScript functions that a file exports, and not for code that needs a browser or VS Code itself.

## After an edit

When you approve an edit, the file opens in a tab, because VS Code only checks open files for errors. If the edit causes new errors, the model sees them and can fix them. You approve that fix too.

## Think mode

Click **Think** under the message box for harder requests. The model then reasons before each step, which takes about twice as long. Leave it off for quick edits.

## Long chats

The model can only see a limited amount of text at once (16,384 tokens by default). The percentage under the message box shows how full that space is.

- When it's full, Bonaparte first removes old tool output, such as files it read earlier. The model can read them again.
- If that isn't enough, it compacts the chat: the model writes short notes, and those replace the older messages. Your own messages and the list of changed files are kept by the code, not the model, so a poor summary can't lose them. Long messages are shortened.
- To compact at any time, click the percentage or send `/compact`. To start over, send `/new`.

You can still read the whole chat after a compact. Only what the model sees changes.

## Voice

Click the microphone, speak into the editor that opens, then click the microphone again. The text goes into the message box, and you send it yourself.

This uses VS Code's own dictation, because VS Code doesn't let extension panels use the microphone. By default VS Code can send dictated text to an online service, so Bonaparte asks before the first use and then switches dictation to work only on this PC. That changes VS Code's `dictation` settings everywhere, not just here. VS Code downloads its speech model the first time.

## Change it

1. Edit the code.
2. Try it: press F5. A second window runs the new code on the `sample` project. Press Ctrl+R there after more edits.
3. Install it: run `npm run release`. It runs the tests, raises the version, builds `dist/bonaparte-<version>.vsix` and installs it. If a step fails, nothing is installed.
4. In each open VS Code window, press Ctrl+Shift+P and run "Developer: Reload Window".

To go back to an older version, run `code --install-extension dist/bonaparte-<version>.vsix --force`. To remove it, use the Extensions panel.

This stays on your PC. Nothing is published to the Marketplace.

## Look

Matte black in dark VS Code themes and matte white in light ones; the colours are at the top of `media/chat.css`. Only errors have a colour. The hat is Napoleon's bicorne: it tips when you send a message, marches while the model works, and stamps what you approve. Animations are off if your system asks for less motion.

The font is [Space Grotesk](https://github.com/floriankarsten/space-grotesk), included under the SIL Open Font License (`media/SpaceGrotesk-OFL.txt`).

## Project map

To help the model find the right file, give your project a `CONTEXT.md` at the top that says what lives where. Click **Add map** under the message box to have the model write it, or write it yourself:

```md
- index.html: page text and controls. Slider ranges and starting values are here.
- style.css: colours, fonts, spacing.
- app.js: draws the charts and reacts to the controls.
```

The agent gets it with every request, and `CONTEXT.md` appears under the message box. Keep it short: only the first 4,000 characters are used. Click `CONTEXT.md` to have the model update it when files move, and check what it writes: a wrong map sends the model to the wrong place.

## Settings

Search for "Bonaparte" in VS Code settings to change the models, context size, step limit or server address.

## Code

- `src/ollama.ts`: streams replies from Ollama
- `src/engine.ts`: starts, watches and closes the strong model
- `src/llama.ts`: streams replies from the strong model
- `src/agent.ts`: the agent loop, system prompt, project map and compacting
- `src/harness.ts`: sorting requests, checklists, and the prompts for each step
- `src/check.ts`: the copy of the project, and the locked-down process that runs checks in it
- `src/context.ts`: what the model sees of the chat, and how space is freed
- `src/tools.ts`: what the model can do, and the workspace boundary
- `src/extension.ts`: chat panel, diffs, saving, and errors after an edit
- `src/voice.ts`: voice input
- `media/`: the chat page. `markdown.js` reads the model's formatting, `chat.js` shows it

## Tests

`npm test` needs neither VS Code nor Ollama. `test/vscode.test.js` runs in VS Code through `--extensionTestsPath`, with `sample` as the workspace. It fixes the bug in `sample/src/math.ts`, so put `a - b` back afterwards. Set `LCA_LOG` to a file to see its progress. Set `LCA_STRONG` to a model file to test Strong instead, and `LCA_PLAN=1` to test planning. When running it through F5, set `LCA_NO_CHECKER=1`, because VS Code's TypeScript checker reported nothing there.

## Limits

It can't run commands or your test suite, it uses only the first folder of a workspace, and chats aren't saved.
