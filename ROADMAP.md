# Roadmap

Autopilot takes the first unchecked item under Next that it can finish. It may reorder, split or
add items, and gives the reason in PROGRESS.md. To steer it, edit this file on the `auto/dev` branch.

Every feature here must be something a user can see or ask for in the chat panel. Tests come with
a feature, never as an item of their own. The one exception is the model bench, which was asked for.

## Next

- [ ] Undo the last approved edit from the chat.
- [ ] Attach the open file or the selected lines to a request.
- [ ] Work with every folder of a workspace, not only the first.

## To test on the laptop

These need Ollama and the graphics card, so a cloud run can't do them. Results go in the table.
Give each model the same tasks and at least 3 tries, because results vary between tries.
Use `npm run bench -- --model <name>`, which does 3 tries and prints the row for the table.

- [ ] Baseline: `qwen3.5:4b`, the current Fast model.
- [ ] Hermes 3 3B: `ollama pull hermes3:3b` (2.0 GB). Hermes models are tuned for tool calls, which is
      where small models tend to fail here.
- [ ] Hermes 3 8B: `ollama pull hermes3:8b` (4.7 GB). It may not fit in 6 GB with a 16,384-token context,
      so note the speed and how much of it runs on the graphics card (`ollama ps`).

A model replaces the default only if it solves more tasks and isn't much slower.

| Model | Solved | Failed tool calls | Seconds per task | Date |
|---|---|---|---|---|

## Ideas

- Offer the tests in more projects, such as Python ones, or with a setting for the command.
- Show how long each reply took and which model wrote it.
- Repair common mistakes in tool calls, such as a wrong path or text that nearly matches, before
  sending the error back to the model.
- Turn on planning by default, if the bench shows that it helps.

## Done

- [x] Keep earlier chats too, and pick one from a list. The newest 50 for each project. (2027-01-02)
- [x] Keep the chat when VS Code closes, and reopen it. Only the last one for each project. (2027-01-01)
- [x] Offer to run the project's tests after a request that changed files. It asks every time and shows the
      output. (2026-12-31)
- [x] Model bench: `npm run bench -- --model <name>` gives a model 10 small tasks through the real agent
      loop, with only Ollama. (2026-12-30)
