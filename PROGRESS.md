# Progress

Newest first. Each run adds: what changed, why it was chosen, how it was tested, what
is not proven, and anything to try by hand.

## 2027-01-02: Earlier chats

**What changed.** A new chat no longer deletes the one before it. A clock button next to **+** at the top of the chat opens a list of the
earlier chats in this project, newest first, with the first request as the title. Choosing one opens it, and the chat you were in goes to the
list. The model then knows that chat and no other. A trash can next to each chat deletes it. The newest 50 are kept, and starting a new chat
deletes older ones. The code is in `src/saved.ts` and `src/extension.ts`.

**Why.** It was first under Next. The list is VS Code's own, which can be searched and needs no new page. Chats can hold parts of
files, so there had to be a way to delete them now that **+** doesn't. Deleting doesn't ask first.

**Tested.** `npm test` passes. New tests run the panel's own code on a stand-in for VS Code and Ollama: the order and titles, switching, what the
model gets after a switch, a restart after it, deleting, switching during a request, damaged files, and the limit. Switching in the
middle of a reply was also tried on the chat page in Chromium: nothing of the chat before it was left.

**Not proven.** It has never run in a real VS Code window, through F5, or on Windows. The button and the list themselves were never seen,
because only a stand-in for them was used.

**Try by hand.** On the laptop, with Ollama running:

1. `git fetch`, `git switch auto/dev`, `git pull`, `npm install`
2. Press F5. In the Bonaparte chat of the second window, send `For later: my favourite number is 7261. Just say ok.`
3. Click **+**, and send `Explain how this project works`.
4. Click the clock next to **+**. Expect a list with the chat about the number, its date, and a trash can. The chat you are in is not in it.
5. Choose that chat. Expect it in the panel. Send `What is my favourite number?` The answer should be 7261.
6. Click the clock again. Expect `Explain how this project works` in the list. Click its trash can. Expect it to go away.
7. Close the second window and press F5 again. Expect the chat about the number.
8. Click **+**, send `Explain how this project works`, and choose the other chat from the clock while it is still writing. Expect the reply to stop, and
   that chat in the list with a part of the reply.

## 2027-01-01: Keep the last chat

**What changed.** When VS Code reopens a project, the chat panel shows the last chat again, and the model still knows it. A line at
the end says that you can go on with it or click + for a new one. The chat is saved when a request ends, in VS Code's own storage
folder and not in the project. A new chat deletes it. The code is in `src/saved.ts`. The chat also comes back now if VS Code
loads the panel again while it is open, for example after the panel is moved. Before, the panel would have been empty then.

**Why.** It was first under Next. It is the first half of that item: a list of earlier chats needs its own buttons, so it is now a separate
item at the top of Next. The model's copy leaves out long tool output, because files may have changed since. That also frees space.

**Tested.** `npm test` passes. New tests restart the panel's own code on a stand-in for VS Code and Ollama: the chat comes back, the
model gets it with the next message, closing in the middle of a request keeps the chat and saves no edit, an unseen test result
survives, and a damaged file starts a new chat. The chat page also ran in Chromium: a reopened chat was the same as the live one.

**Not proven.** It has never run in a real VS Code window, through F5, or on Windows. In particular: whether VS Code waits long enough
when it closes during a request. Whether a small model goes on well from an old chat is also unknown.

**Try by hand.** On the laptop, with Ollama running:

1. `git fetch`, `git switch auto/dev`, `git pull`, `npm install`
2. Press F5. In the Bonaparte chat of the second window, send `The add function returns the wrong result. Find it and fix it.` and approve the edit.
3. Close the second window, and press F5 again. Open the chat. Expect the same chat, with "This is your last chat." at the end.
4. Send `Which file did you change?` The answer should be `src/math.ts`.
5. Send `Explain how this project works`, and close the window while it is writing. Press F5 again. Expect that message at the end of
   the chat, and maybe a part of the reply.
6. Drag the Bonaparte panel to the other side bar. Expect the chat to still be there.
7. Click **+**, close the window and press F5 again. Expect the welcome page.
8. Put `a - b` back in `sample/src/math.ts`.

## 2026-12-31: Offer to run the tests

**What changed.** When a request has ended and an edit was saved, the chat asks whether to run the project's tests, and shows
the command and the scripts behind it. On a yes it runs them and shows the output. The model gets the result with the next
message, so "fix it" is enough. It knows `test` scripts in `package.json`, `cargo test` and `go test ./...`. The code is in `src/tests.ts`.

**Why.** It was first under Next. It asks once per request, not after each edit, because tests often fail halfway through a
change. Sending another message, or starting a new chat, counts as a no. Python was left out, because the right
Python environment is hard to guess. It is under Ideas now.

**Tested.** `npm test` passes. New tests cover finding the command, a pass, a failure, Stop, running out of time, and that no
program is left running. The panel's own code ran on a stand-in for VS Code and Ollama: nothing runs without a yes, and
an old card can't start anything. The card was also looked at in Chromium.

**Not proven.** It has never run in a real VS Code window, through F5, or on Windows, where stopping the tests uses `taskkill`.
Cargo, Go, pnpm, Yarn and Bun were only checked for the right command, not run. Whether a small model makes good use of the
output is unknown.

**Try by hand.** On the laptop, with Ollama running and Node.js 22.18 or later:

1. `git fetch`, `git switch auto/dev`, `git pull`, `npm install`
2. Create `sample/package.json` with `{ "scripts": { "test": "node --test" } }`
3. Create `sample/math.test.mjs` with
   `import { add } from './src/math.ts'; import { test } from 'node:test'; import assert from 'node:assert'; test('add', () => assert.equal(add(2, 2), 5));`
   The 5 is wrong on purpose.
4. Press F5. In the Bonaparte chat of the second window, send `The add function returns the wrong result. Find it and fix it.` and approve the edit.
5. Expect a card "Run the tests with **npm test**?" after the last reply. Click **Run tests**. Expect "Ran tests: npm test (failed)" with
   the output open below it.
6. Send `Which value did the test expect?` The answer should be 5, without the model reading the test file.
7. For Stop: change `sample/package.json` to `{ "scripts": { "test": "node -e \"setInterval(Date,1000)\"" } }`, ask for another small edit, approve it, click **Run tests**, then
   **Stop**. Expect "Stopped.", and no `node.exe` with that command left in Task Manager's Details.
8. Delete the two new files, and put `a - b` back in `sample/src/math.ts`.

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
