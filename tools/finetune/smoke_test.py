"""Fast CI smoke test on a tiny random Qwen2 model and tiny tokenizer.

No network, no model download and no real training: it proves the TRL SFT +
PEFT LoRA training path, the greedy rule-scored evaluation path, the dataset
leakage validator and the metrics/model-card output all work together.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))

from finetune_lib import build_model_card, verify_synthetic_dataset  # noqa: E402
from run_experiment import run_experiment  # noqa: E402


def build_tiny_model(model_dir: Path) -> None:
    from tokenizers import Tokenizer
    from tokenizers.models import WordLevel
    from tokenizers.pre_tokenizers import Whitespace
    from transformers import PreTrainedTokenizerFast, Qwen2Config, Qwen2ForCausalLM

    vocab = {"<pad>": 0, "<unk>": 1, "<eos>": 2, "assistant": 3, "user": 4, "system": 5, "tool": 6, "arguments": 7}
    backend = Tokenizer(WordLevel(vocab=vocab, unk_token="<unk>"))
    backend.pre_tokenizer = Whitespace()
    tokenizer = PreTrainedTokenizerFast(
        tokenizer_object=backend,
        eos_token="<eos>",
        pad_token="<pad>",
        unk_token="<unk>",
        additional_special_tokens=["<|im_start|>", "<|im_end|>"],
    )
    tokenizer.chat_template = (
        "{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}"
        "{% if add_generation_prompt %}<|im_start|>assistant\n{% endif %}"
    )
    model_dir.mkdir(parents=True, exist_ok=True)
    tokenizer.save_pretrained(str(model_dir))
    config = Qwen2Config(
        vocab_size=len(tokenizer),
        hidden_size=32,
        intermediate_size=64,
        num_hidden_layers=2,
        num_attention_heads=4,
        num_key_value_heads=2,
        max_position_embeddings=128,
        bos_token_id=tokenizer.eos_token_id,
        eos_token_id=tokenizer.eos_token_id,
        pad_token_id=tokenizer.pad_token_id,
    )
    model = Qwen2ForCausalLM(config)
    model.save_pretrained(str(model_dir))


def smoke_rows() -> tuple[list[dict], list[dict], list[dict], list[dict], list[dict], list[dict]]:
    system = "s"
    def row(user: str, target: str) -> dict:
        return {"messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
            {"role": "assistant", "content": target},
        ]}
    def prompt_row(user: str) -> dict:
        return {"messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ]}
    train = [row("u", '{"tool":null,"arguments":{}}'), row("u", '{"tool":null,"arguments":{}}')]
    train_meta = [
        {"template": "smoke_train_a", "expectedTool": None},
        {"template": "smoke_train_a", "expectedTool": None},
    ]
    heldout = [row("u", '{"tool":null,"arguments":{}}'), row("u", '{"tool":null,"arguments":{}}')]
    heldout_meta = [
        {"template": "smoke_heldout_a", "expectedTool": None},
        {"template": "smoke_heldout_a", "expectedTool": None},
    ]
    handwritten = [prompt_row("u"), prompt_row("u")]
    handwritten_meta = [
        {"template": "handwritten:no_tool", "expectedTool": None, "category": "no_tool"},
        {"template": "handwritten:no_tool", "expectedTool": None, "category": "no_tool"},
    ]
    return train, train_meta, heldout, heldout_meta, handwritten, handwritten_meta


def main() -> int:
    # 1. The committed C3 synthetic export passes the leakage/shape/rule checks.
    verified = verify_synthetic_dataset(ROOT / "tools" / "training-export" / "synthetic")
    assert verified["ok"] and verified["trainCount"] >= 300 and verified["heldoutCount"] >= 100, verified

    import torch

    torch.set_num_threads(1)
    os.environ["BOB_FINETUNE_MAX_STEPS"] = "1"
    with tempfile.TemporaryDirectory() as temp_dir:
        temp = Path(temp_dir)
        model_dir = temp / "tiny-model"
        build_tiny_model(model_dir)
        config = json.loads((ROOT / "tools" / "finetune" / "config.json").read_text(encoding="utf-8"))
        config["experiment"] = "tiny-smoke"
        config["lora"].update({"r": 2, "alpha": 4, "dropout": 0.0, "targetModules": ["q_proj", "v_proj"]})
        config["training"].update({
            "epochs": 1, "perDeviceBatchSize": 1, "gradientAccumulationSteps": 1,
            "maxSeqLength": 64, "seed": 42, "loggingSteps": 1,
        })
        config["decoding"].update({"maxNewTokens": 4, "evalBatchSize": 2})
        output_dir = temp / "adapter"
        metrics = run_experiment(
            config, temp / "unused-data", output_dir,
            metrics_file_label="smoke-metrics.json",
            model_override=model_dir,
            verify_data=False,
            rows_override=smoke_rows(),
            torch_module=torch,
        )
        assert metrics["schemaVersion"] == 1 and metrics["experiment"] == "tiny-smoke"
        for block, key in (("headline", "byCategory"), ("templateHeldout", "byTemplate")):
            assert metrics[block]["n"] == 2, metrics[block]
            for split in ("base", "tuned"):
                assert 0.0 <= metrics[block][split]["score"] <= 1.0
                assert len(metrics[block][split]["ci95"]) == 2
                assert len(metrics[block][split][key]) >= 1
        assert set(metrics["headline"]["base"]["byCategory"]) == {"no_tool"}
        assert set(metrics["templateHeldout"]["base"]["byTemplate"]) == {"smoke_heldout_a"}
        assert metrics["training"]["optimizerSteps"] >= 1
        assert metrics["decoding"]["doSample"] is False
        adapter_files = sorted(path.name for path in output_dir.iterdir())
        assert any(name.startswith("adapter") for name in adapter_files), adapter_files
        (temp / "metrics.json").write_text(json.dumps(metrics, indent=2), encoding="utf-8")
        card = build_model_card(metrics)
        assert "tiny-smoke" in card and "Base" in card and "LoRA" in card
        assert "Headline result" in card and "hand-written held-out" in card
        assert "Always answer null baseline" in card and "Accuracy on tool-expected cases" in card
    print("smoke_test: ok")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
