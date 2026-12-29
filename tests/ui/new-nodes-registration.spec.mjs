import { expect, test } from "@playwright/test";

import {
    readNodes2Setting,
    waitForWosai,
    writeNodes2Setting,
} from "./comfy-test-helpers.mjs";

// 15 个新增节点（P0–P3）的注册契约：object_info、输出端口、关键控件与 DOM 根节点
// 必须在 Classic 与 Nodes 2.0 两种渲染器下保持一致。节点后端由 Python 单测覆盖，
// 这里锁定「ComfyUI 能发现、画布能创建、UI 控件能挂载」。
const NEW_NODES = [
    {
        type: "WOSAI_BatchImageLoad",
        outputs: ["images", "masks", "image", "mask", "filenames"],
        widgets: ["images_json", "selected_index", "batch_start", "batch_end", "align_mode", "pad_color"],
        dom: ".wosai-batch",
    },
    {
        type: "WOSAI_ModelBrowser",
        outputs: ["model_name"],
        widgets: ["model_type", "selected_model"],
        dom: null,
    },
    {
        type: "WOSAI_InteractiveCrop",
        outputs: ["image", "mask", "crop_params"],
        widgets: ["mode", "crop_json", "pad_color"],
        dom: null,
    },
    {
        type: "WOSAI_BrushMask",
        outputs: ["image", "mask"],
        widgets: ["strokes_json", "brush_size"],
        dom: ".wosai-ie-brush",
    },
    {
        type: "WOSAI_BBoxBridge",
        outputs: ["image", "mask", "bbox_json"],
        widgets: ["bboxes", "box_index", "padding", "pad_color"],
        dom: null,
    },
    {
        type: "WOSAI_TextBox",
        outputs: ["text"],
        widgets: ["text"],
        dom: null,
    },
    {
        type: "WOSAI_TextList",
        outputs: ["texts"],
        widgets: [],
        dom: null,
    },
    {
        type: "WOSAI_SplitLines",
        outputs: ["texts"],
        widgets: ["ignore_empty", "trim", "split_escaped_newline", "split_html_br"],
        dom: null,
    },
    {
        type: "WOSAI_PromptTemplate",
        outputs: ["text"],
        widgets: ["template"],
        dom: null,
    },
    {
        type: "WOSAI_PromptBatch",
        outputs: ["prompt", "index", "total"],
        widgets: ["prompts_json", "index", "auto_increment"],
        dom: ".wosai-pbatch",
    },
    {
        type: "WOSAI_VideoUpload",
        outputs: ["video", "filename", "video_path"],
        widgets: ["video"],
        dom: ".wosai-video",
    },
    {
        type: "WOSAI_VideoInfo",
        outputs: ["fps", "frame_count", "duration", "width", "height"],
        widgets: ["video"],
        dom: null,
    },
    {
        type: "WOSAI_SeedVault",
        outputs: ["seed", "display_seed", "range"],
        widgets: ["seed", "min", "max", "mode"],
        dom: ".wosai-seed",
    },
    {
        type: "WOSAI_OmniSlider2D",
        outputs: ["X", "Y"],
        widgets: [],
        dom: ".wosai-s2d",
    },
    {
        type: "WOSAI_Reroute",
        outputs: ["output"],
        widgets: [],
        dom: null,
    },
];

const NODE_TYPES = NEW_NODES.map((entry) => entry.type);

async function inspectNodes(page, nodes) {
    return page.evaluate(async (specs) => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const frames = async (count) => {
            for (let index = 0; index < count; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        };
        const result = [];
        for (const spec of specs) {
            const info = await fetch(`/object_info/${spec.type}`).then((response) => response.json());
            const meta = info?.[spec.type] || null;
            app.graph.clear();
            const node = LiteGraph.createNode(spec.type);
            if (!node) {
                result.push({ type: spec.type, created: false });
                continue;
            }
            node.pos = [160, 120];
            app.graph.add(node);
            app.canvas?.setDirty?.(true, true);
            await frames(4);
            await new Promise((resolve) => setTimeout(resolve, 30));
            result.push({
                type: spec.type,
                created: true,
                hasInfo: Boolean(meta),
                objectOutputName: meta?.output_name || [],
                outputs: (node.outputs || []).map((port) => port.name),
                widgets: (node.widgets || []).map((widget) => widget.name),
                domExists: spec.dom ? Boolean(document.querySelector(spec.dom)) : null,
            });
            app.graph.clear();
            await frames(2);
        }
        return result;
    }, nodes);
}

test("15 new WOSAI nodes register and mount in Classic and Nodes 2.0", async ({ page }) => {
    await page.goto("/?wosai_ui_test=new-nodes-registration-bootstrap");
    await waitForWosai(page, NODE_TYPES);
    const originalMode = await readNodes2Setting(page);

    try {
        for (const [mode, enabled] of [["classic", false], ["nodes2", true]]) {
            await writeNodes2Setting(page, enabled);
            await page.goto(`/?wosai_ui_test=new-nodes-registration-${mode}`);
            await waitForWosai(page, NODE_TYPES);
            const snapshot = await inspectNodes(page, NEW_NODES);
            for (const actual of snapshot) {
                const expected = NEW_NODES.find((entry) => entry.type === actual.type);
                expect(actual.created, `${mode}: ${actual.type} 应能创建`).toBe(true);
                expect(actual.hasInfo, `${mode}: ${actual.type} 应出现在 object_info`).toBe(true);
                expect(actual.objectOutputName, `${mode}: ${actual.type} object_info 输出名`).toEqual(expected.outputs);
                expect(actual.outputs, `${mode}: ${actual.type} 节点输出端口`).toEqual(expected.outputs);
                for (const widget of expected.widgets) {
                    expect(actual.widgets, `${mode}: ${actual.type} 缺少控件 ${widget}`).toContain(widget);
                }
                if (expected.dom) {
                    expect(actual.domExists, `${mode}: ${actual.type} DOM 控件 ${expected.dom} 未挂载`).toBe(true);
                }
            }
        }
    } finally {
        await writeNodes2Setting(page, originalMode);
    }
});
