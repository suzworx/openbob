"""Fast tests for the pure rule scorer and synthetic dataset leakage checks."""
from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from finetune_lib import (
    DatasetError,
    arg_equals,
    args_match_score,
    arguments_valid,
    extract_json_object,
    score_reply,
    sha256_text,
    verify_synthetic_dataset,
    wilson,
)

ROOT = Path(__file__).resolve().parents[2]
SYNTHETIC = ROOT / "tools" / "training-export" / "synthetic"


class RuleScorerTests(unittest.TestCase):
    def test_extracts_first_balanced_json_object(self) -> None:
        self.assertEqual(
            extract_json_object('thinking... {"tool":"remember","arguments":{"content":"a } brace"}} tail'),
            {"tool": "remember", "arguments": {"content": "a } brace"}},
        )
        self.assertIsNone(extract_json_object("not json"))
        self.assertEqual(extract_json_object('```json\n{"tool":null,"arguments":{}}\n```'), {"tool": None, "arguments": {}})

    def test_arguments_valid_per_tool(self) -> None:
        self.assertTrue(arguments_valid("set_timer", {"duration": "PT10M", "label": "tea"}))
        self.assertFalse(arguments_valid("set_timer", {"duration": 0}))
        self.assertTrue(arguments_valid("create_reminder", {"text": "water plants", "repeat": "weekdays", "when": "2026-12-23T09:00:00Z"}))
        self.assertFalse(arguments_valid("create_reminder", {"text": "x", "repeat": "sometimes"}))
        self.assertFalse(arguments_valid("create_reminder", {"text": "x", "every_hours": 13}))
        self.assertTrue(arguments_valid("list_reminders", {}))
        self.assertFalse(arguments_valid("list_reminders", {"scope": "today"}))
        self.assertTrue(arguments_valid("remember", {"content": "I like tea"}))
        self.assertFalse(arguments_valid("remember", {"content": ""}))
        self.assertTrue(arguments_valid("list_tasks", {"status": "completed"}))
        self.assertFalse(arguments_valid("list_tasks", {"status": "maybe"}))
        self.assertTrue(arguments_valid("create_task", {"title": "Buy milk"}))
        self.assertFalse(arguments_valid("create_task", {}))
        self.assertTrue(arguments_valid(None, {}))
        self.assertFalse(arguments_valid(None, {"tool": "x"}))
        self.assertFalse(arguments_valid("unknown_tool", {}))
        self.assertFalse(arguments_valid("set_timer", {"duration": True}))

    def test_args_match_and_reply_scoring(self) -> None:
        self.assertTrue(arg_equals({"anyOf": [90, "PT90S"]}.get("anyOf")[0], 90))
        self.assertTrue(arg_equals("Completed", "completed "))
        self.assertFalse(arg_equals(True, 1))
        self.assertEqual(args_match_score({"set_timer": {"duration": {"anyOf": [600, "PT10M"]}}}, "set_timer", {"duration": "pt10m"}), 1.0)
        self.assertEqual(args_match_score({"set_timer": {"duration": {"anyOf": [600, "PT10M"]}}}, "set_timer", {"duration": 600}), 1.0)
        self.assertEqual(args_match_score({"set_timer": {"duration": {"anyOf": [600, "PT10M"]}}}, "set_timer", {"duration": 300}), 0.0)
        self.assertIsNone(args_match_score(None, "list_tasks", {}))
        target_args = {"set_timer": {"duration": {"anyOf": [600, "PT10M"]}}}
        self.assertTrue(score_reply("set_timer", target_args, '{"tool":"set_timer","arguments":{"duration":600}}')["ok"])
        self.assertTrue(score_reply("set_timer", target_args, 'Sure: {"tool":"set_timer","arguments":{"duration":"PT10M"}}')["ok"])
        self.assertFalse(score_reply("set_timer", target_args, '{"tool":"set_timer","arguments":{"duration":300}}')["ok"])
        self.assertFalse(score_reply("set_timer", target_args, '{"tool":"remember","arguments":{"content":"x"}}')["ok"])
        self.assertFalse(score_reply("set_timer", target_args, '{"tool":"set_timer","arguments":{}}')["ok"])
        self.assertFalse(score_reply("set_timer", target_args, "I would set a timer.")["ok"])
        self.assertTrue(score_reply(None, None, '{"tool":null,"arguments":{}}')["ok"])
        self.assertFalse(score_reply(None, None, '{"tool":"list_tasks","arguments":{}}')["ok"])
        self.assertFalse(score_reply(None, None, "just chatting")["ok"])
        # Multi-arg held-out template needs all listed args, not just one.
        reminder_args = {"create_reminder": {"repeat": "hourly", "every_hours": 3}}
        self.assertFalse(score_reply("create_reminder", reminder_args, '{"tool":"create_reminder","arguments":{"text":"drink water","repeat":"hourly"}}')["ok"])
        self.assertTrue(score_reply("create_reminder", reminder_args, '{"tool":"create_reminder","arguments":{"text":"drink water","repeat":"hourly","every_hours":3}}')["ok"])

    def test_wilson_interval(self) -> None:
        score = wilson(8, 10)
        self.assertEqual(score["n"], 10)
        self.assertEqual(score["score"], 0.8)
        self.assertAlmostEqual(score["ci95"][0], 0.4902, places=3)
        self.assertAlmostEqual(score["ci95"][1], 0.9433, places=3)
        self.assertEqual(wilson(0, 0), {"n": 0, "passed": 0, "score": 0.0, "ci95": None})


class SyntheticDatasetLeakageTests(unittest.TestCase):
    def test_committed_export_passes_shape_hash_score_and_template_leak_checks(self) -> None:
        result = verify_synthetic_dataset(SYNTHETIC)
        self.assertTrue(result["ok"])
        self.assertGreaterEqual(result["trainCount"], 300)
        self.assertGreaterEqual(result["heldoutCount"], 100)
        self.assertGreaterEqual(result["handwrittenCount"], 40)
        self.assertEqual(set(result["trainTemplates"]) & set(result["heldoutTemplates"]), set())
        self.assertGreaterEqual(len(result["handwrittenCategories"]), 3)

    def _copy(self) -> tuple[tempfile.TemporaryDirectory[str], Path]:
        temp = tempfile.TemporaryDirectory()
        target = Path(temp.name) / "synthetic"
        shutil.copytree(SYNTHETIC, target)
        return temp, target

    def test_rejects_a_heldout_template_moved_into_train(self) -> None:
        temp, target = self._copy()
        try:
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            leaked = manifest["templates"]["heldout"][0]
            manifest["templates"]["train"].append(leaked)
            manifest["cases"]["train"][0]["template"] = leaked
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "template leakage"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()

    def test_rejects_duplicate_input_across_splits(self) -> None:
        temp, target = self._copy()
        try:
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            train_lines = (target / "train.jsonl").read_text(encoding="utf-8").splitlines()
            heldout_lines = (target / "heldout.jsonl").read_text(encoding="utf-8").splitlines()
            first_train = json.loads(train_lines[0])
            second_heldout = json.loads(heldout_lines[1])
            second_heldout["messages"][1]["content"] = first_train["messages"][1]["content"]
            heldout_lines[1] = json.dumps(second_heldout)
            heldout_text = "\n".join(heldout_lines) + "\n"
            (target / "heldout.jsonl").write_text(heldout_text, encoding="utf-8")
            manifest["sha256"]["heldout"] = sha256_text(heldout_text)
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "duplicate user input"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()

    def test_rejects_a_handwritten_anchor_or_leaked_template_category(self) -> None:
        temp, target = self._copy()
        try:
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            handwritten_lines = (target / "handwritten.jsonl").read_text(encoding="utf-8").splitlines()
            anchor = next(iter(manifest["sourceFixtures"]["anchors"].values()))
            row = json.loads(handwritten_lines[0])
            row["messages"][-1]["content"] = anchor
            handwritten_lines[0] = json.dumps(row, ensure_ascii=True)
            handwritten_text = "\n".join(handwritten_lines) + "\n"
            (target / "handwritten.jsonl").write_text(handwritten_text, encoding="utf-8")
            manifest["sha256"]["handwritten"] = sha256_text(handwritten_text)
            manifest["handwritten"]["sha256"] = sha256_text(handwritten_text)
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "training anchor"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()
        temp, target = self._copy()
        try:
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            manifest["handwritten"]["cases"][0]["category"] = "not-a-listed-category"
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "category"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()
        temp, target = self._copy()
        try:
            handwritten_lines = (target / "handwritten.jsonl").read_text(encoding="utf-8").splitlines()
            row = json.loads(handwritten_lines[0])
            row["messages"].append({"role": "assistant", "content": '{"tool":null,"arguments":{}}'})
            handwritten_lines[0] = json.dumps(row)
            handwritten_text = "\n".join(handwritten_lines) + "\n"
            (target / "handwritten.jsonl").write_text(handwritten_text, encoding="utf-8")
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            manifest["sha256"]["handwritten"] = sha256_text(handwritten_text)
            manifest["handwritten"]["sha256"] = sha256_text(handwritten_text)
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "prompt-only"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()

    def test_rejects_a_hash_mismatch_or_too_few_cases(self) -> None:
        temp, target = self._copy()
        try:
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            manifest["sha256"]["train"] = "0" * 64
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "sha256"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()
        temp, target = self._copy()
        try:
            manifest = json.loads((target / "manifest.json").read_text(encoding="utf-8"))
            train_lines = (target / "train.jsonl").read_text(encoding="utf-8").splitlines()[:50]
            heldout_lines = (target / "heldout.jsonl").read_text(encoding="utf-8").splitlines()
            train_text = "\n".join(train_lines) + "\n"
            (target / "train.jsonl").write_text(train_text, encoding="utf-8")
            manifest["cases"]["train"] = manifest["cases"]["train"][:50]
            manifest["counts"]["train"] = 50
            manifest["sha256"]["train"] = sha256_text(train_text)
            (target / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            with self.assertRaisesRegex(DatasetError, "at least 300 train"):
                verify_synthetic_dataset(target)
        finally:
            temp.cleanup()


if __name__ == "__main__":
    unittest.main()
