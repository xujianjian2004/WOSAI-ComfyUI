"""WOSAI visual model browser node."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX


class WOSAI_ModelBrowser:
    CATEGORY = CATEGORY_PREFIX + "模型"
    DESCRIPTION = "Browse local models visually with covers, metadata, and notes"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("model_name",)
    FUNCTION = "get_model"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        try:
            import folder_paths
        except ImportError:
            return {
                "required": {
                    "model_type": (["checkpoints"], {"default": "checkpoints"}),
                    "selected_model": ([""],),
                },
            }
        types = list(folder_paths.folder_names_and_paths.keys()) or ["checkpoints"]
        default_type = "checkpoints" if "checkpoints" in types else types[0]
        try:
            models = [str(name) for name in folder_paths.get_filename_list(default_type)]
        except (KeyError, TypeError, ValueError):
            models = []
        return {
            "required": {
                "model_type": (types, {"default": default_type}),
                "selected_model": (models or [""],),
            },
        }

    @classmethod
    def VALIDATE_INPUTS(cls, model_type="checkpoints", selected_model=""):
        """Validate against the selected folder type instead of a fixed combo list."""
        try:
            import folder_paths
        except ImportError:
            return True
        if model_type not in folder_paths.folder_names_and_paths:
            return f"Unknown model type: {model_type}"
        if not selected_model:
            return True
        try:
            names = [str(item) for item in folder_paths.get_filename_list(model_type)]
        except (KeyError, TypeError, ValueError):
            return True
        if selected_model not in names:
            return f"Model not found in {model_type}: {selected_model}"
        return True

    def get_model(self, model_type, selected_model):
        return (str(selected_model or ""),)


NODE_CLASS_MAPPINGS = {"WOSAI_ModelBrowser": WOSAI_ModelBrowser}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_ModelBrowser": "Model Browser"}
