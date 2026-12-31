import { app } from "../../../scripts/app.js";
import { applyNodeDefTranslation, onLangChange, t } from "./shared/i18n.js";

const OPTION_KEYS = {
    WOSAI_QwenTEModelLoader: {
        main_model: {
            __no_llm_models__: ["nodes.qwenTe.optionNoModel", "(Put models in models/LLM)"],
        },
        mmproj: {
            none: ["nodes.qwenTe.optionNone", "None"],
        },
        cache_type_k: {
            default: ["nodes.qwenTe.kvDefault", "Default (F16)"],
            q8_0: ["nodes.qwenTe.kvQ8", "q8_0"],
        },
        cache_type_v: {
            default: ["nodes.qwenTe.kvDefault", "Default (F16)"],
            q8_0: ["nodes.qwenTe.kvQ8", "q8_0"],
        },
        reasoning_effort: {
            xhigh: ["nodes.qwenTe.reasoningXhigh", "Extra high (quality)"],
            medium: ["nodes.qwenTe.reasoningMedium", "Balanced"],
            low: ["nodes.qwenTe.reasoningLow", "Low (speed)"],
        },
        flash_attention: {
            default: ["nodes.qwenTe.flashDefault", "Leave default"],
            on: ["nodes.qwenTe.flashOn", "On"],
            off: ["nodes.qwenTe.flashOff", "Off"],
        },
        mtp_draft_model: {
            none: ["nodes.qwenTe.optionNone", "None"],
        },
    },
    WOSAI_QwenTEImageInfer: {
        input_mode: {
            image: ["nodes.qwenTe.modeImage", "Image"],
            frames: ["nodes.qwenTe.modeFrames", "Per frame"],
            video: ["nodes.qwenTe.modeVideo", "Video"],
            text: ["nodes.qwenTe.modeText", "Text"],
        },
    },
};

const NODE_TYPES = new Set(Object.keys(OPTION_KEYS));
const trackedNodes = new Set();
let offLangChange = null;

function resolveNodeType(node) {
    const type = node?.comfyClass || node?.type;
    return NODE_TYPES.has(type) ? type : "";
}

function optionLabel(nodeType, widgetName, value) {
    const text = value == null ? "" : String(value);
    const entry = OPTION_KEYS[nodeType]?.[widgetName]?.[text];
    return entry ? t(entry[0], entry[1]) : text;
}

function installComboLabels(node) {
    const nodeType = resolveNodeType(node);
    if (!nodeType) return;
    const tables = OPTION_KEYS[nodeType];
    for (const widget of node.widgets || []) {
        if (!widget || !widget.options) continue;
        if (!Object.prototype.hasOwnProperty.call(tables, widget.name)) continue;
        widget.options.getOptionLabel = (value) => optionLabel(nodeType, widget.name, value);
    }
    node.setDirtyCanvas?.(true, true);
}

function refreshComboLabels() {
    for (const node of [...trackedNodes]) {
        if (!node || node.__wosaiRemoved) continue;
        installComboLabels(node);
    }
    app.graph?.setDirtyCanvas?.(true, true);
}

function hookNodeLifecycle(nodeType, setupNode) {
    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
        const result = originalCreated?.apply(this, arguments);
        setupNode(this);
        return result;
    };
    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
        const result = originalConfigure?.apply(this, arguments);
        setupNode(this);
        return result;
    };
    const originalRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
        this.__wosaiRemoved = true;
        trackedNodes.delete(this);
        return originalRemoved?.apply(this, arguments);
    };
}

app.registerExtension({
    name: "WOSAI.QwenTE",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (!NODE_TYPES.has(nodeData?.name)) return;
        applyNodeDefTranslation(nodeData);
        hookNodeLifecycle(nodeType, (node) => {
            node.__wosaiRemoved = false;
            trackedNodes.add(node);
            installComboLabels(node);
        });
    },
    setup() {
        offLangChange ??= onLangChange(() => {
            refreshComboLabels();
            requestAnimationFrame(() => refreshComboLabels());
        });
    },
    remove() {
        offLangChange?.();
        offLangChange = null;
        trackedNodes.clear();
    },
});
