---
title: Fine-tune a small model with LoRA
description: "Run the CPU-only LoRA SFT experiment on the synthetic training export, read its held-out rule scores and inspect the generated model card."
---

`tools/finetune` is a small, reproducible TRL SFT + PEFT LoRA experiment for
the tool-selection task. It trains on the synthetic export from
`tools/training-export/synthetic/` (never real user conversations) and scores
the base and tuned models with the same deterministic rule scorer using greedy
decoding.

| File | Purpose |
| --- | --- |
| `tools/finetune/config.json` | Base model (`Qwen/Qwen2.5-0.5B-Instruct`, Apache-2.0), LoRA and training settings, pinned seed |
| `tools/finetune/run_experiment.py` | Loads the synthetic export, evaluates base and tuned models, trains LoRA, writes metrics and the model card |
| `tools/finetune/finetune_lib.py` | Dataset validator, rule scorer, Wilson intervals and model-card renderer |
| `tools/finetune/requirements.txt` | Pinned CPU-only Python stack (`torch==2.5.1+cpu`, `transformers==4.46.3`, `trl==0.12.2`, `peft==0.13.2`) |
| `tools/finetune/results/qwen2.5-0.5b-instruct-lora-tool-selection.json` | Measured metrics from the committed CPU run |
| `tools/finetune/MODEL_CARD.md` | Generated model card with results, training details, hardware and limits |

## Run it

The adapter weights stay outside the repository: `--output-dir` must not be
inside this checkout.

```bash
python -m venv .venv-finetune
. .venv-finetune/bin/activate        # PowerShell: .venv-finetune\Scripts\Activate.ps1
pip install -r tools/finetune/requirements.txt

python tools/finetune/run_experiment.py \
  --config tools/finetune/config.json \
  --output-dir ../bob-lora-adapter \
  --metrics-out tools/finetune/results/qwen2.5-0.5b-instruct-lora-tool-selection.json \
  --model-card tools/finetune/MODEL_CARD.md
```

No Hugging Face token is needed for this public base model; set `HF_HOME` to
choose the download cache location.

## Data and evaluation

- Everything is synthetic: `train.jsonl` (320 cases from 8 templates),
  `heldout.jsonl` (112 cases from 4 template-disjoint families) and
  `handwritten.jsonl` (63 hand-written `tools.json` fixtures for the six
  offered tools, excluding training anchors and generated inputs). The
  validator checks hashes, counts and template/input leakage before training.
- The **headline** before/after score is the hand-written held-out set (63
  cases), scored per fixture category. The template-disjoint set is a second,
  smaller result and is reported per template because it has only 4 scenario
  families, not 112 independent scenarios.
- Base-model licence (Apache-2.0) was verified from the Hugging Face model
  metadata; adapter weights are not committed.

## Measured CPU run (2026-12-22)

Command: `python tools/finetune/run_experiment.py --config tools/finetune/config.json --output-dir <outside the repo> --metrics-out tools/finetune/results/qwen2.5-0.5b-instruct-lora-tool-selection.json --model-card tools/finetune/MODEL_CARD.md --below-normal-priority --threads 16`, with `HF_HOME` set to a cache outside the repo.

Hardware: AMD Ryzen 7 8745HS w/ Radeon 780M Graphics, 16 logical processors, 27.8 GiB RAM, CPU-only (no GPU); Windows 10, Python 3.11.9, torch 2.5.1+cpu, transformers 4.46.3, trl 0.12.2, peft 0.13.2, datasets 3.1.0. Dataset: 320 synthetic train cases from 8 templates (longest training example 307 tokens), 63 hand-written headline held-out cases, 112 template-disjoint held-out cases from 4 templates. Training: 80 optimizer steps (2 epochs, batch 2, grad accumulation 4, lr 0.0002, max sequence length 384, seed 42), 1343.8 s, training loss 0.3454. Base and tuned decoding: greedy (`do_sample=false`), max new tokens 64.

| Held-out set | Model | Score | 95% CI | Passed / n |
| --- | --- | --- | --- | --- |
| Hand-written headline | Base | 25.4% | [16.3%, 37.3%] | 16 / 63 |
| Hand-written headline | + LoRA | 50.8% | [38.8%, 62.7%] | 32 / 63 |
| Template-disjoint secondary (4 templates) | Base | 60.7% | [51.5%, 69.3%] | 68 / 112 |
| Template-disjoint secondary (4 templates) | + LoRA | 33.9% | [25.8%, 43.1%] | 38 / 112 |

Delta: headline **+25.4 percentage points**; template-disjoint **-26.8 percentage points**.
The adapter improves the hand-written headline set (per category: `confusable` 41.7% -> 66.7%, `no_tool` 0% -> 29.6%, `single` 52.6% -> 68.4%, `stt_noise` 20% -> 60%), but it degrades two of the four template-disjoint families: `heldout_list_reminders` 42.9% (12/28) -> 7.1% (2/28) and `heldout_timer_seconds` 100% (28/28) -> 28.6% (8/28); `heldout_reminder_every_hours` is 0% (0/28) for both and `heldout_task_list` is 100% (28/28) for both. Read this as a narrow, mixed result, not evidence of general tool-selection quality. Per-category and per-template tables are in `tools/finetune/MODEL_CARD.md` and `tools/finetune/results/qwen2.5-0.5b-instruct-lora-tool-selection.json`; the 4-template set is reported per template, not as 112 independent scenarios.

## Limits

- This is a narrow synthetic tool-selection task: choose one of six tools and
  emit a valid JSON call. It is not a general chat or instruction-following
  model.
- The headline set has 63 hand-written fixtures across four categories; the
  Wilson 95% intervals are wide enough that small deltas should not be
  over-read.
- Base model weights are downloaded at run time; checkpoints and the adapter
  stay outside the repository. The training data is synthetic, and no real
  user data was exported, read or used.
