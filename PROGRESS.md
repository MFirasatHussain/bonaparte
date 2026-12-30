# Progress

Newest first. Each run adds: what changed, why it was chosen, how it was tested, what
is not proven, and anything to try by hand.

## 2026-12-30: Model bench

**What changed.** `npm run bench -- --model <name>` gives an Ollama model 10 small tasks, 3 tries each, and prints
solved or not, failed tool calls, steps and seconds, then a row for the table in ROADMAP.md. The code is in
`benchmarks/quick/`. It uses the extension's own agent, memory guard and locked-down checks. The extension itself is unchanged.

**Why.** It was first under Next, and the model comparison waits for it. The benchmarks added to `main` on the
same day do a similar job, but need Windows, an NVIDIA card and a model file. This one needs only Ollama,
so `ollama pull` is enough to try a model. The two have different tasks, so don't compare their scores.

**Tested.** `npm test` passes. A stand-in for Ollama played a model that does all 10 tasks right (10 solved), one that only
says "Done." (0 solved), one that also creates a file nobody asked for (0 solved), and an Ollama that fails.

**Not proven.** It has never run with a real model, on Windows, or with the real memory guard. So it is unknown whether the
tasks tell models apart, whether 10 is too easy or too hard, or how long a run takes. The answers to the
three questions are judged by the facts they mention, so a wrong explanation with the right words would pass.

**Try by hand.** In a terminal in this folder, with Ollama running and VS Code's Bonaparte chat idle:

1. `git fetch`, `git switch auto/dev`, `npm install`
2. `ollama pull qwen3.5:4b`, if it isn't there yet.
3. `npm run bench -- --model qwen3.5:4b --tries 1`. Expect 10 rows and a last line that starts with `| qwen3.5:4b |`.
   If a row says "no" and the reason looks unfair, the task needs fixing.
4. If that looks right, run it again without `--tries 1`, and paste the last line into the table in ROADMAP.md.
5. Do the same for `hermes3:3b`.

## 2026-12-29: Setup

Added the autopilot rules, roadmap and this log. No features yet.
