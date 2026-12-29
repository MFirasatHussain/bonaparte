# Roadmap

Autopilot takes the first unchecked item under Next that it can finish. It may reorder, split or
add items, and gives the reason in PROGRESS.md. To steer it, edit this file on the `auto/dev` branch.

Every feature here must be something a user can see or ask for in the chat panel. Tests come with
a feature, never as an item of their own. The one exception is the model bench, which was asked for.

## Next

- [ ] Model bench: `npm run bench -- --model <name>` runs 10 small coding tasks through the real
      agent loop in `src/agent.ts`, on temporary copies, and prints a table: solved or not, tool calls
      that failed, steps and seconds. It must run on the laptop with only Ollama, without VS Code.
      Start with tasks of the kinds in README.md: explain, find, fix a wrong result, small edit,
      change in several files, and one request where no file may change.
- [ ] Offer to run the project's tests after an approved edit. Ask first, every time, and show the output.
- [ ] Keep chats when VS Code closes, and reopen the last one.
- [ ] Undo the last approved edit from the chat.
- [ ] Attach the open file or the selected lines to a request.
- [ ] Work with every folder of a workspace, not only the first.

## To test on the laptop

These need Ollama and the graphics card, so a cloud run can't do them. Results go in the table.
Give each model the same tasks and at least 3 tries, because results vary between tries.

- [ ] Baseline: `qwen3.5:4b`, the current Fast model.
- [ ] Hermes 3 3B: `ollama pull hermes3:3b` (2.0 GB). Hermes models are tuned for tool calls, which is
      where small models tend to fail here.
- [ ] Hermes 3 8B: `ollama pull hermes3:8b` (4.7 GB). It may not fit in 6 GB with a 16,384-token context,
      so note the speed and how much of it runs on the graphics card (`ollama ps`).

A model replaces the default only if it solves more tasks and isn't much slower.

| Model | Solved | Failed tool calls | Seconds per task | Date |
|---|---|---|---|---|

## Ideas

- Show how long each reply took and which model wrote it.
- Repair common mistakes in tool calls, such as a wrong path or text that nearly matches, before
  sending the error back to the model.
- Turn on planning by default, if the bench shows that it helps.

## Done
