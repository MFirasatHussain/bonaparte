# Local model benchmarks

How well do AI models that run fully on a laptop write code? These are the tests, the results and every answer the models gave.

![Results](results/chart.png)

Tested on 29 and 30 December 2026, on a Windows 11 laptop with 16 GB of RAM and an RTX 4050 (6 GB). All models are compressed, and thinking was off.

## Results

**Project tasks.** 16 tasks in three small projects: fix a bug, add a feature, rename something, or answer a question. The model works through Bonaparte's own agent, and a script checks the result. Two rounds each.

| Model | Round 1 | Round 2 | Total |
|---|---|---|---|
| Gemma 4 E4B, Q4_K_M | 7/16 | 9/16 | 16/32 (50%) |
| Qwen3.5 4B, Q4_K_M | 8/16 | 6/16 | 14/32 (44%) |

**Short problems.** One try each. MMLU-Pro and GSM8K are random samples.

| Model | HumanEval (code) | MMLU-Pro (knowledge) | GSM8K (maths) |
|---|---|---|---|
| Qwen4 35B A3B, UD-IQ2_XXS | 152/164 (93%) | not run | not run |
| Gemma 4 E4B, Q4_K_M | 150/164 (91%) | 59/84 (70%) | 90/100 (90%) |
| Qwen3.5 4B, Q8_0 | 136/164 (83%) | 69/84 (82%) | 92/100 (92%) |
| Qwen3.5 4B, Q4_K_M | 129/164 (79%) | 63/84 (75%) | 93/100 (93%) |

These runs stopped early, so they aren't directly comparable with the table above:

| Model | HumanEval | MMLU-Pro | GSM8K |
|---|---|---|---|
| Qwen3.5 9B, Q4_K_M | 31/37 | 14/18 | 22/22 |
| Qwen3.5 9B, UD-IQ2_M | 98/128 | 45/64 | 72/78 |
| Qwen3.5 4B, UD-IQ2_M | 99/157 | 52/79 | 63/93 |
| Qwen4 35B with half its experts removed (REAP), UD-IQ2_XXS | 83/112 | not run | not run |

On the same 112 problems as that last one, the full Qwen4 35B solved 104.

## Limits

- 16 project tasks with two tries each is a small test. The same model often passes a task once and fails it the next time, so 16 against 14 is a tie.
- A third round of project tasks was stopped partway, and isn't counted.
- The project tasks are small. They say little about large codebases.
- HumanEval is old and public, so models may have seen it in training.
- Qwen4 35B hasn't been run on the project tasks in this setup.

## Run it yourself

You need Windows, an NVIDIA card, a recent [Ollama](https://ollama.com) (the scripts use the engine inside it), Node.js, Python with `pyarrow`, and a model as a `.gguf` file. The scripts stop if memory or disk space runs low.

**Project tasks**

The model's code runs directly on your PC when it is checked, limited only by the rules in Bonaparte's tools. Use a machine where that is acceptable.

```powershell
npm install
npx tsc -p .
cd benchmarks/project-tasks
$env:MODEL = "C:/models/gemma-4-E4B-it-Q4_K_M.gguf"
$env:LIMIT_S = "180"
$env:ARGS = "-ngl 99 -fit off -b 1024 -ub 1024 --min-p 0 --top-k 64"
node bench.mjs my-model fresh 1
```

For Qwen3.5 4B, `--presence-penalty 1.5` replaced `--top-k 64`, which matches its settings in Ollama. The tasks are in `tasks.mjs`. `fresh` is the set of 16 used above.

**Short problems**

Download the test files of [HumanEval](https://huggingface.co/datasets/openai/openai_humaneval), [MMLU-Pro](https://huggingface.co/datasets/TIGER-Lab/MMLU-Pro) and [GSM8K](https://huggingface.co/datasets/openai/gsm8k) into `short-problems/data` as `he.parquet`, `mmlu.parquet` and `gsm.parquet`. Then:

```powershell
cd benchmarks/short-problems
npm ci --prefix sandbox
python make_tasks.py
python check_sandbox.py
python run.py my-model C:/models/model.gguf
python score.py
```

Here the models' Python runs in WebAssembly, without access to your files or programs. To score the published answers again, run `python score.py ../results/answers`.
