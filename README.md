<p align="center">
  <img src="media/icon.png" width="112" alt="Bonaparte's logo: Napoleon's hat">
</p>

<h1 align="center">Bonaparte</h1>

<p align="center">
  <b>A coding agent for VS Code that runs on your own PC.</b><br>
  No account, no API key and no usage bill. You approve every change before it's saved.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-black" alt="License: MIT">
  <img src="https://img.shields.io/badge/VS%20Code-1.106%2B-black" alt="VS Code 1.106 or later">
  <img src="https://img.shields.io/badge/runs%20on-Ollama-black" alt="Runs on Ollama">
</p>

![Asked to sort a list by date, Bonaparte reads the code, shows the edit as a diff, and saves it once it's approved](docs/demo.gif)

Ask about your project or describe a change. Bonaparte searches and reads your files, then shows its edit as a diff. Nothing is saved until you click **Approve**.

## Get started

You need [VS Code](https://code.visualstudio.com) 1.106 or later and [Ollama](https://ollama.com/download).

1. Download the model (3.3 GB):

   ```sh
   ollama pull qwen3.5:4b
   ```

2. Install [Bonaparte from the Marketplace](https://marketplace.visualstudio.com/items?itemName=MFirasatHussain.bonaparte), or search for "Bonaparte" in VS Code's Extensions panel.
3. Open a project folder in VS Code and trust it.
4. Press `Ctrl+Shift+P` (`Cmd+Shift+P` on a Mac) and run **Bonaparte: Open Chat**.

Then try one of these:

- `Explain how this project works`
- `Where is the total calculated?`
- `Sort the list by date, newest first`

> **Will it run on my PC?** Bonaparte was built and tested on a Windows 11 laptop with 16 GB of RAM and an RTX 4050 (6 GB). The default model fits on that graphics card. It should also run on a Mac or Linux, but that hasn't been tested.

## What it can do

- **Work with your code.** It lists, searches and reads files, edits them, and creates new ones.
- **Notice its own mistakes.** If an approved edit causes new errors in VS Code, the model sees them and can suggest a fix. You approve that too.
- **Run your tests, if you say yes.** After a request that changed files, it offers to run your project's tests and shows the output. If they fail, ask it to fix that.
- **Find its way around.** Click **Create a project map** and it writes `CONTEXT.md`, a short guide to what is in each file. The model gets it with every request.
- **Think first.** Turn on **Think** for harder requests. Replies take about twice as long.
- **Handle long chats.** When the chat fills the model's memory, older messages are shortened to notes. Click the percentage under the message box to do it sooner.
- **Pick up where you left off.** When you reopen VS Code, your last chat in that project is still there. Click the clock at the top of the chat to go back to an earlier one.
- **Take dictation.** Click the microphone and speak.

## Fast and Strong

The button at the bottom left of the message box switches between two models.

| | Fast | Strong |
|---|---|---|
| Good for | Questions and small edits | Harder requests, such as changes in several files |
| Model | `qwen3.5:4b` in Ollama | Qwen4 35B, a separate download |
| Solved in our test\* | 9 of 16 tasks | 13 of 16 tasks |
| Speed\* | About 57 tokens a second | 10 to 25 tokens a second, and up to a minute or so to start |
| Needs | Ollama | Windows, an NVIDIA card, Ollama, and about 24 GB of disk space |

\* On the laptop above, with one try per task. Results vary between tries, so read each diff before you approve it.

<details>
<summary><b>Set up Strong</b></summary>

1. Download both files of `UD-IQ2_XXS` from [unsloth/Qwen4-35B-A3B-GGUF](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF) into one folder.
2. In Bonaparte, click **Fast** and choose the first file.

Strong uses nearly all free memory, so other programs may slow down while it runs. To keep that under control, Bonaparte:

- closes the Fast model first, and doesn't start Strong with less than 6.5 GB of free memory or 8 GB free on the system drive
- closes Strong after 5 idle minutes, when you switch to Fast, and when VS Code closes
- closes Strong if the system drive loses 3 GB while it runs
- runs it in one VS Code window at a time

</details>

### Memory and disk space

Ollama can keep up to 8 GB of old chats in memory, and Windows may move that to your system drive. While Bonaparte uses Fast on your PC, it checks what is left:

- **Running low** (under 2 GB of memory or 5 GB on the system drive): it unloads the model after the current reply. The next reply takes longer to start.
- **Nearly out** (under 1 GB of memory or 3 GB on the system drive): it stops the reply and unloads the model.

You don't need to set anything up. On a Mac or Linux it checks only the disk space.

## Privacy and safety

- **Your code stays on your PC.** Bonaparte sends it only to the Ollama address in your settings, which is your own PC by default. It has no telemetry.
- **You approve every change.** The model can't save a file by itself.
- **It stays in your project.** It can't read or change files outside the open folder, and the model can't run commands.
- **It asks before it runs your code.** After an edit, Bonaparte offers to run your project's tests. They run in your real project and can do anything that you can, so it shows the command and asks every time. The experimental planning mode can also run code to test a fix, on a temporary copy, and it asks first too.
- **Your chats are kept on your PC.** They are saved in VS Code's own storage folder, not in your project, and can include parts of your files. To delete one, click the clock at the top of the chat, then the trash can next to it. To delete the chat you are in, start a new one first.
- **Voice uses VS Code's dictation.** By default, VS Code can send dictated text to an online service. Bonaparte asks before the first use, then sets dictation to work only on your PC. This changes VS Code's dictation settings everywhere.

## Get better results

- **Ask for one thing at a time,** and name the file or function if you know it.
- **Start a new chat for each task.** Send `/new` or click **+**.
- **Read every diff.** Small models can misread a request or change something you didn't mention.
- **Keep the project map right.** Click the map icon to update `CONTEXT.md` after you add or move files. A wrong map sends the model to the wrong place.

## Settings

Search for "Bonaparte" in VS Code's settings.

| Setting | Default | What it does |
|---|---|---|
| `bonaparte.model` | `qwen3.5:4b` | The Ollama model for Fast. It must support tool calls. |
| `bonaparte.strength` | `fast` | Which model to use. The button in the chat changes it too. |
| `bonaparte.strongModel` | | The model file for Strong. |
| `bonaparte.baseUrl` | `http://127.0.0.1:11434` | The address of your Ollama server. |
| `bonaparte.contextLength` | `16384` | How many tokens Fast can see at once. Higher values need more graphics memory. |
| `bonaparte.maxSteps` | `25` | The most model replies for one request. |
| `bonaparte.think` | `false` | Think before each step. |
| `bonaparte.plan` | `false` | Experimental: [plan bigger changes first](docs/DEVELOPMENT.md#planning-experimental). |

## If something goes wrong

- **"Can't reach Ollama":** start the Ollama app.
- **"The model isn't installed":** run `ollama pull qwen3.5:4b`.
- **The first reply is slow:** the model is loading, which can take a minute or two. Later replies start sooner.
- **Strong won't start:** close Chrome or other large programs to free memory, or go back to Fast.

Anything else? [Open an issue](https://github.com/MFirasatHussain/bonaparte/issues).

## Limits

- The model can't run commands. Bonaparte can run your tests, but only for Node.js projects with a `test` script, Rust and Go.
- It uses only the first folder of a workspace.
- It keeps the current chat and the 50 before it for each project, and none when no folder is open.

## Contributing

See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) for how to build, test and find your way around the code.

## Credits

- The project map is based on an idea from [Interpretable Context Methodology](https://github.com/RinDig/Interpretable-Context-Methodology) by Jake Van Clief.
- The font is [Space Grotesk](https://github.com/floriankarsten/space-grotesk), under the [SIL Open Font License](media/SpaceGrotesk-OFL.txt).

Bonaparte is free and open source under the [MIT license](LICENSE).
