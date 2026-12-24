# Local Code Agent

A VS Code sidebar agent that runs on a local Ollama model. It can list, search and read files, and propose edits or new files. You approve every change in a diff first.

## Use it

1. Start Ollama, and check that `ollama list` shows `qwen3.5:4b`.
2. Open a project folder in VS Code and trust it.
3. Open any file, then click the `>_` button at the top right of the editor. Or press Ctrl+Shift+P and run "Local Code Agent: Open Chat".

## Change it

1. Edit the code.
2. Try it: press F5. A second window runs the new code on the `sample` project. Press Ctrl+R there after more edits.
3. Install it: run `npm run release`. It runs the tests, raises the version, builds `dist/local-code-agent-<version>.vsix` and installs it. If a step fails, nothing is installed.
4. In each open VS Code window, press Ctrl+Shift+P and run "Developer: Reload Window".

To go back to an older version, run `code --install-extension dist/local-code-agent-<version>.vsix --force`. To remove it, use the Extensions panel.

This stays on your PC. Nothing is published to the Marketplace.

## Project map

To help the model find the right file, add a `CONTEXT.md` at the top of your project that says what lives where:

```md
- index.html: page text and controls. Slider ranges and starting values are here.
- style.css: colours, fonts, spacing.
- app.js: draws the charts and reacts to the controls.
```

The agent gets it with every request, and `CONTEXT.md` appears under the message box. Keep it short: only the first 4,000 characters are used. Update it when files move, because a wrong map sends the model to the wrong place.

## Settings

Search for "Local Code Agent" in VS Code settings to change the model, context size, step limit or server address.

## Code

- `src/ollama.ts`: streams replies from Ollama
- `src/agent.ts`: the agent loop, system prompt, project map and context trimming
- `src/tools.ts`: what the model can do, and the workspace boundary
- `src/extension.ts`: chat panel, diffs and saving
- `media/`: the chat page. `markdown.js` reads the model's formatting, `chat.js` shows it

## Tests

`npm test` needs neither VS Code nor Ollama. `test/vscode.test.js` runs in VS Code through `--extensionTestsPath`, with `sample` as the workspace. It fixes the bug in `sample/src/math.ts`, so put `a - b` back afterwards.

## Limits

It can't run commands or tests, it uses only the first folder of a workspace, and chats aren't saved.
