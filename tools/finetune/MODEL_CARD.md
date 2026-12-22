# Model card: qwen2.5-0.5b-instruct-lora-tool-selection

LoRA adapter for `Qwen/Qwen2.5-0.5B-Instruct` (base licence: apache-2.0; 0.5B parameters), fine-tuned with TRL SFT + PEFT on the synthetic Bob tool-selection export from `tools/training-export/synthetic/`.

**No real user data was exported, read or used.** Every training and evaluation case is synthetic and generated from `apps/ai/evals/data/tools.json`.

## Headline result (hand-written held-out set, rule scorer, greedy decoding)

Set: hand-written held-out tools.json fixtures (six offered tools; excludes training anchors and generated inputs) (n=63; 28 cases expect no tool).

| Model | Score | 95% CI | Passed / n |
| --- | --- | --- | --- |
| Base | 25.4% | [16.3%, 37.3%] | 16 / 63 |
| + LoRA | 50.8% | [38.8%, 62.7%] | 32 / 63 |
| Always answer null baseline | 44.4% | [32.9%, 56.7%] | 28 / 63 |
| Delta | +25.4 percentage points | | |

Outcome: **improved**.
Plain reading: the tuned score (50.8%) does not clearly beat the always-null baseline (44.4%): their 95% confidence intervals overlap and the point difference is +6.3 percentage points.

### Accuracy on tool-expected cases

Set: the 35 hand-written cases where a tool is expected (always-null baseline scores 0% here).

| Model | Score | 95% CI | Passed / n |
| --- | --- | --- | --- |
| Base | 45.7% | [30.5%, 61.8%] | 16 / 35 |
| + LoRA | 68.6% | [52.0%, 81.5%] | 24 / 35 |

### Accuracy on no-tool cases

Set: the 28 hand-written cases where no tool is expected (always-null baseline scores 100% here).

| Model | Score | 95% CI | Passed / n |
| --- | --- | --- | --- |
| Base | 0.0% | [0.0%, 12.1%] | 0 / 28 |
| + LoRA | 28.6% | [15.2%, 47.1%] | 8 / 28 |

### Hand-written held-out scores per category (all 63 cases)

| Category | Base | Tuned | n |
| --- | --- | --- | --- |
| confusable | 41.7% (5/12) | 66.7% (8/12) | 12 |
| no_tool | 0.0% (0/27) | 29.6% (8/27) | 27 |
| single | 52.6% (10/19) | 68.4% (13/19) | 19 |
| stt_noise | 20.0% (1/5) | 60.0% (3/5) | 5 |

## Second held-out set (template-disjoint synthetic cases)

Set: template-disjoint synthetic held-out (whole unseen scenario templates) (n=112; 4 unseen templates). This set is secondary because its cases come from only 4 kinds of question, so the interval describes 112 cases from 4 templates, not 112 independent scenarios.

| Model | Score | 95% CI | Passed / n |
| --- | --- | --- | --- |
| Base | 60.7% | [51.5%, 69.3%] | 68 / 112 |
| + LoRA | 33.9% | [25.8%, 43.1%] | 38 / 112 |
| Delta | -26.8 percentage points | | |

### Template-held-out scores per template

| Template | Base | Tuned | n |
| --- | --- | --- | --- |
| heldout_list_reminders | 42.9% (12/28) | 7.1% (2/28) | 28 |
| heldout_reminder_every_hours | 0.0% (0/28) | 0.0% (0/28) | 28 |
| heldout_task_list | 100.0% (28/28) | 100.0% (28/28) | 28 |
| heldout_timer_seconds | 100.0% (28/28) | 28.6% (8/28) | 28 |

### Paired comparison (same headline cases)

McNemar exact two-sided p = 0.000145: base-only passes 1, tuned-only passes 17 (18 discordant pairs).
tool-expected: McNemar exact two-sided p = 0.02148; base-only 1, tuned-only 9 (10 discordant).
no-tool: McNemar exact two-sided p = 0.007812; base-only 0, tuned-only 8 (8 discordant).

The adapter weights are **not committed**. Only this card, the config, code and measured metrics JSON are in the repository; checkpoints and the downloaded base model stay outside the repo.

## Training

- Base model: `Qwen/Qwen2.5-0.5B-Instruct` (apache-2.0; licence checked from the Hugging Face model metadata)
- Training data: `train.jsonl` - 320 synthetic cases from 8 templates anchored in `tools.json`; `list_reminders` appears only in the held-out sets, never in training
- Held-out sets: `heldout.jsonl` - 112 template-disjoint cases (4 unseen templates); `handwritten.jsonl` - 63 prompt-only hand-written eval fixtures for the six offered tools (4 categories), excluding every training anchor and generated input; their expected tool/args scoring rule lives in `manifest.json` and they are never used for training
- Leakage check: passed: all three sets' manifest hashes match, no template or user input appears in more than one split, train/heldout assistant targets pass the rule scorer, and hand-written prompt-only rows have manifest scoring rules and exclude every training anchor and generated input
- LoRA: r=8, alpha=16, dropout=0.05, target modules=q_proj, k_proj, v_proj, o_proj, gate_proj, up_proj, down_proj
- Optimisation: epochs=2, batch=2, grad accumulation=4, lr=0.0002, max sequence length=384, seed=42
- Training time: 1343.8 s (80 optimizer steps), training loss=0.3454
- Hardware: AMD Ryzen 7 8745HS w/ Radeon 780M Graphics; 16 logical processors; 27.8 GiB RAM; CPU-only (GPU: None)
- Versions: Python 3.11.9, torch 2.5.1+cpu, transformers 4.46.3, trl 0.12.2, peft 0.13.2, datasets 3.1.0

## Evaluation

- Scorer: rule: predicted tool equals expected tool, arguments schema-valid, and every manifest argsMatch constraint matched
- Decoding: greedy (`do_sample=false`), max new tokens 64, same prompt template and scorer before and after tuning
- Metrics source: `tools/finetune/results/qwen2.5-0.5b-instruct-lora-tool-selection.json`

## Intended use and limits

- Narrow synthetic task only: choosing one tool from six Bob tools and emitting a valid JSON call. It is not a general chat or instruction-following model.
- Trained only on synthetic template-generated cases; the headline held-out set is hand-written eval fixtures excluded from anchors and generated inputs, and the template held-out set has unseen scenario templates.
- Confidence intervals are Wilson 95% intervals on each fixed held-out set; the template set has only 4 templates so its score is reported per template.
- Base model licence: Apache-2.0. Adapter weights would inherit the base model's licence; they are not distributed here.
