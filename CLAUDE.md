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

## Autopilot

Scheduled runs work alone, usually in the cloud, with no Ollama, graphics card or VS Code.
ROADMAP.md says what to do next, and PROGRESS.md says what was done.

- Work only on the `auto/dev` branch. Never push to `main`, merge into it, force-push or delete a branch.
- Do one item per run, and finish it: code, tests, docs, then an entry in PROGRESS.md.
- `npm test` must pass before a commit. Never weaken or skip a test to get there.
- In the cloud, skip step 2 and step 3 above. Never raise the version, package, release or publish.
- Say plainly what was not proven. Anything that needs a real model or a real VS Code window is
  unproven until someone tries it on the laptop, so list it under "Try by hand" with exact steps.
- Never write down a model result that didn't come from a real run.
- Keep the code small, and add no dependency unless the item can't be done without it.
