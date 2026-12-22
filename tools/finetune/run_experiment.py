"""LoRA SFT of a small open model on C3's synthetic Bob tool-selection export.

Isolated Python tool (not part of the npm app or Docker image). Uses TRL's
SFTTrainer with a PEFT LoRA adapter, evaluates base and tuned models with the
same rule scorer and greedy decoding on the template-disjoint held-out set,
and writes metrics JSON plus a model card. Adapter weights stay outside the
repository (--output-dir refuses paths inside the repo).
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import platform
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from finetune_lib import (
    DatasetError,
    build_model_card,
    read_jsonl,
    score_block,
    score_reply,
    summarize_results,
    validate_messages,
    validate_prompt_messages,
    verify_synthetic_dataset,
    wilson,
)

REPO_ROOT = Path(__file__).resolve().parents[2]


def _load_config(path: Path) -> dict[str, Any]:
    config = json.loads(path.read_text(encoding="utf-8"))
    for key in ("experiment", "model", "dataset", "lora", "training", "decoding"):
        if key not in config:
            raise ValueError(f"config missing {key}")
    return config


def _resolve_data_dir(config: dict[str, Any], override: Path | None) -> Path:
    if override is not None:
        return override
    return REPO_ROOT / config["dataset"]["dir"]


def _hardware() -> dict[str, Any]:
    cpu = ""
    if sys.platform == "win32":
        try:
            completed = subprocess.run(
                ["powershell", "-NoProfile", "-Command", "(Get-CimInstance Win32_Processor).Name"],
                capture_output=True, text=True, timeout=10, check=False,
            )
            cpu = completed.stdout.strip().splitlines()[0] if completed.stdout.strip() else ""
        except (OSError, subprocess.SubprocessError):
            cpu = ""
    elif sys.platform.startswith("linux") and Path("/proc/cpuinfo").exists():
        match = re.search(r"^model name\s*:\s*(.+)$", Path("/proc/cpuinfo").read_text(encoding="utf-8"), re.MULTILINE)
        cpu = match.group(1).strip() if match else ""
    if not cpu:
        cpu = platform.processor() or platform.machine() or "unknown"
    memory_gib = 0.0
    try:
        if sys.platform == "win32":
            class MemoryStatusEx(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]
            status = MemoryStatusEx()
            status.dwLength = ctypes.sizeof(MemoryStatusEx)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                memory_gib = round(status.ullTotalPhys / 1024 ** 3, 1)
        elif Path("/proc/meminfo").exists():
            match = re.search(r"^MemTotal:\s+(\d+)\s+kB", Path("/proc/meminfo").read_text(encoding="utf-8"), re.MULTILINE)
            if match:
                memory_gib = round(int(match.group(1)) / 1024 ** 2, 1)
    except (OSError, ValueError, AttributeError):
        memory_gib = 0.0
    return {
        "cpu": cpu,
        "logicalProcessors": os.cpu_count() or 0,
        "memoryGiB": memory_gib,
        "gpu": None,
        "platform": f"{platform.system()} {platform.release()}",
        "machine": platform.machine(),
        "python": platform.python_version(),
    }


def _version_of(module_name: str) -> str:
    try:
        module = __import__(module_name)
        return str(getattr(module, "__version__", "unknown"))
    except ImportError:
        return "not-installed"


def set_below_normal_priority() -> None:
    if sys.platform == "win32":
        try:
            handle = ctypes.windll.kernel32.GetCurrentProcess()
            ctypes.windll.kernel32.SetPriorityClass(handle, 0x00004000)  # BELOW_NORMAL_PRIORITY_CLASS
        except (OSError, AttributeError):
            pass
    elif hasattr(os, "nice"):
        try:
            os.nice(10)
        except OSError:
            pass


def _load_rows(path: Path) -> list[dict[str, Any]]:
    rows = read_jsonl(path)
    for row in rows:
        validate_messages(row, path.name)
    return rows


def _load_prompt_rows(path: Path) -> list[dict[str, Any]]:
    rows = read_jsonl(path)
    for row in rows:
        validate_prompt_messages(row, path.name)
    return rows


def _expected_meta(manifest: dict[str, Any], split: str) -> list[dict[str, Any]]:
    return manifest["cases"][split]


def _format_training_rows(rows: list[dict[str, Any]], tokenizer: Any) -> list[dict[str, str]]:
    formatted: list[dict[str, str]] = []
    for row in rows:
        text = tokenizer.apply_chat_template(row["messages"], tokenize=False, add_generation_prompt=False)
        formatted.append({"text": text})
    return formatted


def evaluate(
    model: Any,
    tokenizer: Any,
    rows: list[dict[str, Any]],
    meta: list[dict[str, Any]],
    decoding: dict[str, Any],
    max_sequence_length: int,
    torch_module: Any,
    group_key: str,
) -> dict[str, Any]:
    """Greedy generation + rule scoring on held-out rows; no labels go into the prompt."""
    previous_padding = tokenizer.padding_side
    tokenizer.padding_side = "left"
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    max_new_tokens = int(decoding["maxNewTokens"])
    batch_size = int(decoding["evalBatchSize"])
    do_sample = bool(decoding.get("doSample", False))
    model.eval()
    prompts: list[str] = []
    for row in rows:
        messages = row["messages"]
        prompt_messages = messages[:-1] if messages[-1]["role"] == "assistant" else messages
        prompts.append(tokenizer.apply_chat_template(prompt_messages, tokenize=False, add_generation_prompt=True))
    scored: list[dict[str, Any]] = []
    with torch_module.no_grad():
        for start in range(0, len(rows), batch_size):
            batch_prompts = prompts[start : start + batch_size]
            batch_meta = meta[start : start + batch_size]
            encoded = tokenizer(
                batch_prompts, return_tensors="pt", padding=True, truncation=True,
                max_length=max_sequence_length, return_token_type_ids=False,
            )
            input_width = encoded["input_ids"].shape[1]
            generation = model.generate(
                **encoded,
                max_new_tokens=max_new_tokens,
                do_sample=do_sample,
                pad_token_id=tokenizer.pad_token_id,
                eos_token_id=tokenizer.eos_token_id,
            )
            completions = generation[:, input_width:]
            texts = tokenizer.batch_decode(completions, skip_special_tokens=True)
            for text, case in zip(texts, batch_meta):
                result = score_reply(case.get("expectedTool"), case.get("argsMatch"), text)
                scored.append({"group": case.get(group_key), "expectedTool": case.get("expectedTool"), **result})
    tokenizer.padding_side = previous_padding
    return _summarize_scored(scored, group_key)


def _summarize_scored(scored: list[dict[str, Any]], group_key: str) -> dict[str, Any]:
    summary = summarize_results(scored)
    by_group: dict[str, dict[str, Any]] = {}
    for group in sorted({str(item["group"]) for item in scored if item.get("group")}):
        subset = [item for item in scored if item.get("group") == group]
        result = summarize_results(subset)
        by_group[group] = {"n": result["n"], "passed": result["passed"], "score": result["score"], "ci95": result["ci95"]}
    summary_key = "byTemplate" if group_key == "template" else "byCategory"
    tool_subset = [item for item in scored if item.get("expectedTool") is not None]
    no_tool_subset = [item for item in scored if item.get("expectedTool") is None]
    return {
        **summary,
        "toolMatchRate": round(sum(1 for item in scored if item["tool_match"]) / max(1, len(scored)), 4),
        "argumentsValidRate": round(sum(1 for item in scored if item["arguments_valid"]) / max(1, len(scored)), 4),
        "toolCases": summarize_results(tool_subset),
        "noToolCases": summarize_results(no_tool_subset),
        "noToolCount": len(no_tool_subset),
        "alwaysNullBaseline": wilson(len(no_tool_subset), len(scored)),
        summary_key: by_group,
    }


def _sft_config_class(training_args_cls: Any, kwargs: dict[str, Any]) -> Any:
    fields = getattr(training_args_cls, "__dataclass_fields__", {})
    filtered = {key: value for key, value in kwargs.items() if key in fields}
    return training_args_cls(**filtered)


def train_lora(
    config: dict[str, Any],
    formatted_rows: list[dict[str, str]],
    tokenizer: Any,
    base_model: Any,
    output_dir: Path,
    torch_module: Any,
) -> tuple[Any, dict[str, Any]]:
    from datasets import Dataset
    from peft import LoraConfig, get_peft_model
    from transformers import TrainerCallback
    from trl import SFTConfig, SFTTrainer

    lora_cfg = config["lora"]
    train_cfg = config["training"]
    peft_config = LoraConfig(
        task_type="CAUSAL_LM",
        r=int(lora_cfg["r"]),
        lora_alpha=int(lora_cfg["alpha"]),
        lora_dropout=float(lora_cfg["dropout"]),
        target_modules=list(lora_cfg["targetModules"]),
        bias="none",
    )
    model = get_peft_model(base_model, peft_config)
    if hasattr(model, "config"):
        model.config.use_cache = False
    dataset = Dataset.from_list(formatted_rows)
    max_steps = int(os.environ.get("BOB_FINETUNE_MAX_STEPS", "0"))
    args_kwargs: dict[str, Any] = {
        "output_dir": str(output_dir),
        "per_device_train_batch_size": int(train_cfg["perDeviceBatchSize"]),
        "gradient_accumulation_steps": int(train_cfg["gradientAccumulationSteps"]),
        "num_train_epochs": float(train_cfg["epochs"]),
        "learning_rate": float(train_cfg["learningRate"]),
        "lr_scheduler_type": str(train_cfg.get("lrSchedulerType", "cosine")),
        "warmup_ratio": float(train_cfg.get("warmupRatio", 0.03)),
        "max_seq_length": int(train_cfg["maxSeqLength"]),
        "dataset_text_field": "text",
        "logging_steps": int(train_cfg.get("loggingSteps", 5)),
        "save_strategy": "no",
        "report_to": [],
        "seed": int(train_cfg["seed"]),
        "data_seed": int(train_cfg["seed"]),
        "fp16": False,
        "bf16": False,
        "use_cpu": True,
        "dataloader_num_workers": 0,
        "gradient_checkpointing": False,
        "optim": "adamw_torch",
        "do_train": True,
        "remove_unused_columns": True,
    }
    if max_steps > 0:
        args_kwargs["max_steps"] = max_steps
        args_kwargs.pop("num_train_epochs", None)
    sft_args = _sft_config_class(SFTConfig, args_kwargs)

    class StepCounter(TrainerCallback):
        def __init__(self) -> None:
            self.steps = 0

        def on_optimizer_step(self, args: Any, state: Any, control: Any, optimizer: Any, **kwargs: Any) -> Any:
            self.steps += 1
            return control

    counter = StepCounter()
    trainer_kwargs: dict[str, Any] = {
        "model": model,
        "args": sft_args,
        "train_dataset": dataset,
        "callbacks": [counter],
    }
    import inspect
    signature = inspect.signature(SFTTrainer.__init__)
    if "processing_class" in signature.parameters:
        trainer_kwargs["processing_class"] = tokenizer
    elif "tokenizer" in signature.parameters:
        trainer_kwargs["tokenizer"] = tokenizer
    trainer = SFTTrainer(**trainer_kwargs)
    started = time.perf_counter()
    train_result = trainer.train()
    seconds = time.perf_counter() - started
    trainer.save_model(str(output_dir))
    metadata = {
        "trainSeconds": round(seconds, 1),
        "trainLoss": round(float(train_result.training_loss), 4) if getattr(train_result, "training_loss", None) is not None else None,
        "globalSteps": int(getattr(train_result, "global_step", 0)),
        "optimizerSteps": max(int(getattr(train_result, "global_step", 0)), counter.steps),
    }
    return trainer.model, metadata


def run_experiment(
    config: dict[str, Any],
    data_dir: Path,
    output_dir: Path,
    *,
    metrics_file_label: str,
    model_override: Path | None = None,
    verify_data: bool = True,
    rows_override: tuple[
        list[dict[str, Any]], list[dict[str, Any]],
        list[dict[str, Any]], list[dict[str, Any]],
        list[dict[str, Any]], list[dict[str, Any]],
    ] | None = None,
    max_new_tokens_override: int | None = None,
    max_seq_length_override: int | None = None,
    torch_module: Any = None,
) -> dict[str, Any]:
    import torch as torch_import

    torch = torch_module or torch_import
    seed = int(config["training"]["seed"])
    torch.manual_seed(seed)
    dataset_cfg = config["dataset"]
    handwritten_file = dataset_cfg.get("handwrittenFile", "handwritten.jsonl")
    if data_dir is not None and rows_override is None:
        verification = verify_synthetic_dataset(data_dir) if verify_data else None
        manifest = json.loads((data_dir / dataset_cfg["manifestFile"]).read_text(encoding="utf-8"))
        train_rows = _load_rows(data_dir / dataset_cfg["trainFile"])
        heldout_rows = _load_rows(data_dir / dataset_cfg["heldoutFile"])
        handwritten_rows = _load_prompt_rows(data_dir / handwritten_file)
        train_meta = _expected_meta(manifest, "train")
        heldout_meta = _expected_meta(manifest, "heldout")
        handwritten_meta = manifest["handwritten"]["cases"]
        split_templates = manifest["templates"]
        handwritten_categories = sorted({str(case["category"]) for case in handwritten_meta})
    else:
        if rows_override is None:
            raise ValueError("data_dir or rows_override is required")
        verification = None
        train_rows, train_meta, heldout_rows, heldout_meta, handwritten_rows, handwritten_meta = rows_override
        split_templates = {
            "train": sorted({str(m.get("template")) for m in train_meta}),
            "heldout": sorted({str(m.get("template")) for m in heldout_meta}),
        }
        handwritten_categories = sorted({str(m.get("category", "smoke")) for m in handwritten_meta})

    from transformers import AutoModelForCausalLM, AutoTokenizer

    model_source = str(model_override if model_override is not None else config["model"]["id"])
    tokenizer = AutoTokenizer.from_pretrained(model_source, local_files_only=False)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"

    max_seq_length = int(max_seq_length_override if max_seq_length_override is not None else config["training"]["maxSeqLength"])
    decoding = dict(config["decoding"])
    if max_new_tokens_override is not None:
        decoding["maxNewTokens"] = max_new_tokens_override
    formatted = _format_training_rows(train_rows, tokenizer)
    token_lengths = [len(tokenizer(text["text"], add_special_tokens=False)["input_ids"]) for text in formatted]
    max_train_tokens = max(token_lengths) if token_lengths else 0
    if max_train_tokens > max_seq_length:
        raise ValueError(
            f"max_seq_length {max_seq_length} is shorter than the longest training example ({max_train_tokens} tokens); "
            "refusing to silently truncate targets"
        )
    base_model = AutoModelForCausalLM.from_pretrained(model_source, torch_dtype=torch.float32)
    base_model.config.use_cache = True

    print(f"dataset: {len(train_rows)} train ({len(split_templates['train'])} templates), "
          f"{len(heldout_rows)} template held-out ({len(split_templates['heldout'])} templates), "
          f"{len(handwritten_rows)} hand-written held-out ({len(handwritten_categories)} categories); "
          f"longest training example {max_train_tokens} tokens", flush=True)
    started_eval = time.perf_counter()
    base_template = evaluate(base_model, tokenizer, heldout_rows, heldout_meta, decoding, max_seq_length, torch, "template")
    base_handwritten = evaluate(base_model, tokenizer, handwritten_rows, handwritten_meta, decoding, max_seq_length, torch, "category")
    print(f"base eval: headline {base_handwritten['passed']}/{base_handwritten['n']} = {base_handwritten['score']:.4f}; "
          f"template-heldout {base_template['passed']}/{base_template['n']} = {base_template['score']:.4f} "
          f"in {time.perf_counter() - started_eval:.1f}s", flush=True)

    output_dir.mkdir(parents=True, exist_ok=True)
    tuned_model, train_meta_result = train_lora(config, formatted, tokenizer, base_model, output_dir, torch)
    print(f"training: {train_meta_result['optimizerSteps']} steps in {train_meta_result['trainSeconds']}s, loss={train_meta_result['trainLoss']}", flush=True)
    # Re-enable cache for faster greedy generation with the adapter active.
    tuned_model.config.use_cache = True
    started_eval = time.perf_counter()
    tuned_handwritten = evaluate(tuned_model, tokenizer, handwritten_rows, handwritten_meta, decoding, max_seq_length, torch, "category")
    tuned_template = evaluate(tuned_model, tokenizer, heldout_rows, heldout_meta, decoding, max_seq_length, torch, "template")
    print(f"tuned eval: headline {tuned_handwritten['passed']}/{tuned_handwritten['n']} = {tuned_handwritten['score']:.4f}; "
          f"template-heldout {tuned_template['passed']}/{tuned_template['n']} = {tuned_template['score']:.4f} "
          f"in {time.perf_counter() - started_eval:.1f}s", flush=True)

    hardware = _hardware()
    hardware.update({
        "torch": _version_of("torch"),
        "transformers": _version_of("transformers"),
        "trl": _version_of("trl"),
        "peft": _version_of("peft"),
        "datasets": _version_of("datasets"),
        "accelerate": _version_of("accelerate"),
    })
    headline = score_block(
        base_handwritten, tuned_handwritten,
        "hand-written held-out tools.json fixtures (six offered tools; excludes training anchors and generated inputs)",
    )
    template_heldout = score_block(
        base_template, tuned_template,
        "template-disjoint synthetic held-out (whole unseen scenario templates)",
    )
    metrics: dict[str, Any] = {
        "schemaVersion": 1,
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "experiment": config["experiment"],
        "model": {
            "id": config["model"]["id"],
            "license": config["model"]["license"],
            "parameters": config["model"].get("parameters", "0.5B"),
        },
        "metricsFile": metrics_file_label,
        "dataset": {
            "source": dataset_cfg["dir"],
            "splitBy": "template",
            "train": {
                "file": dataset_cfg["trainFile"],
                "count": len(train_rows),
                "templates": split_templates["train"],
                "sha256": None,
            },
            "heldout": {
                "file": dataset_cfg["heldoutFile"],
                "count": len(heldout_rows),
                "templates": split_templates["heldout"],
                "sha256": None,
            },
            "handwritten": {
                "file": handwritten_file,
                "count": len(handwritten_rows),
                "categories": handwritten_categories,
                "sha256": None,
            },
            "leakageCheck": (
                "passed: all three sets' manifest hashes match, no template or user input appears in more than one split, train/heldout assistant targets pass the rule scorer, and hand-written prompt-only rows have manifest scoring rules and exclude every training anchor and generated input"
                if verification is not None else "not run (smoke rows override)"
            ),
        },
        "scorer": "rule: predicted tool equals expected tool, arguments schema-valid, and every manifest argsMatch constraint matched",
        "decoding": {
            "doSample": bool(decoding.get("doSample", False)),
            "maxNewTokens": int(decoding["maxNewTokens"]),
            "evalBatchSize": int(decoding["evalBatchSize"]),
        },
        "training": {
            "lora": config["lora"],
            "epochs": config["training"]["epochs"],
            "perDeviceBatchSize": config["training"]["perDeviceBatchSize"],
            "gradientAccumulationSteps": config["training"]["gradientAccumulationSteps"],
            "learningRate": config["training"]["learningRate"],
            "lrSchedulerType": config["training"].get("lrSchedulerType", "cosine"),
            "warmupRatio": config["training"].get("warmupRatio", 0.03),
            "maxSeqLength": max_seq_length,
            "seed": seed,
            "trainSeconds": train_meta_result["trainSeconds"],
            "trainLoss": train_meta_result["trainLoss"],
            "optimizerSteps": train_meta_result["optimizerSteps"],
        },
        "hardware": hardware,
        "headline": headline,
        "templateHeldout": template_heldout,
    }
    if verification is not None:
        metrics["dataset"]["train"]["sha256"] = _file_sha256(data_dir / dataset_cfg["trainFile"])
        metrics["dataset"]["heldout"]["sha256"] = _file_sha256(data_dir / dataset_cfg["heldoutFile"])
        metrics["dataset"]["handwritten"]["sha256"] = _file_sha256(data_dir / handwritten_file)
        metrics["dataset"]["manifestSha256"] = verification["manifestSha256"]
    else:
        metrics["dataset"]["train"]["sha256"] = None
        metrics["dataset"]["heldout"]["sha256"] = None
        metrics["dataset"]["handwritten"]["sha256"] = None
    return metrics


def _file_sha256(path: Path) -> str:
    import hashlib

    return hashlib.sha256(path.read_bytes()).hexdigest()


def _inside_repo(path: Path) -> bool:
    try:
        path.resolve().relative_to(REPO_ROOT)
        return True
    except ValueError:
        return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="LoRA SFT experiment for the synthetic Bob tool-selection task")
    parser.add_argument("--config", default=str(REPO_ROOT / "tools" / "finetune" / "config.json"))
    parser.add_argument("--data-dir", default=None)
    parser.add_argument("--output-dir", required=True, help="adapter checkpoints directory (must be outside the repo)")
    parser.add_argument("--metrics-out", default=None)
    parser.add_argument("--model-card", default=None)
    parser.add_argument("--model-override", default=None, help="local model/tokenizer path (smoke tests only)")
    parser.add_argument("--below-normal-priority", action="store_true")
    parser.add_argument("--threads", type=int, default=0)
    args = parser.parse_args(argv)
    if args.below_normal_priority:
        set_below_normal_priority()
    import torch

    threads = args.threads if args.threads > 0 else min(16, os.cpu_count() or 4)
    torch.set_num_threads(threads)
    config = _load_config(Path(args.config))
    data_dir = _resolve_data_dir(config, Path(args.data_dir) if args.data_dir else None)
    output_dir = Path(args.output_dir)
    if _inside_repo(output_dir):
        print("refusing --output-dir inside the repository: adapter weights must stay outside the repo", file=sys.stderr)
        return 2
    metrics_label = args.metrics_out or f"tools/finetune/results/{config['experiment']}.json"
    metrics = run_experiment(
        config,
        data_dir,
        output_dir,
        metrics_file_label=metrics_label.replace("\\", "/"),
        model_override=Path(args.model_override) if args.model_override else None,
    )
    metrics_path = Path(args.metrics_out) if args.metrics_out else REPO_ROOT / metrics_label
    metrics_path.parent.mkdir(parents=True, exist_ok=True)
    metrics_path.write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    if args.model_card:
        card_path = Path(args.model_card)
        card_path.parent.mkdir(parents=True, exist_ok=True)
        card_path.write_text(build_model_card(metrics), encoding="utf-8")
    print(f"result: headline base {metrics['headline']['base']['score']:.4f}, tuned {metrics['headline']['tuned']['score']:.4f}, "
          f"delta {metrics['headline']['delta']:+.4f} (n={metrics['headline']['n']}, outcome={metrics['headline']['outcome']}); "
          f"template-heldout delta {metrics['templateHeldout']['delta']:+.4f} (n={metrics['templateHeldout']['n']})", flush=True)
    print(f"wrote {metrics_path}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
