import { expect, test } from "@playwright/test";

import {
    readNodes2Setting,
    waitForWosai,
    writeNodes2Setting,
} from "./comfy-test-helpers.mjs";

const NODE_TYPE = "WOSAI_ImageCompare";

// 回归：图像对比节点曾刻意零输出，用户无法把参与对比的图像继续传给下游。
// 参考 rgthree-comfy 的 Image Comparer，右侧应出现 images(IMAGE) 输出端口，
// 且 Classic / Nodes 2.0 两种渲染器读到的是同一份 object_info，端口必须一致。
async function portSnapshot(page) {
    return page.evaluate(async (nodeType) => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const frames = async (count) => {
            for (let index = 0; index < count; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        };
        app.graph.clear();
        const node = LiteGraph.createNode(nodeType);
        if (!node) throw new Error(`${nodeType} could not be created`);
        node.pos = [160, 120];
        app.graph.add(node);
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [80, 40];
        app.canvas.setDirty(true, true);
        await frames(3);

        const outputs = (node.outputs || []).map((port) => ({
            name: port.name,
            type: port.type,
        }));
        const info = await fetch(`/object_info/${nodeType}`).then((r) => r.json());
        const spec = info[nodeType];
        return {
            outputs,
            objectOutput: spec?.output,
            objectOutputName: spec?.output_name,
        };
    }, NODE_TYPE);
}

test("Image Compare exposes one images(IMAGE) output in Classic and Nodes 2.0", async ({ page }) => {
    await page.goto("/?wosai_ui_test=image-compare-output-bootstrap");
    await waitForWosai(page, [NODE_TYPE]);
    const originalMode = await readNodes2Setting(page);

    try {
        for (const [mode, enabled] of [["classic", false], ["nodes2", true]]) {
            await writeNodes2Setting(page, enabled);
            await page.goto(`/?wosai_ui_test=image-compare-output-${mode}`);
            await waitForWosai(page, [NODE_TYPE]);

            const snap = await portSnapshot(page);
            expect(snap.outputs, `${mode}: 节点应有且仅有一个输出端口`).toEqual([
                { name: "images", type: "IMAGE" },
            ]);
            expect(snap.objectOutput, `${mode}: object_info 输出类型`).toEqual(["IMAGE"]);
            expect(snap.objectOutputName, `${mode}: object_info 输出名`).toEqual(["images"]);
        }
    } finally {
        await writeNodes2Setting(page, originalMode);
    }
});
