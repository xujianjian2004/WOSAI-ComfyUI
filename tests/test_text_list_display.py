"""Batch text display node: splitting, flattening, limits and payload shape."""

from __future__ import annotations

import unittest

from wosai_core.text_tools import MAX_ITEMS, MAX_TEXT_LEN

from nodes import text_list_display as tld


class FlattenTests(unittest.TestCase):
    def test_flattens_nested_lists_and_skips_none(self):
        self.assertEqual(tld.flatten_strings([["a", "b"], "c", None, ("d",)]), ["a", "b", "c", "d"])
        self.assertEqual(tld.flatten_strings(None), [])
        self.assertEqual(tld.flatten_strings(123), ["123"])

    def test_single_text_is_capped(self):
        long_text = "x" * (MAX_TEXT_LEN + 100)
        self.assertEqual(len(tld.flatten_strings(long_text)[0]), MAX_TEXT_LEN)


class SplitFrameTextTests(unittest.TestCase):
    def test_plain_text_stays_single(self):
        self.assertEqual(tld.split_frame_text("hello"), [(None, "hello")])
        self.assertEqual(tld.split_frame_text(""), [(None, "")])

    def test_qwente_joined_frames_are_split(self):
        joined = (
            "====== 第1帧 ======\n一只猫\n\n"
            "====== 第2帧 ======\n一只狗\n\n"
            "====== 第3帧 ======\n一只鸟"
        )
        self.assertEqual(
            tld.split_frame_text(joined),
            [(1, "一只猫"), (2, "一只狗"), (3, "一只鸟")],
        )

    def test_prefix_before_first_header_is_kept(self):
        joined = "说明\n====== 第1帧 ======\n正文"
        self.assertEqual(tld.split_frame_text(joined), [(None, "说明"), (1, "正文")])


class BuildTextItemsTests(unittest.TestCase):
    def test_filenames_are_mapped_by_index(self):
        joined = "====== 第1帧 ======\na\n====== 第2帧 ======\nb"
        items, truncated = tld.build_text_items([joined], [["1.png", "2.png"]], True)
        self.assertFalse(truncated)
        self.assertEqual([i["index"] for i in items], [0, 1])
        self.assertEqual([i["frame"] for i in items], [1, 2])
        self.assertEqual([i["filename"] for i in items], ["1.png", "2.png"])
        self.assertEqual([i["text"] for i in items], ["a", "b"])

    def test_missing_filenames_fall_back_to_empty(self):
        items, _ = tld.build_text_items(["p1", "p2"], None, True)
        self.assertEqual([i["filename"] for i in items], ["", ""])

    def test_newline_joined_batch_filenames_are_split(self):
        # 批量加载图片的 filenames 输出是多张图换行拼接的单个字符串
        joined = "====== 第1帧 ======\na\n====== 第2帧 ======\nb"
        items, _ = tld.build_text_items([joined], ["one.jpg\ntwo.jpg"], True)
        self.assertEqual([i["filename"] for i in items], ["one.jpg", "two.jpg"])

    def test_newline_filenames_ignore_blank_lines(self):
        self.assertEqual(tld.expand_filenames(["a.jpg\n\n b.jpg \n"]), ["a.jpg", "b.jpg"])
        self.assertEqual(tld.expand_filenames([["a.jpg", "b.jpg"]]), ["a.jpg", "b.jpg"])

    def test_auto_split_false_keeps_joined_text(self):
        joined = "====== 第1帧 ======\na\n====== 第2帧 ======\nb"
        items, _ = tld.build_text_items(joined, None, False)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["frame"], None)
        self.assertEqual(items[0]["text"], joined)

    def test_batch_list_input_produces_one_item_per_text(self):
        items, truncated = tld.build_text_items(["p1", "p2", "p3"], ["a.png"], True)
        self.assertFalse(truncated)
        self.assertEqual([i["text"] for i in items], ["p1", "p2", "p3"])
        self.assertEqual(items[0]["filename"], "a.png")
        self.assertEqual(items[1]["filename"], "")

    def test_item_limit_marks_truncated(self):
        texts = [f"p{i}" for i in range(MAX_ITEMS + 5)]
        items, truncated = tld.build_text_items(texts, None, True)
        self.assertEqual(len(items), MAX_ITEMS)
        self.assertTrue(truncated)

    def test_item_text_capped(self):
        items, truncated = tld.build_text_items("y" * (MAX_TEXT_LEN + 50), None, True)
        self.assertEqual(len(items[0]["text"]), MAX_TEXT_LEN)
        self.assertTrue(truncated)

    def test_overlong_frame_join_is_marked_truncated(self):
        frames = [
            f"====== 第{i}帧 ======\n" + "z" * 2000
            for i in range(1, 50)
        ]
        items, truncated = tld.build_text_items(["\n\n".join(frames)], None, True)
        self.assertTrue(truncated)
        self.assertLessEqual(len(items), MAX_ITEMS)
        self.assertTrue(all(len(item["text"]) <= MAX_TEXT_LEN for item in items))


class NodeDisplayTests(unittest.TestCase):
    def test_joined_output_and_ui_payload(self):
        node = tld.WOSAI_TextListDisplay()
        joined = "====== 第1帧 ======\n猫\n====== 第2帧 ======\n狗"
        out = node.display(text=[joined], filenames=[["a.png", "b.png"]], auto_split=[True])
        self.assertEqual(out["ui"]["wosai_text_list"][0]["count"], 2)
        item = out["ui"]["wosai_text_list"][0]["items"][0]
        self.assertEqual(item["filename"], "a.png")
        self.assertEqual(item["frame"], 1)
        self.assertEqual(out["result"][0], "猫\n\n狗")

    def test_auto_split_unwraps_list_bool(self):
        node = tld.WOSAI_TextListDisplay()
        joined = "====== 第1帧 ======\na"
        out = node.display(text=[joined], auto_split=[False])
        self.assertEqual(out["ui"]["wosai_text_list"][0]["count"], 1)

    def test_empty_input_is_safe(self):
        node = tld.WOSAI_TextListDisplay()
        out = node.display(text=[], filenames=None, auto_split=[True])
        self.assertEqual(out["ui"]["wosai_text_list"][0]["count"], 0)
        self.assertEqual(out["result"], ("",))

    def test_mappings_exposed(self):
        self.assertIn("WOSAI_TextListDisplay", tld.NODE_CLASS_MAPPINGS)
        self.assertTrue(tld.WOSAI_TextListDisplay.OUTPUT_NODE)
        self.assertTrue(tld.WOSAI_TextListDisplay.INPUT_IS_LIST)


if __name__ == "__main__":
    unittest.main()
