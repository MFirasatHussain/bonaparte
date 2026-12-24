# Bonaparte

A VS Code extension that runs a coding agent on a local Ollama model. See docs/DEVELOPMENT.md for the code layout.

After changing the extension:

1. Run `npm test`.
2. For changes to the panel, diffs, saving or the Ollama connection, also try them in VS Code, including through F5. Code can work without the debugger and hang with it.
3. Run `npm run release` to package and install it, then tell the user to run "Developer: Reload Window".

Rules:
- Don't use `fetch` in the extension. VS Code's version hangs under the F5 debugger. Use `node:http`.
- Never save a file change without the user's approval, and keep tools inside the workspace folder.
- Don't publish to the Marketplace unless the user asks.
