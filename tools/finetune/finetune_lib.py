"""Pure helpers for the Bob LoRA fine-tuning experiment.

No torch/transformers/trl imports live here, so the leakage test, rule scorer
and statistics can be unit-tested quickly and reused by the training script
and the CI smoke test.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path
from typing import Any

TOOL_NAMES = ("set_timer", "create_reminder", "list_reminders", "remember", "list_tasks", "create_task")
REPEATS = {"hourly", "daily", "weekdays", "weekly", "monthly", "yearly"}
SYSTEM_ROLE = "system"
USER_ROLE = "user"
ASSISTANT_ROLE = "assistant"


class DatasetError(ValueError):
    """Synthetic dataset failed validation (leakage, hash, shape or label mismatch)."""


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def read_jsonl(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if line.strip() == "":
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as error:
            raise DatasetError(f"{path.name}:{line_number}: invalid JSON ({error.msg})") from error
        if not isinstance(row, dict):
            raise DatasetError(f"{path.name}:{line_number}: each line must be an object")
        rows.append(row)
    return rows


def validate_messages(row: dict[str, Any], where: str) -> list[dict[str, str]]:
    if set(row.keys()) != {"messages"}:
        raise DatasetError(f"{where}: expected only a messages key, got {sorted(row.keys())}")
    messages = row["messages"]
    if not isinstance(messages, list) or len(messages) < 3:
        raise DatasetError(f"{where}: messages must be a list of at least system, user, assistant")
    out: list[dict[str, str]] = []
    for index, message in enumerate(messages):
        if not isinstance(message, dict) or set(message.keys()) != {"role", "content"}:
            raise DatasetError(f"{where}: message {index} must have role and content only")
        if message["role"] not in (SYSTEM_ROLE, USER_ROLE, ASSISTANT_ROLE):
            raise DatasetError(f"{where}: message {index} has an invalid role")
        if not isinstance(message["content"], str) or message["content"] == "":
            raise DatasetError(f"{where}: message {index} must have non-empty content")
        out.append({"role": message["role"], "content": message["content"]})
    if out[0]["role"] != SYSTEM_ROLE or out[-1]["role"] != ASSISTANT_ROLE or out[-2]["role"] != USER_ROLE:
        raise DatasetError(f"{where}: messages must start with system, end with user then assistant")
    return out


def validate_prompt_messages(row: dict[str, Any], where: str) -> list[dict[str, str]]:
    """Prompt-only hand-written held-out row: system + ... + user, never an assistant answer."""
    if set(row.keys()) != {"messages"}:
        raise DatasetError(f"{where}: expected only a messages key, got {sorted(row.keys())}")
    messages = row["messages"]
    if not isinstance(messages, list) or len(messages) < 2:
        raise DatasetError(f"{where}: prompt-only messages must have at least system and user")
    out: list[dict[str, str]] = []
    for index, message in enumerate(messages):
        if not isinstance(message, dict) or set(message.keys()) != {"role", "content"}:
            raise DatasetError(f"{where}: message {index} must have role and content only")
        if message["role"] not in (SYSTEM_ROLE, USER_ROLE, ASSISTANT_ROLE):
            raise DatasetError(f"{where}: message {index} has an invalid role")
        if not isinstance(message["content"], str) or message["content"] == "":
            raise DatasetError(f"{where}: message {index} must have non-empty content")
        out.append({"role": message["role"], "content": message["content"]})
    if out[0]["role"] != SYSTEM_ROLE or out[-1]["role"] != USER_ROLE:
        raise DatasetError(f"{where}: prompt-only messages must start with system and end with user")
    if any(message["role"] == ASSISTANT_ROLE for message in out):
        raise DatasetError(f"{where}: prompt-only rows must not contain an assistant answer")
    return out


def extract_json_object(text: str) -> dict[str, Any] | None:
    """First balanced JSON object in model text (tolerates code fences/prose)."""
    start = text.find("{")
    while start != -1:
        depth = 0
        in_string = False
        escaped = False
        for index in range(start, len(text)):
            char = text[index]
            if in_string:
                if escaped:
                    escaped = False
                elif char == "\\":
                    escaped = True
                elif char == '"':
                    in_string = False
                continue
            if char == '"':
                in_string = True
            elif char == "{":
                depth += 1
            elif char == "}":
                depth -= 1
                if depth == 0:
                    try:
                        parsed = json.loads(text[start : index + 1])
                    except json.JSONDecodeError:
                        break
                    if isinstance(parsed, dict):
                        return parsed
                    break
        start = text.find("{", start + 1)
    return None


def _is_plain_object(value: Any) -> bool:
    return isinstance(value, dict)


def _non_empty_string(value: Any) -> bool:
    return isinstance(value, str) and value.strip() != ""


def arguments_valid(tool: str | None, args: Any) -> bool:
    """Schema-level rule check matching tools/training-export/lib.ts argumentsValid."""
    if not isinstance(args, dict):
        return False
    if tool is None:
        return len(args) == 0
    if tool == "set_timer":
        duration = args.get("duration")
        duration_ok = (
            isinstance(duration, (int, float)) and not isinstance(duration, bool) and math.isfinite(duration) and duration > 0
        ) or _non_empty_string(duration)
        return duration_ok and (args.get("label") is None or isinstance(args.get("label"), str))
    if tool == "create_reminder":
        repeat = args.get("repeat")
        every_hours = args.get("every_hours")
        return (
            _non_empty_string(args.get("text"))
            and (args.get("when") is None or _non_empty_string(args.get("when")))
            and (repeat is None or (isinstance(repeat, str) and repeat in REPEATS))
            and (
                every_hours is None
                or (
                    isinstance(every_hours, (int, float))
                    and not isinstance(every_hours, bool)
                    and float(every_hours).is_integer()
                    and 1 <= int(every_hours) <= 12
                )
            )
        )
    if tool == "list_reminders":
        return len(args) == 0
    if tool == "remember":
        kind = args.get("kind")
        return _non_empty_string(args.get("content")) and (kind is None or kind in ("fact", "preference"))
    if tool == "list_tasks":
        if any(key not in ("status", "limit") for key in args):
            return False
        status = args.get("status")
        limit = args.get("limit")
        limit_ok = limit is None or (
            isinstance(limit, (int, float)) and not isinstance(limit, bool) and float(limit).is_integer() and int(limit) > 0
        )
        return (status is None or status in ("open", "completed")) and limit_ok
    if tool == "create_task":
        return _non_empty_string(args.get("title")) and (args.get("due") is None or _is_plain_object(args.get("due")))
    return False


def _normalise_scalar(value: Any) -> Any:
    if isinstance(value, str):
        text = value.strip().lower()
        if re.fullmatch(r"-?\d+(?:\.\d+)?", text):
            return float(text)
        return text
    return value


def _value_equal(expected: Any, actual: Any) -> bool:
    if isinstance(expected, bool) or isinstance(actual, bool):
        return isinstance(expected, bool) and isinstance(actual, bool) and expected == actual
    if isinstance(expected, (int, float)) or isinstance(actual, (int, float)):
        if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
            return float(expected) == float(actual)
        return _normalise_scalar(expected) == _normalise_scalar(actual)
    if isinstance(expected, str) or isinstance(actual, str):
        return isinstance(expected, str) and isinstance(actual, str) and expected.strip().lower() == actual.strip().lower()
    return expected == actual


def arg_equals(expected: Any, actual: Any) -> bool:
    if isinstance(expected, list):
        return isinstance(actual, list) and len(expected) == len(actual) and all(
            arg_equals(want, got) for want, got in zip(expected, actual)
        )
    if isinstance(expected, dict):
        if not isinstance(actual, dict):
            return False
        return all(key in actual and arg_equals(value, actual[key]) for key, value in expected.items())
    return _value_equal(expected, actual)


def _is_any_of(expected: Any) -> bool:
    return isinstance(expected, dict) and len(expected) == 1 and isinstance(expected.get("anyOf"), list)


def args_match_score(expected_args: dict[str, dict[str, Any]] | None, tool: str | None, arguments: dict[str, Any]) -> float | None:
    """Same semantics as eval-scorers.ts toolArgsMatch: fraction of listed args matched, None when nothing listed."""
    if not expected_args:
        return None
    total = 0
    matched = 0
    for tool_name, params in expected_args.items():
        called = tool == tool_name
        for key, want in params.items():
            total += 1
            if not called:
                continue
            value = arguments.get(key)
            ok = any(arg_equals(option, value) for option in want["anyOf"]) if _is_any_of(want) else arg_equals(want, value)
            if ok:
                matched += 1
    return None if total == 0 else matched / total


def score_reply(expected_tool: str | None, expected_args: dict[str, dict[str, Any]] | None, reply_text: str) -> dict[str, Any]:
    """Rule score: right tool (or null), schema-valid arguments, and all template args matched."""
    obj = extract_json_object(reply_text)
    has_tool_field = obj is not None and (
        "tool" in obj and (isinstance(obj.get("tool"), str) or obj.get("tool") is None)
        or "name" in obj and (isinstance(obj.get("name"), str) or obj.get("name") is None)
    )
    raw_tool = obj.get("tool") if obj and isinstance(obj.get("tool"), str) else obj.get("name") if obj and isinstance(obj.get("name"), str) else None
    predicted_tool = None if raw_tool is None or raw_tool.strip() == "" or raw_tool.strip().lower() == "null" else raw_tool.strip()
    raw_args = obj.get("arguments", obj.get("args", obj.get("input", {}))) if obj else {}
    predicted_args = raw_args if isinstance(raw_args, dict) else {}
    tool_match = bool(has_tool_field and predicted_tool == expected_tool)
    valid = arguments_valid(predicted_tool, predicted_args)
    fraction = args_match_score(expected_args, predicted_tool, predicted_args) if tool_match else None
    args_ok = True if expected_args is None else (fraction is not None and fraction == 1.0)
    return {
        "ok": bool(tool_match and valid and args_ok),
        "tool_match": tool_match,
        "arguments_valid": valid,
        "args_match": args_ok,
        "args_fraction": 1.0 if expected_args is None else fraction,
        "predicted_tool": predicted_tool,
    }


def wilson(passed: int, total: int, z: float = 1.96) -> dict[str, Any]:
    if total == 0:
        return {"n": 0, "passed": 0, "score": 0.0, "ci95": None}
    p = passed / total
    denom = 1 + (z * z) / total
    centre = (p + (z * z) / (2 * total)) / denom
    margin = z * math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total)) / denom
    return {
        "n": total,
        "passed": passed,
        "score": round(p, 4),
        "ci95": [round(max(0.0, centre - margin), 4), round(min(1.0, centre + margin), 4)],
    }


def summarize_results(scored: list[dict[str, Any]]) -> dict[str, Any]:
    return wilson(sum(1 for item in scored if item["ok"]), len(scored))


def verify_synthetic_dataset(data_dir: Path) -> dict[str, Any]:
    """Validates C3's synthetic export and refuses template or input leakage."""
    manifest_path = data_dir / "manifest.json"
    train_path = data_dir / "train.jsonl"
    heldout_path = data_dir / "heldout.jsonl"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    train_text = train_path.read_text(encoding="utf-8")
    heldout_text = heldout_path.read_text(encoding="utf-8")
    if manifest.get("splitBy") != "template":
        raise DatasetError("manifest splitBy must be template")
    if sha256_text(train_text) != manifest.get("sha256", {}).get("train"):
        raise DatasetError("train.jsonl sha256 does not match manifest")
    if sha256_text(heldout_text) != manifest.get("sha256", {}).get("heldout"):
        raise DatasetError("heldout.jsonl sha256 does not match manifest")
    train_rows = read_jsonl(train_path)
    heldout_rows = read_jsonl(heldout_path)
    if len(train_rows) < 300:
        raise DatasetError(f"need at least 300 train cases, got {len(train_rows)}")
    if len(heldout_rows) < 100:
        raise DatasetError(f"need at least 100 held-out cases, got {len(heldout_rows)}")
    if manifest.get("counts", {}).get("train") != len(train_rows) or manifest.get("counts", {}).get("heldout") != len(heldout_rows):
        raise DatasetError("manifest counts do not match JSONL line counts")
    train_templates = set(manifest.get("templates", {}).get("train", []))
    heldout_templates = set(manifest.get("templates", {}).get("heldout", []))
    if not train_templates or not heldout_templates:
        raise DatasetError("manifest must list train and held-out templates")
    if train_templates & heldout_templates:
        raise DatasetError(f"template leakage: {sorted(train_templates & heldout_templates)} in both splits")
    train_meta = manifest["cases"]["train"]
    heldout_meta = manifest["cases"]["heldout"]
    if len(train_meta) != len(train_rows) or len(heldout_meta) != len(heldout_rows):
        raise DatasetError("manifest per-line metadata length mismatch")
    seen_inputs: set[str] = set()
    train_meta_templates: set[str] = set()
    heldout_meta_templates: set[str] = set()
    anchors = {str(value) for value in manifest.get("sourceFixtures", {}).get("anchors", {}).values()}
    for split, rows, meta, allowed in (
        ("train", train_rows, train_meta, train_templates),
        ("heldout", heldout_rows, heldout_meta, heldout_templates),
    ):
        for index, (row, case) in enumerate(zip(rows, meta)):
            where = f"{split}:{index + 1}"
            messages = validate_messages(row, where)
            user_input = messages[-2]["content"]
            if user_input in seen_inputs:
                raise DatasetError(f"{where}: duplicate user input across splits")
            seen_inputs.add(user_input)
            template = case.get("template")
            if template not in allowed:
                raise DatasetError(f"{where}: template {template!r} is not in the {split} template list")
            if split == "train":
                train_meta_templates.add(template)
            else:
                heldout_meta_templates.add(template)
            target = json.loads(messages[-1]["content"])
            if not isinstance(target, dict) or set(target.keys()) != {"tool", "arguments"}:
                raise DatasetError(f"{where}: assistant target must have tool and arguments")
            if case.get("expectedTool") != target.get("tool"):
                raise DatasetError(f"{where}: manifest expectedTool disagrees with assistant target")
            if not arguments_valid(target.get("tool"), target.get("arguments")):
                raise DatasetError(f"{where}: assistant target has invalid arguments")
            scored = score_reply(target.get("tool"), case.get("argsMatch"), messages[-1]["content"])
            if not scored["ok"]:
                raise DatasetError(f"{where}: assistant target fails the rule scorer")
    if train_meta_templates & heldout_meta_templates:
        raise DatasetError(f"template leakage in cases: {sorted(train_meta_templates & heldout_meta_templates)}")
    if not train_meta_templates <= train_templates or not heldout_meta_templates <= heldout_templates:
        raise DatasetError("case templates are inconsistent with the manifest template lists")

    handwritten_path = data_dir / "handwritten.jsonl"
    if not handwritten_path.exists() or "handwritten" not in manifest:
        raise DatasetError("handwritten.jsonl / manifest.handwritten is required as the second held-out set")
    handwritten_text = handwritten_path.read_text(encoding="utf-8")
    handwritten_section = manifest["handwritten"]
    if sha256_text(handwritten_text) != handwritten_section.get("sha256") or sha256_text(handwritten_text) != manifest.get("sha256", {}).get("handwritten"):
        raise DatasetError("handwritten.jsonl sha256 does not match manifest")
    handwritten_rows = read_jsonl(handwritten_path)
    handwritten_meta = handwritten_section.get("cases", [])
    if len(handwritten_rows) < 40:
        raise DatasetError(f"need at least 40 hand-written held-out cases, got {len(handwritten_rows)}")
    if manifest.get("counts", {}).get("handwritten") != len(handwritten_rows) or len(handwritten_meta) != len(handwritten_rows):
        raise DatasetError("handwritten count/metadata mismatch")
    categories = set(handwritten_section.get("categories", []))
    seen_categories: set[str] = set()
    for index, (row, case) in enumerate(zip(handwritten_rows, handwritten_meta)):
        where = f"handwritten:{index + 1}"
        messages = validate_prompt_messages(row, where)
        user_input = messages[-1]["content"]
        if user_input in anchors:
            raise DatasetError(f"{where}: hand-written held-out input is a training anchor")
        if user_input in seen_inputs:
            raise DatasetError(f"{where}: duplicate user input across splits")
        seen_inputs.add(user_input)
        category = case.get("category")
        if category not in categories:
            raise DatasetError(f"{where}: category {category!r} is not in the handwritten category list")
        seen_categories.add(category)
        expected_tool = case.get("expectedTool")
        if expected_tool is not None and expected_tool not in TOOL_NAMES:
            raise DatasetError(f"{where}: manifest expectedTool is not one of the six offered tools")
        args_match = case.get("argsMatch")
        if args_match is not None:
            if not isinstance(args_match, dict) or set(args_match.keys()) != {str(expected_tool)}:
                raise DatasetError(f"{where}: manifest argsMatch must target the expected tool only")
    if seen_categories != categories:
        raise DatasetError("handwritten categories are inconsistent with the metadata")
    return {
        "ok": True,
        "trainCount": len(train_rows),
        "heldoutCount": len(heldout_rows),
        "handwrittenCount": len(handwritten_rows),
        "trainTemplates": sorted(train_templates),
        "heldoutTemplates": sorted(heldout_templates),
        "handwrittenCategories": sorted(categories),
        "manifestSha256": sha256_text(manifest_path.read_text(encoding="utf-8")),
    }


def score_block(base: dict[str, Any], tuned: dict[str, Any], description: str) -> dict[str, Any]:
    delta = round(tuned["score"] - base["score"], 4)
    return {
        "set": description,
        "n": base["n"],
        "base": base,
        "tuned": tuned,
        "delta": delta,
        "outcome": "improved" if delta > 0 else ("worse" if delta < 0 else "unchanged"),
    }


def build_model_card(metrics: dict[str, Any]) -> str:
    model = metrics["model"]
    training = metrics["training"]
    hardware = metrics["hardware"]
    headline = metrics["headline"]
    template = metrics["templateHeldout"]
    dataset = metrics["dataset"]
    tool_base = headline["base"].get("toolCases") or {"n": 0, "passed": 0, "score": 0.0, "ci95": None}
    tool_tuned = headline["tuned"].get("toolCases") or {"n": 0, "passed": 0, "score": 0.0, "ci95": None}
    notool_base = headline["base"].get("noToolCases") or {"n": 0, "passed": 0, "score": 0.0, "ci95": None}
    notool_tuned = headline["tuned"].get("noToolCases") or {"n": 0, "passed": 0, "score": 0.0, "ci95": None}
    baseline = headline["base"].get("alwaysNullBaseline") or {"n": 0, "passed": 0, "score": 0.0, "ci95": None}

    def ci_text(entry: dict[str, Any]) -> str:
        ci = entry.get("ci95")
        return "n/a" if not ci else f"[{ci[0] * 100:.1f}%, {ci[1] * 100:.1f}%]"

    lines = [
        f"# Model card: {metrics['experiment']}",
        "",
        f"LoRA adapter for `{model['id']}` (base licence: {model['license']}; {model.get('parameters', '0.5B')} parameters), fine-tuned with TRL SFT + PEFT on the synthetic Bob tool-selection export from `tools/training-export/synthetic/`.",
        "",
        "**No real user data was exported, read or used.** Every training and evaluation case is synthetic and generated from `apps/ai/evals/data/tools.json`.",
        "",
        "## Headline result (hand-written held-out set, rule scorer, greedy decoding)",
        "",
        f"Set: {headline['set']} (n={headline['n']}; {headline['base'].get('noToolCount', 0)} cases expect no tool).",
        "",
        "| Model | Score | 95% CI | Passed / n |",
        "| --- | --- | --- | --- |",
        f"| Base | {headline['base']['score'] * 100:.1f}% | [{headline['base']['ci95'][0] * 100:.1f}%, {headline['base']['ci95'][1] * 100:.1f}%] | {headline['base']['passed']} / {headline['base']['n']} |",
        f"| + LoRA | {headline['tuned']['score'] * 100:.1f}% | [{headline['tuned']['ci95'][0] * 100:.1f}%, {headline['tuned']['ci95'][1] * 100:.1f}%] | {headline['tuned']['passed']} / {headline['tuned']['n']} |",
        f"| Always answer null baseline | {baseline['score'] * 100:.1f}% | {ci_text(baseline)} | {headline['base'].get('noToolCount', 0)} / {headline['n']} |",
        f"| Delta | {headline['delta'] * 100:+.1f} percentage points | | |",
        "",
        f"Outcome: **{headline['outcome']}**." + (" Tuning did not help on the headline held-out set." if headline["delta"] <= 0 else ""),
        f"Plain reading: the tuned score ({headline['tuned']['score'] * 100:.1f}%) does not clearly beat the always-null baseline ({baseline['score'] * 100:.1f}%): their 95% confidence intervals overlap and the point difference is {(headline['tuned']['score'] - baseline['score']) * 100:+.1f} percentage points.",
        "",
        "### Accuracy on tool-expected cases",
        "",
        f"Set: the {tool_base['n']} hand-written cases where a tool is expected (always-null baseline scores 0% here).",
        "",
        "| Model | Score | 95% CI | Passed / n |",
        "| --- | --- | --- | --- |",
        f"| Base | {tool_base['score'] * 100:.1f}% | {ci_text(tool_base)} | {tool_base['passed']} / {tool_base['n']} |",
        f"| + LoRA | {tool_tuned['score'] * 100:.1f}% | {ci_text(tool_tuned)} | {tool_tuned['passed']} / {tool_tuned['n']} |",
        "",
        "### Accuracy on no-tool cases",
        "",
        f"Set: the {notool_base['n']} hand-written cases where no tool is expected (always-null baseline scores 100% here).",
        "",
        "| Model | Score | 95% CI | Passed / n |",
        "| --- | --- | --- | --- |",
        f"| Base | {notool_base['score'] * 100:.1f}% | {ci_text(notool_base)} | {notool_base['passed']} / {notool_base['n']} |",
        f"| + LoRA | {notool_tuned['score'] * 100:.1f}% | {ci_text(notool_tuned)} | {notool_tuned['passed']} / {notool_tuned['n']} |",
        "",
        "### Hand-written held-out scores per category (all 63 cases)",
        "",
        "| Category | Base | Tuned | n |",
        "| --- | --- | --- | --- |",
    ]
    for name, base_score in headline["base"].get("byCategory", {}).items():
        tuned_score = headline["tuned"].get("byCategory", {}).get(name, {})
        lines.append(
            f"| {name} | {base_score['score'] * 100:.1f}% ({base_score['passed']}/{base_score['n']}) | "
            f"{tuned_score.get('score', 0.0) * 100:.1f}% ({tuned_score.get('passed', 0)}/{tuned_score.get('n', 0)}) | {base_score['n']} |"
        )
    lines += [
        "",
        "## Second held-out set (template-disjoint synthetic cases)",
        "",
        f"Set: {template['set']} (n={template['n']}; {len(template['base'].get('byTemplate', {}))} unseen templates). This set is secondary because its cases come from only {len(template['base'].get('byTemplate', {}))} kinds of question, so the interval describes {template['n']} cases from {len(template['base'].get('byTemplate', {}))} templates, not {template['n']} independent scenarios.",
        "",
        "| Model | Score | 95% CI | Passed / n |",
        "| --- | --- | --- | --- |",
        f"| Base | {template['base']['score'] * 100:.1f}% | [{template['base']['ci95'][0] * 100:.1f}%, {template['base']['ci95'][1] * 100:.1f}%] | {template['base']['passed']} / {template['base']['n']} |",
        f"| + LoRA | {template['tuned']['score'] * 100:.1f}% | [{template['tuned']['ci95'][0] * 100:.1f}%, {template['tuned']['ci95'][1] * 100:.1f}%] | {template['tuned']['passed']} / {template['tuned']['n']} |",
        f"| Delta | {template['delta'] * 100:+.1f} percentage points | | |",
        "",
        "### Template-held-out scores per template",
        "",
        "| Template | Base | Tuned | n |",
        "| --- | --- | --- | --- |",
    ]
    for name, base_score in template["base"].get("byTemplate", {}).items():
        tuned_score = template["tuned"].get("byTemplate", {}).get(name, {})
        lines.append(
            f"| {name} | {base_score['score'] * 100:.1f}% ({base_score['passed']}/{base_score['n']}) | "
            f"{tuned_score.get('score', 0.0) * 100:.1f}% ({tuned_score.get('passed', 0)}/{tuned_score.get('n', 0)}) | {base_score['n']} |"
        )
    lines += [
        "",
        "### Paired comparison (same headline cases)",
        "",
    ]
    paired = headline.get("pairedTest")
    if paired:
        lines.append(
            f"McNemar exact two-sided p = {paired.get('p_exact_two_sided', 1.0):.4g}: base-only passes {paired.get('base_only', 0)}, "
            f"tuned-only passes {paired.get('tuned_only', 0)} ({paired.get('discordant', 0)} discordant pairs)."
        )
        for key, label in (("toolCases", "tool-expected"), ("noToolCases", "no-tool")):
            sub = paired.get(key)
            if sub:
                lines.append(
                    f"{label}: McNemar exact two-sided p = {sub.get('p_exact_two_sided', 1.0):.4g}; base-only {sub.get('base_only', 0)}, "
                    f"tuned-only {sub.get('tuned_only', 0)} ({sub.get('discordant', 0)} discordant)."
                )
    else:
        lines.append("No paired test recorded for this run.")
    lines += [
        "",
        "The adapter weights are **not committed**. Only this card, the config, code and measured metrics JSON are in the repository; checkpoints and the downloaded base model stay outside the repo.",
        "",
        "## Training",
        "",
        f"- Base model: `{model['id']}` ({model['license']}; licence checked from the Hugging Face model metadata)",
        f"- Training data: `{dataset['train']['file']}` - {dataset['train']['count']} synthetic cases from {len(dataset['train']['templates'])} templates anchored in `tools.json`; `list_reminders` appears only in the held-out sets, never in training",
        f"- Held-out sets: `{dataset['heldout']['file']}` - {dataset['heldout']['count']} template-disjoint cases ({len(dataset['heldout']['templates'])} unseen templates); `{dataset['handwritten']['file']}` - {dataset['handwritten']['count']} prompt-only hand-written eval fixtures for the six offered tools ({len(dataset['handwritten']['categories'])} categories), excluding every training anchor and generated input; their expected tool/args scoring rule lives in `manifest.json` and they are never used for training",
        f"- Leakage check: {dataset['leakageCheck']}",
        f"- LoRA: r={training['lora']['r']}, alpha={training['lora']['alpha']}, dropout={training['lora']['dropout']}, target modules={', '.join(training['lora']['targetModules'])}",
        f"- Optimisation: epochs={training['epochs']}, batch={training['perDeviceBatchSize']}, grad accumulation={training['gradientAccumulationSteps']}, lr={training['learningRate']}, max sequence length={training['maxSeqLength']}, seed={training['seed']}",
        f"- Training time: {training['trainSeconds']:.1f} s ({training['optimizerSteps']} optimizer steps), training loss={training.get('trainLoss')}",
        f"- Hardware: {hardware['cpu']}; {hardware.get('logicalProcessors', '?')} logical processors; {hardware.get('memoryGiB', '?')} GiB RAM; CPU-only (GPU: {hardware.get('gpu')})",
        f"- Versions: Python {hardware.get('python')}, torch {hardware.get('torch')}, transformers {hardware.get('transformers')}, trl {hardware.get('trl')}, peft {hardware.get('peft')}, datasets {hardware.get('datasets')}",
        "",
        "## Evaluation",
        "",
        f"- Scorer: {metrics['scorer']}",
        f"- Decoding: greedy (`do_sample=false`), max new tokens {metrics['decoding']['maxNewTokens']}, same prompt template and scorer before and after tuning",
        f"- Metrics source: `{metrics['metricsFile']}`",
        "",
        "## Intended use and limits",
        "",
        "- Narrow synthetic task only: choosing one tool from six Bob tools and emitting a valid JSON call. It is not a general chat or instruction-following model.",
        "- Trained only on synthetic template-generated cases; the headline held-out set is hand-written eval fixtures excluded from anchors and generated inputs, and the template held-out set has unseen scenario templates.",
        "- Confidence intervals are Wilson 95% intervals on each fixed held-out set; the template set has only 4 templates so its score is reported per template.",
        "- Base model licence: Apache-2.0. Adapter weights would inherit the base model's licence; they are not distributed here.",
        "",
    ]
    return "\n".join(lines)
