"""Contract tests for WOSAI text and prompt nodes."""

from __future__ import annotations

import json
import unittest

from nodes.prompt_batch import WOSAI_PromptBatch
from nodes.prompt_template import WOSAI_PromptTemplate
from nodes.split_lines import WOSAI_SplitLines
from nodes.text_box import WOSAI_TextBox
from nodes.text_list import WOSAI_TextList
from wosai_core.text_tools import (
    normalize_text_items,
    parse_prompts_json,
    render_template,
    select_prompt,
    split_lines,
    stable_digest,
    unwrap_list_input,
)


class TextToolsTests(unittest.TestCase):
    def test_unwrap_list_input_handles_list_wrapped_and_scalar_values(self):
        self.assertEqual(unwrap_list_input(["abc"]), "abc")
        self.assertEqual(unwrap_list_input([1], 0), 1)
        self.assertEqual(unwrap_list_input([], "[]"), "[]")
        self.assertEqual(unwrap_list_input(None, 0), 0)
        self.assertEqual(unwrap_list_input("raw"), "raw")

    def test_normalize_items_flattens_and_bounds(self):
        self.assertEqual(normalize_text_items(None), [])
        self.assertEqual(normalize_text_items("a"), ["a"])
        self.assertEqual(normalize_text_items(["a", None, 3]), ["a", "3"])
        self.assertEqual(len(normalize_text_items(["x"] * 1000, limit=10)), 10)

    def test_split_lines_handles_html_br_and_escaped_newlines(self):
        self.assertEqual(split_lines("a<br/>b\n\nc"), ["a", "b", "c"])
        self.assertEqual(split_lines("a\\nb\\r\\nc"), ["a", "b", "c"])
        self.assertEqual(
            split_lines("  a  \n\n  b ", ignore_empty=False, trim=False),
            ["  a  ", "", "  b "],
        )
        self.assertFalse(split_lines("a\\nb", split_escaped_newline=False) == ["a", "b"])

    def test_template_resolves_slots_and_nested_slots(self):
        self.assertEqual(render_template("@1 and @2", ("cat", "dog")), "cat and dog")
        self.assertEqual(render_template("A @1", ("B @2", "C")), "A B C")
        self.assertEqual(render_template("@9", ("x",)), "@9")
        self.assertEqual(render_template("@1", ("@1",)), "@1")
        self.assertTrue(len(render_template("@1", ("x" * 100000,))) <= 65536)

    def test_template_output_and_recursive_expansion_are_bounded(self):
        # Each level multiplies by 8; unbounded recursion would allocate billions
        # of characters before the depth limit stops it.
        expansion = render_template("@1", ("@1" * 8,))
        self.assertLessEqual(len(expansion), 65536)
        self.assertEqual(expansion[:2], "@1")
        long_literal = render_template("a" * 70000, ())
        self.assertEqual(len(long_literal), 65536)

    def test_select_prompt_clamps_and_rejects_empty(self):
        self.assertEqual(select_prompt(["a", "b"], 99), ("b", 1, 2))
        self.assertEqual(select_prompt(["a", "b"], -5), ("a", 0, 2))
        with self.assertRaises(ValueError):
            select_prompt([], 0)

    def test_parse_prompts_json_rejects_bad_payloads(self):
        self.assertEqual(parse_prompts_json("[]"), [])
        self.assertEqual(parse_prompts_json(json.dumps(["a", 2])), ["a", "2"])
        with self.assertRaises(ValueError):
            parse_prompts_json("{bad")
        with self.assertRaises(ValueError):
            parse_prompts_json('{"a": 1}')

    def test_stable_digest_changes_with_content(self):
        self.assertEqual(stable_digest("a", 1), stable_digest("a", 1))
        self.assertNotEqual(stable_digest("a", 1), stable_digest("b", 1))


class TextNodeTests(unittest.TestCase):
    def test_text_box_output_and_cache(self):
        self.assertEqual(WOSAI_TextBox().output_text("hello"), ("hello",))
        self.assertNotEqual(WOSAI_TextBox.IS_CHANGED("a"), WOSAI_TextBox.IS_CHANGED("b"))

    def test_text_list_keeps_order_and_flattens(self):
        node = WOSAI_TextList()
        self.assertEqual(node.build("a", ["b", "c"], None, "d"), (["a", "b", "c", "d"],))
        # INPUT_IS_LIST: linked inputs arrive as lists; empty input keeps one slot.
        self.assertEqual(node.build(["a"], ["b", "c"], None, ["d"]), (["a", "b", "c", "d"],))
        self.assertEqual(node.build(), ([""],))

    def test_split_lines_node_flags(self):
        node = WOSAI_SplitLines()
        self.assertEqual(node.split("a<br>b\\nc\n\nd"), (["a", "b\\nc", "d"],))
        self.assertEqual(node.split("a\\nb\\nc"), (["a", "b", "c"],))
        self.assertEqual(
            node.split("a\n\nb", ignore_empty=False, trim=False),
            (["a", "", "b"],),
        )
        self.assertEqual(node.split("   \n\n"), ([""],))
        self.assertEqual(node.OUTPUT_IS_LIST, (True,))
        self.assertEqual(WOSAI_TextList.OUTPUT_IS_LIST, (True,))
        self.assertTrue(WOSAI_TextList.INPUT_IS_LIST)
        self.assertTrue(WOSAI_PromptBatch.INPUT_IS_LIST)

    def test_prompt_template_node(self):
        node = WOSAI_PromptTemplate()
        self.assertEqual(
            node.replace_text("shoot @1, @2", "a cat", "cinematic"),
            ("shoot a cat, cinematic",),
        )

    def test_prompt_batch_index_and_validation(self):
        node = WOSAI_PromptBatch()
        first = node.get_prompt(json.dumps(["one", "two", "three"]), 1)
        self.assertEqual(first["result"], ("two", 1, 3))
        self.assertEqual(
            first["ui"]["wosai_prompt_batch"][0],
            {"index": 1, "total": 3, "prompt": "two"},
        )
        self.assertEqual(node.get_prompt("[]", 0, prompts=["x", "y"])["result"], ("x", 0, 2))
        self.assertTrue(WOSAI_PromptBatch.VALIDATE_INPUTS("[]", 0))
        self.assertTrue(WOSAI_PromptBatch.VALIDATE_INPUTS("[]", 0, prompts=""))
        self.assertIsInstance(WOSAI_PromptBatch.VALIDATE_INPUTS("{bad", 0), str)
        with self.assertRaises(ValueError):
            node.get_prompt("[]", 0)

    def test_prompt_batch_unwraps_list_inputs(self):
        node = WOSAI_PromptBatch()
        wrapped = node.get_prompt([json.dumps(["one", "two"])], [1], [False])
        self.assertEqual(wrapped["result"], ("two", 1, 2))
        linked = node.get_prompt(["[]"], [0], [False], prompts=["x", "y"])
        self.assertEqual(linked["result"], ("x", 0, 2))
        self.assertTrue(WOSAI_PromptBatch.VALIDATE_INPUTS(["[]"], [0]))
        self.assertIsInstance(WOSAI_PromptBatch.VALIDATE_INPUTS(["{bad"], [0]), str)
        self.assertIsInstance(WOSAI_PromptBatch.VALIDATE_INPUTS(["[]"], [-1]), str)
        digest = WOSAI_PromptBatch.IS_CHANGED(["[]"], [0], [False], (None,))
        self.assertEqual(digest, WOSAI_PromptBatch.IS_CHANGED(["[]"], [0], [False], (None,)))

    def test_all_new_nodes_declared(self):
        for cls in (WOSAI_TextBox, WOSAI_TextList, WOSAI_SplitLines,
                    WOSAI_PromptTemplate, WOSAI_PromptBatch):
            self.assertIn("required", cls.INPUT_TYPES())
            self.assertTrue(cls.DESCRIPTION)


if __name__ == "__main__":
    unittest.main()
