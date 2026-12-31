"""Tests for WOSAI batch prompt and batch enhanced settings nodes."""

from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

from wosai_core.batch_prompt import (
    MAX_INTERVAL_SECONDS,
    MAX_PROMPTS,
    MAX_PROMPT_LENGTH,
    SCOPE_CURRENT_LINE,
    SCOPE_FULL_WORKFLOW,
    SETTINGS_TYPE,
    build_settings,
    normalize_index,
    normalize_scope,
    parse_batch_prompts,
    parse_prompts_json,
    prompt_signature,
    resolve_prompts,
)

ROOT = Path(__file__).resolve().parents[1]


def load_node_module(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "nodes" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


prompt_module = load_node_module("batch_prompt")
settings_module = load_node_module("batch_enhanced_settings")
PromptNode = prompt_module.WOSAI_BatchPrompt
SettingsNode = settings_module.WOSAI_BatchEnhancedSettings


class ParseBatchPromptsTests(unittest.TestCase):
    def test_plain_lines_and_bullets(self):
        self.assertEqual(parse_batch_prompts("a\nb\n\n c "), ["a", "b", "c"])
        self.assertEqual(
            parse_batch_prompts("- a\n- b\n* c\n• d"),
            ["a", "b", "c", "d"],
        )

    def test_numbered_lists_are_cleaned(self):
        self.assertEqual(
            parse_batch_prompts("1. one\n2) two\n3、three\n一、yi\n二）er"),
            ["one", "two", "three", "yi", "er"],
        )
        self.assertEqual(parse_batch_prompts("1.a\n2.b"), ["a", "b"])
        self.assertEqual(parse_batch_prompts("1.   "), [])

    def test_separator_blocks_keep_inner_lines(self):
        self.assertEqual(parse_batch_prompts("a\n---\nb\n---\nc"), ["a", "b", "c"])
        self.assertEqual(parse_batch_prompts("1. a\n---\n2. b"), ["1. a", "2. b"])

    def test_fenced_blocks(self):
        self.assertEqual(parse_batch_prompts("```\na\nb\n```"), ["a", "b"])
        self.assertEqual(parse_batch_prompts("```json\n[\"j1\", \"j2\"]\n```"), ["j1", "j2"])
        self.assertEqual(parse_batch_prompts("```text\n1. a\n2. b\n```"), ["a", "b"])

    def test_json_arrays_and_objects(self):
        self.assertEqual(parse_batch_prompts('["a", " b ", ""]'), ["a", "b"])
        self.assertEqual(parse_batch_prompts("[1, 2, null]"), ["1", "2"])
        self.assertEqual(
            parse_batch_prompts('[{"prompt":"p"},{"text":"t"},{"content":"c"},{"x":1}]'),
            ["p", "t", "c"],
        )
        self.assertEqual(parse_batch_prompts('{"prompts":["x",{"prompt":"y"}]}'), ["x", "y"])
        self.assertEqual(parse_batch_prompts('{"items":"single"}'), ["single"])
        self.assertEqual(parse_batch_prompts('{"other":[1,2]}'), ["1", "2"])
        self.assertEqual(parse_batch_prompts('{"prompts":"oops"}'), ["oops"])
        # 空数组回退为整段文本
        self.assertEqual(parse_batch_prompts('{"prompts":[]}'), ['{"prompts":[]}'])

    def test_empty_and_invalid_json_fall_back(self):
        self.assertEqual(parse_batch_prompts(None), [])
        self.assertEqual(parse_batch_prompts("   "), [])
        self.assertEqual(parse_batch_prompts("[bad json]"), ["[bad json]"])
        self.assertEqual(parse_batch_prompts("  - x  "), ["x"])

    def test_limits_are_enforced(self):
        many = "\n".join(f"p{index}" for index in range(MAX_PROMPTS + 20))
        parsed = parse_batch_prompts(many)
        self.assertEqual(len(parsed), MAX_PROMPTS)
        long_text = "x" * (MAX_PROMPT_LENGTH + 30)
        self.assertEqual(len(parse_batch_prompts(long_text)[0]), MAX_PROMPT_LENGTH)


class ParsePromptsJsonTests(unittest.TestCase):
    def test_strict_forms(self):
        self.assertEqual(parse_prompts_json("[]"), [])
        self.assertEqual(parse_prompts_json('[" a ", "", "b"]'), ["a", "b"])
        self.assertEqual(parse_prompts_json('{"prompts":["x",""]}'), ["x"])
        self.assertEqual(parse_prompts_json('{"prompts":"x"}'), ["x"])
        self.assertEqual(parse_prompts_json('"just string"'), ["just string"])
        self.assertEqual(parse_prompts_json('["' + "y" * (MAX_PROMPT_LENGTH + 5) + '"]')[0].__len__(), MAX_PROMPT_LENGTH)

    def test_unknown_or_empty_dict_values(self):
        for raw in ('{"prompts":[]}', '{"data":[]}', '{"other":[1,2]}', '{"a":1}', "null", "123"):
            self.assertEqual(parse_prompts_json(raw), [], raw)

    def test_invalid_json_raises(self):
        with self.assertRaises(ValueError):
            parse_prompts_json("bad")

    def test_resolve_priority(self):
        self.assertEqual(resolve_prompts('["local"]', "up1\nup2"), ["up1", "up2"])
        self.assertEqual(resolve_prompts('["local"]', "  "), ["local"])
        self.assertEqual(resolve_prompts('["local"]', None), ["local"])
        self.assertEqual(resolve_prompts('["local"]', "---\na\n---\nb"), ["a", "b"])


class PromptNodeTests(unittest.TestCase):
    def setUp(self):
        self.node = PromptNode()

    def test_schema_matches_contract(self):
        schema = PromptNode.INPUT_TYPES()
        required = schema["required"]
        self.assertEqual(required["prompts_json"][0], "STRING")
        self.assertTrue(required["prompts_json"][1]["hidden"])
        self.assertEqual(required["index"][1]["default"], 0)
        self.assertEqual(required["max_tasks"][1]["default"], 100)
        self.assertEqual(schema["optional"]["enhanced_settings"][0], SETTINGS_TYPE)
        self.assertTrue(schema["optional"]["enhanced_settings"][1]["forceInput"])
        self.assertTrue(schema["optional"]["prompts"][1]["forceInput"])
        self.assertEqual(PromptNode.RETURN_TYPES, ("STRING", "STRING"))
        self.assertEqual(PromptNode.RETURN_NAMES, ("prompt", "index_label"))
        self.assertEqual(set(prompt_module.NODE_CLASS_MAPPINGS), {"WOSAI_BatchPrompt"})
        self.assertEqual(PromptNode.CATEGORY, "🟠 WOSAI Studio / 提示词")

    def test_select_and_clamp_index(self):
        data = '["alpha","beta","gamma"]'
        self.assertEqual(self.node.get_prompt(prompts_json=data, index=0), ("alpha", "1"))
        self.assertEqual(self.node.get_prompt(prompts_json=data, index=1), ("beta", "2"))
        self.assertEqual(self.node.get_prompt(prompts_json=data, index=99), ("gamma", "3"))
        self.assertEqual(self.node.get_prompt(prompts_json=data, index=-3), ("alpha", "1"))
        self.assertEqual(self.node.get_prompt(prompts_json=data, index="2"), ("gamma", "3"))

    def test_upstream_prompts_override(self):
        result = self.node.get_prompt(
            prompts_json='["local"]',
            index=1,
            prompts="1. first\n2. second",
            enhanced_settings={"execution_scope": SCOPE_FULL_WORKFLOW},
        )
        self.assertEqual(result, ("second", "2"))
        # 空白上游回落本地列表
        self.assertEqual(
            self.node.get_prompt(prompts_json='["local"]', index=0, prompts="   "),
            ("local", "1"),
        )

    def test_empty_or_invalid_raises_readable_error(self):
        with self.assertRaisesRegex(ValueError, "empty"):
            self.node.get_prompt(prompts_json="[]", index=0)
        with self.assertRaisesRegex(ValueError, "not valid JSON"):
            self.node.get_prompt(prompts_json="bad", index=0)
        with self.assertRaisesRegex(ValueError, "empty"):
            self.node.get_prompt(prompts_json='{"a":1}', index=0)

    def test_validate_inputs(self):
        validate = PromptNode.VALIDATE_INPUTS
        self.assertIs(validate(prompts_json='["a"]', index=0), True)
        self.assertIn("not valid JSON", validate(prompts_json="bad", index=0))
        self.assertIn("empty", validate(prompts_json="[]", index=0))
        self.assertIn("empty", validate(prompts_json='[""]', index=0))
        self.assertIn("index", validate(prompts_json='["a"]', index=-1))
        self.assertIn("index", validate(prompts_json='["a"]', index="x"))
        self.assertIn("index", validate(prompts_json='["a"]', index=float("inf")))
        self.assertIn("max_tasks", validate(prompts_json='["a"]', index=0, max_tasks=float("inf")))
        self.assertIn("max_tasks", validate(prompts_json='["a"]', index=0, max_tasks=0))
        self.assertIn("max_tasks", validate(prompts_json='["a"]', index=0, max_tasks=10001))
        # 连接了上游 prompts 时跳过 prompts_json 校验
        self.assertIs(validate(prompts_json="bad", index=0, prompts="up"), True)
        self.assertIs(validate(prompts_json="[]", index=0, prompts="up"), True)

    def test_is_changed_depends_on_prompt_inputs(self):
        base = dict(prompts_json='["a"]', index=0, max_tasks=100)
        first = PromptNode.IS_CHANGED(**base)
        self.assertEqual(first, PromptNode.IS_CHANGED(**base))
        self.assertNotEqual(first, PromptNode.IS_CHANGED(**{**base, "index": 1}))
        self.assertNotEqual(first, PromptNode.IS_CHANGED(**{**base, "prompts_json": '["b"]'}))
        self.assertNotEqual(first, PromptNode.IS_CHANGED(**{**base, "prompts": "up"}))
        # 仅最大任务数变化不触发重新执行
        self.assertEqual(first, PromptNode.IS_CHANGED(**{**base, "max_tasks": 5}))
        self.assertEqual(first, prompt_signature('["a"]', 0, None))

    def test_normalize_index_edge_cases(self):
        self.assertEqual(normalize_index(0, 0), 0)
        self.assertEqual(normalize_index(None, 3), 0)
        self.assertEqual(normalize_index(float("nan"), 3), 0)
        self.assertEqual(normalize_index(float("inf"), 3), 0)
        self.assertEqual(normalize_index(5, 3), 2)


class SettingsNodeTests(unittest.TestCase):
    def setUp(self):
        self.node = SettingsNode()

    def test_schema_matches_contract(self):
        schema = SettingsNode.INPUT_TYPES()["required"]
        self.assertEqual(schema["interval_seconds"][1]["default"], 0.0)
        self.assertEqual(schema["start_number"][1]["default"], 1)
        self.assertIs(schema["random_order"][1]["default"], False)
        self.assertEqual(
            schema["execution_scope"][0],
            [SCOPE_CURRENT_LINE, SCOPE_FULL_WORKFLOW],
        )
        self.assertEqual(SettingsNode.RETURN_TYPES, (SETTINGS_TYPE,))
        self.assertEqual(SettingsNode.RETURN_NAMES, ("settings",))
        self.assertEqual(
            set(settings_module.NODE_CLASS_MAPPINGS),
            {"WOSAI_BatchEnhancedSettings"},
        )

    def test_build_settings_defaults_and_values(self):
        defaults = self.node.build_settings()
        self.assertEqual(defaults, ({
            "type": SETTINGS_TYPE,
            "interval_seconds": 0.0,
            "start_number": 1,
            "random_order": False,
            "execution_scope": SCOPE_CURRENT_LINE,
        },))
        built = self.node.build_settings(
            interval_seconds=2.5,
            start_number=3,
            random_order=True,
            execution_scope=SCOPE_FULL_WORKFLOW,
        )[0]
        self.assertEqual(built["interval_seconds"], 2.5)
        self.assertEqual(built["start_number"], 3)
        self.assertIs(built["random_order"], True)
        self.assertEqual(built["execution_scope"], SCOPE_FULL_WORKFLOW)

    def test_build_settings_sanitizes_bad_values(self):
        built = self.node.build_settings(
            interval_seconds=-5,
            start_number=0,
            random_order="false",
            execution_scope="weird",
        )[0]
        self.assertEqual(built["interval_seconds"], 0.0)
        self.assertEqual(built["start_number"], 1)
        self.assertIs(built["random_order"], False)
        self.assertEqual(built["execution_scope"], SCOPE_CURRENT_LINE)
        built = self.node.build_settings(
            interval_seconds=float("nan"),
            start_number=float("inf"),
            random_order="true",
            execution_scope="执行整个工作流",
        )[0]
        self.assertEqual(built["interval_seconds"], 0.0)
        self.assertEqual(built["start_number"], 1)
        self.assertIs(built["random_order"], True)
        self.assertEqual(built["execution_scope"], SCOPE_FULL_WORKFLOW)
        capped = build_settings(interval_seconds=10**9, start_number=10**9)
        self.assertEqual(capped["interval_seconds"], MAX_INTERVAL_SECONDS)
        self.assertEqual(capped["start_number"], 100000)

    def test_scope_aliases(self):
        self.assertEqual(normalize_scope("只执行当前线"), SCOPE_CURRENT_LINE)
        self.assertEqual(normalize_scope("执行整个工作流"), SCOPE_FULL_WORKFLOW)
        self.assertEqual(normalize_scope("full_workflow"), SCOPE_FULL_WORKFLOW)
        self.assertEqual(normalize_scope(""), SCOPE_CURRENT_LINE)

    def test_validate_inputs(self):
        validate = SettingsNode.VALIDATE_INPUTS
        self.assertIs(validate(), True)
        self.assertIs(validate(execution_scope="执行整个工作流"), True)
        self.assertIn("interval_seconds", validate(interval_seconds=-1))
        self.assertIn("interval_seconds", validate(interval_seconds=float("nan")))
        self.assertIn("start_number", validate(start_number=0))
        self.assertIn("start_number", validate(start_number="x"))
        self.assertIn("start_number", validate(start_number=float("inf")))
        self.assertIn("execution_scope", validate(execution_scope="bad"))


if __name__ == "__main__":
    unittest.main()
