from __future__ import annotations

import importlib.util
import sys
import tempfile
import unittest
from dataclasses import dataclass
from pathlib import Path
from unittest.mock import patch

import numpy as np

from wosai_core import qwen_te
from wosai_core.qwen_te import (
    DEFAULT_IMAGE_SYSTEM_PROMPT,
    DEFAULT_QWEN_TEXT_SYSTEM_PROMPT,
    GGML_TYPE_Q8_0,
    MODEL_FAMILIES,
    MODEL_TYPE,
    NO_MODEL_PLACEHOLDER,
    NONE_OPTION,
    QwenModel,
    QwenStorage,
    SKILL_TYPE,
    build_model_config,
    coerce_bool,
    coerce_float,
    coerce_int,
    discover_skills,
    get_skill,
    normalize_input_mode,
    read_skill_body,
    resolve_flash_attention,
    resolve_kv_cache_type,
    run_qwen_te_image_infer,
)

ROOT = Path(__file__).resolve().parents[1]


def load_node_module(name: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / "nodes" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


class FakeFrame:
    def __init__(self, array):
        self.array = array

    def cpu(self):
        return self

    def numpy(self):
        return self.array


class FakeTensor:
    def __init__(self, frames):
        self.frames = np.asarray(frames)
        self.shape = self.frames.shape

    def __getitem__(self, index):
        return FakeFrame(self.frames[index])


def make_tensor(frames=3, size=16, base=0.25):
    array = np.full((frames, size, size, 3), base, dtype=np.float32)
    return FakeTensor(array)


class FakeLLM:
    def __init__(self, responses=None):
        self.calls = []
        self.responses = list(responses or ["answer"])
        self.closed = False

    def create_chat_completion(self, **kwargs):
        self.calls.append(kwargs)
        content = self.responses.pop(0) if self.responses else "answer"
        return {"choices": [{"message": {"content": content}}]}

    def close(self):
        self.closed = True


def fake_model(responses=None, **settings):
    config = {
        "family": "Qwen3.6-VL",
        "model": "demo.gguf",
        "mmproj": NONE_OPTION,
        "think": False,
        "n_ctx": 8192,
    }
    config.update(settings)
    return QwenModel(llm=FakeLLM(responses), settings=config)


class QwenHelperTests(unittest.TestCase):
    def tearDown(self):
        QwenStorage.model = None

    def test_normalization_and_option_parsing(self):
        self.assertIsNone(resolve_kv_cache_type("default"))
        self.assertEqual(resolve_kv_cache_type("q8_0"), GGML_TYPE_Q8_0)
        with self.assertRaises(ValueError):
            resolve_kv_cache_type("bad")
        self.assertIsNone(resolve_flash_attention("default"))
        self.assertEqual(resolve_flash_attention("on"), 1)
        self.assertEqual(resolve_flash_attention("off"), 0)
        self.assertEqual(resolve_flash_attention("自动"), None)
        self.assertEqual(normalize_input_mode("逐帧"), "frames")
        self.assertEqual(normalize_input_mode("image"), "image")
        self.assertEqual(normalize_input_mode("unknown"), "image")
        self.assertTrue(coerce_bool("开启"))
        self.assertFalse(coerce_bool("关闭"))
        self.assertEqual(coerce_int("bad", 7, minimum=2), 7)
        self.assertEqual(coerce_int(999, 7, maximum=10), 10)
        self.assertEqual(coerce_float(float("nan"), 0.7), 0.7)
        self.assertEqual(coerce_float("0.5", 0.7, maximum=1.0), 0.5)

    def test_llm_path_rejects_traversal_and_accepts_inside(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "LLM"
            root.mkdir()
            (root / "sub").mkdir()
            target = root / "sub" / "model.gguf"
            target.write_bytes(b"GGUF")
            with patch.object(qwen_te, "_llm_dirs", return_value=[str(root)]):
                self.assertEqual(
                    qwen_te._resolve_llm_path("sub/model.gguf", label="main model"),
                    str(target.resolve()),
                )
                for bad in ("../evil.gguf", "/abs.gguf", "C:/x.gguf", "sub/../../x.gguf", ""):
                    with self.assertRaises(ValueError):
                        qwen_te._resolve_llm_path(bad, label="main model")

    def test_build_model_config_and_validation(self):
        config = build_model_config(
            model_family="Qwen3.8-VL",
            main_model="qwen.gguf",
            mmproj=NONE_OPTION,
            enable_thinking=True,
            preserve_thinking=False,
            n_ctx=4096,
            gpu_layers=-1,
            cache_type_k="q8_0",
            cache_type_v="default",
            cpu_moe=False,
            n_cpu_moe=0,
            reasoning_effort="medium",
            mtp_enabled=True,
            mtp_draft_tokens=99,
            flash_attention="on",
            mtp_draft_model=NONE_OPTION,
        )
        self.assertEqual(config["family"], "Qwen3.8-VL")
        self.assertEqual(config["cache_type_k"], "q8_0")
        self.assertEqual(config["mtp_draft_tokens"], 8)
        self.assertTrue(config["mtp_enabled"])
        self.assertEqual(config["flash_attn"], "on")
        with self.assertRaises(RuntimeError):
            build_model_config(
                model_family="Qwen3.6-VL",
                main_model=NO_MODEL_PLACEHOLDER,
                mmproj=NONE_OPTION,
                enable_thinking=False,
                preserve_thinking=False,
                n_ctx=8192,
                gpu_layers=-1,
                cache_type_k="default",
                cache_type_v="default",
                cpu_moe=False,
                n_cpu_moe=0,
                reasoning_effort="xhigh",
                mtp_enabled=False,
                mtp_draft_tokens=2,
                flash_attention="default",
                mtp_draft_model=NONE_OPTION,
            )
        for overrides in (
            {"model_family": "BadFamily"},
            {"reasoning_effort": "bad"},
            {"cache_type_k": "bad"},
            {"flash_attention": "bad"},
        ):
            kwargs = {
                "model_family": "Qwen3.6-VL",
                "main_model": "qwen.gguf",
                "mmproj": NONE_OPTION,
                "enable_thinking": False,
                "preserve_thinking": False,
                "n_ctx": 8192,
                "gpu_layers": -1,
                "cache_type_k": "default",
                "cache_type_v": "default",
                "cpu_moe": False,
                "n_cpu_moe": 0,
                "reasoning_effort": "xhigh",
                "mtp_enabled": False,
                "mtp_draft_tokens": 2,
                "flash_attention": "default",
                "mtp_draft_model": NONE_OPTION,
            }
            kwargs.update(overrides)
            with self.assertRaises(ValueError):
                build_model_config(**kwargs)

    def test_skill_discovery_and_safe_reads(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "skills"
            (root / "demo").mkdir(parents=True)
            (root / "demo" / "SKILL.md").write_text(
                "---\nname: Demo Skill\ndescription: Demo desc\n---\nBODY",
                encoding="utf-8",
            )
            with patch.object(qwen_te, "_skills_dir", return_value=root):
                skills = discover_skills()
                self.assertEqual(len(skills), 1)
                self.assertEqual(skills[0]["id"], "demo")
                self.assertEqual(skills[0]["name"], "Demo Skill")
                skill = get_skill("demo")
                self.assertIsNotNone(skill)
                self.assertIn("BODY", read_skill_body(skill))
                self.assertIsNone(get_skill("missing"))
            outside = Path(tmp) / "outside.md"
            outside.write_text("secret", encoding="utf-8")
            with self.assertRaises(ValueError):
                qwen_te._safe_skill_path(outside, root)


class QwenInferenceTests(unittest.TestCase):
    def tearDown(self):
        QwenStorage.model = None

    def test_text_mode_default_system_and_think_cleaning(self):
        model = fake_model(["<think>hidden</think>: hello world"])
        QwenStorage.model = model
        result = run_qwen_te_image_infer(
            model,
            input_mode="text",
            prompt="hi",
            system_prompt="",
            keep_think=False,
            temperature=0.7,
            top_p=0.9,
            top_k=20,
        )
        self.assertEqual(result, "hello world")
        call = model.llm.calls[0]
        self.assertEqual(call["messages"][0], {"role": "system", "content": DEFAULT_QWEN_TEXT_SYSTEM_PROMPT})
        self.assertEqual(call["messages"][1], {"role": "user", "content": "hi"})
        self.assertEqual(call["seed"], 0)
        self.assertFalse(call["stream"])
        self.assertEqual(call["stop"], ["</s>"])
        with self.assertRaises(ValueError):
            run_qwen_te_image_infer(model, input_mode="text", prompt="   ")

    def test_frames_mode_joins_per_frame_results(self):
        model = fake_model(["r1", "r2", "r3"])
        QwenStorage.model = model
        tensor = make_tensor(frames=3)
        result = run_qwen_te_image_infer(
            model,
            input_mode="frames",
            prompt="describe",
            system_prompt="SYS",
            main_image=tensor,
            keep_think=True,
        )
        self.assertEqual(len(model.llm.calls), 3)
        self.assertEqual(result, "====== 第1帧 ======\nr1\n\n====== 第2帧 ======\nr2\n\n====== 第3帧 ======\nr3")
        for call in model.llm.calls:
            content = call["messages"][-1]["content"]
            self.assertEqual(content[0], {"type": "text", "text": "describe"})
            self.assertTrue(content[1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))

    def test_single_channel_images_are_encoded(self):
        model = fake_model(["gray"])
        QwenStorage.model = model
        gray = FakeTensor(np.full((1, 8, 8, 1), 0.5, dtype=np.float32))
        result = run_qwen_te_image_infer(
            model,
            input_mode="image",
            prompt="gray",
            main_image=gray,
        )
        self.assertEqual(result, "gray")
        content = model.llm.calls[0]["messages"][-1]["content"]
        self.assertTrue(content[1]["image_url"]["url"].startswith("data:image/jpeg;base64,"))

    def test_think_cleaning_is_case_insensitive(self):
        self.assertEqual(
            qwen_te._clean_think_text("<THINK>x</THINK>hello <think>"),
            "hello",
        )

    def test_auto_unload_runs_when_inference_fails(self):
        model = fake_model()
        QwenStorage.model = model
        with self.assertRaises(ValueError):
            run_qwen_te_image_infer(
                model, input_mode="text", prompt="   ", auto_unload=True
            )
        self.assertIsNone(QwenStorage.model)
        self.assertTrue(model.llm.closed)

    def test_video_mode_samples_and_prefixes_system_prompt(self):
        model = fake_model(["video result"])
        QwenStorage.model = model
        tensor = make_tensor(frames=10)
        result = run_qwen_te_image_infer(
            model,
            input_mode="video",
            prompt="what happens",
            system_prompt="SYS",
            max_frames=3,
            main_image=tensor,
        )
        self.assertEqual(result, "video result")
        call = model.llm.calls[0]
        self.assertEqual(
            call["messages"][0]["content"],
            "请将输入的图片序列当做视频而不是静态帧序列, SYS",
        )
        content = call["messages"][1]["content"]
        self.assertEqual(len(content), 4)  # text + 3 sampled frames

    def test_image_mode_uses_first_frame_of_each_port(self):
        model = fake_model(["multi result"])
        QwenStorage.model = model
        result = run_qwen_te_image_infer(
            model,
            input_mode="image",
            prompt="compare",
            main_image=make_tensor(frames=2),
            extra_images=(make_tensor(frames=4), None),
            max_edge=256,
        )
        self.assertEqual(result, "multi result")
        content = model.llm.calls[0]["messages"][-1]["content"]
        self.assertEqual(len(content), 3)  # text + 2 images
        self.assertEqual(content[0], {"type": "text", "text": "compare"})
        with self.assertRaises(ValueError):
            run_qwen_te_image_infer(model, input_mode="image", prompt="x")

    def test_qwen38_recommended_sampling_and_auto_unload(self):
        model = fake_model(["ok"], family="Qwen3.8-VL", think=True)
        QwenStorage.model = model
        run_qwen_te_image_infer(model, input_mode="text", prompt="hi")
        call = model.llm.calls[0]
        self.assertEqual(call["temperature"], 1.0)
        self.assertEqual(call["top_p"], 0.95)
        self.assertEqual(call["top_k"], 20)
        self.assertEqual(call["min_p"], 0.0)
        run_qwen_te_image_infer(
            model, input_mode="text", prompt="hi", temperature=0.5, top_p=0.5, top_k=5
        )
        call = model.llm.calls[1]
        self.assertEqual((call["temperature"], call["top_p"], call["top_k"]), (0.5, 0.5, 5))
        self.assertTrue(model.llm.closed is False)
        run_qwen_te_image_infer(model, input_mode="text", prompt="bye", auto_unload=True)
        self.assertIsNone(QwenStorage.model)
        self.assertTrue(model.llm.closed)

    def test_inline_and_selected_skill_prompt_injection(self):
        model = fake_model(["a", "b"])
        QwenStorage.model = model
        run_qwen_te_image_infer(
            model,
            input_mode="text",
            prompt="task",
            system_prompt="",
            skill_loader={
                "selected": "",
                "inline_file": {"name": "rule.md", "content": "RULE BODY"},
            },
        )
        system = model.llm.calls[0]["messages"][0]["content"]
        self.assertIn("当前加载文件：rule.md", system)
        self.assertIn("===== rule.md =====\nRULE BODY", system)
        self.assertIn("这是一次单次图像/文本推理", system)

        skill = {"id": "demo", "name": "Demo", "skill_file": "SKILL.md", "references": ["references/a.md"]}
        with patch.object(qwen_te, "get_skill", return_value=skill), patch.object(
            qwen_te, "read_skill_body", return_value="SKILL BODY"
        ):
            run_qwen_te_image_infer(
                model,
                input_mode="text",
                prompt="task2",
                system_prompt="SYS",
                skill_loader={"selected": "demo", "skills": [skill]},
            )
        system = model.llm.calls[1]["messages"][0]["content"]
        self.assertIn("当前 Skill：Demo (demo)", system)
        self.assertIn("SKILL BODY", system)
        self.assertIn("- references/a.md", system)


class QwenNodeSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.loader_module = load_node_module("qwen_te_model_loader")
        cls.infer_module = load_node_module("qwen_te_image_infer")
        cls.unload_module = load_node_module("qwen_te_unload")
        cls.Loader = cls.loader_module.WOSAI_QwenTEModelLoader
        cls.Infer = cls.infer_module.WOSAI_QwenTEImageInfer
        cls.Unload = cls.unload_module.WOSAI_QwenTEUnload

    def test_mappings_and_return_contracts(self):
        self.assertEqual(self.loader_module.NODE_CLASS_MAPPINGS["WOSAI_QwenTEModelLoader"], self.Loader)
        self.assertEqual(self.infer_module.NODE_CLASS_MAPPINGS["WOSAI_QwenTEImageInfer"], self.Infer)
        self.assertEqual(self.unload_module.NODE_CLASS_MAPPINGS["WOSAI_QwenTEUnload"], self.Unload)
        self.assertEqual(self.Loader.RETURN_TYPES, (MODEL_TYPE,))
        self.assertEqual(self.Loader.RETURN_NAMES, ("qwen_model",))
        self.assertEqual(self.Infer.RETURN_TYPES, ("STRING",))
        self.assertEqual(self.Infer.RETURN_NAMES, ("text",))
        self.assertIn("提示词", self.Loader.CATEGORY)
        self.assertIn("提示词", self.Infer.CATEGORY)
        self.assertIn("提示词", self.Unload.CATEGORY)

    def test_model_loader_schema_options(self):
        with patch.object(self.loader_module, "list_llm_files", return_value=["a.gguf", "mmproj-b.gguf", "mtp-c.gguf"]):
            schema = self.Loader.INPUT_TYPES()
        required = schema["required"]
        expected_keys = [
            "model_family",
            "main_model",
            "mmproj",
            "enable_thinking",
            "preserve_thinking",
            "n_ctx",
            "gpu_layers",
            "cache_type_k",
            "cache_type_v",
            "cpu_moe",
            "n_cpu_moe",
            "reasoning_effort",
            "mtp_enabled",
            "mtp_draft_tokens",
            "flash_attention",
            "mtp_draft_model",
        ]
        self.assertEqual(list(required.keys()), expected_keys)
        self.assertEqual(required["model_family"][0], MODEL_FAMILIES)
        self.assertEqual(required["main_model"][0], ["a.gguf", "mtp-c.gguf"])
        self.assertEqual(required["mmproj"][0], [NONE_OPTION, "mmproj-b.gguf"])
        self.assertEqual(required["mtp_draft_model"][0], [NONE_OPTION, "mtp-c.gguf"])
        self.assertEqual(required["cache_type_k"][0], ["default", "q8_0"])
        self.assertEqual(required["flash_attention"][0], ["default", "on", "off"])
        self.assertEqual(required["reasoning_effort"][0], ["xhigh", "medium", "low"])
        self.assertEqual(required["mtp_enabled"][1]["default"], False)
        self.assertEqual(required["n_ctx"][1]["default"], 8192)
        self.assertEqual(required["gpu_layers"][1]["max"], 9999)

    def test_model_loader_without_files_uses_placeholder(self):
        with patch.object(self.loader_module, "list_llm_files", return_value=[]):
            schema = self.Loader.INPUT_TYPES()
        self.assertEqual(schema["required"]["main_model"][0], [NO_MODEL_PLACEHOLDER])
        with self.assertRaises(RuntimeError):
            self.Loader().load(main_model=NO_MODEL_PLACEHOLDER)

    def test_image_infer_schema_options_and_ports(self):
        schema = self.Infer.INPUT_TYPES()
        required = schema["required"]
        self.assertEqual(required["model"][0], MODEL_TYPE)
        self.assertEqual(required["input_mode"][0], ["image", "frames", "video", "text"])
        self.assertEqual(required["input_mode"][1]["default"], "image")
        self.assertEqual(required["system_prompt"][1]["default"], DEFAULT_IMAGE_SYSTEM_PROMPT)
        self.assertEqual(required["max_tokens"][1]["max"], 0xFFFFFFFFFFFFFFFF)
        self.assertEqual(required["seed"][1]["control_after_generate"], True)
        self.assertEqual(required["keep_think"][1]["default"], True)
        self.assertEqual(required["auto_unload"][1]["default"], False)
        optional = schema["optional"]
        self.assertEqual(optional["skill_loader"][0], SKILL_TYPE)
        self.assertEqual(optional["skill_loader"][1]["forceInput"], True)
        for name in ["image", *[f"image_{index}" for index in range(2, 9)]]:
            self.assertEqual(optional[name][0], "IMAGE")

    def test_unload_node_passes_through(self):
        marker = object()
        with patch.object(QwenStorage, "unload") as unload:
            result = self.Unload().run(marker)
        self.assertEqual(result, (marker,))
        unload.assert_called_once()


if __name__ == "__main__":
    unittest.main()
