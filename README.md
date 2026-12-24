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

## Settings

Search for "Local Code Agent" in VS Code settings to change the model, context size, step limit or server address.

## Code

- `src/ollama.ts`: streams replies from Ollama
- `src/agent.ts`: the agent loop, system prompt and context trimming
- `src/tools.ts`: what the model can do, and the workspace boundary
- `src/extension.ts`: chat panel, diffs and saving
- `media/`: the chat page

## Tests

`npm test` needs neither VS Code nor Ollama. `test/vscode.test.js` runs in VS Code through `--extensionTestsPath`, with `sample` as the workspace. It fixes the bug in `sample/src/math.ts`, so put `a - b` back afterwards.

## Limits

It can't run commands or tests, it uses only the first folder of a workspace, and chats aren't saved.
