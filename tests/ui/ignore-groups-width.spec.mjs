import { expect, test } from "@playwright/test";

import {
    readNodes2Setting,
    waitForWosai,
    writeNodes2Setting,
} from "./comfy-test-helpers.mjs";

const NODE_TYPE = "WOSAI_IgnoreGroups";

// 回归：点击节点标题后，前端 WidgetLegacy.draw() 会把 widget.width 写成隐藏
// legacy 宿主的 clientWidth（实测 245）；DOM 覆盖层容器宽度 = widget.width − 内缩，
// 于是 375 瞬间缩到 225，固定宽度内容被 flex 居中挤出卡片（胶囊「逃出」）。
// 防线：宽度只认 node.size（pinWidgetWidthToNode），上游写入必须无效。
async function layoutSnapshot(page) {
    return page.evaluate(() => {
        const node = globalThis.__wosaiIgTestNode;
        const widget = node.widgets?.find((item) => item.element);
        const root = widget?.element;
        const content = root?.querySelector(".wosai-ig-content");
        const box = (element) => {
            const rect = element.getBoundingClientRect();
            return { left: rect.left, right: rect.right, width: rect.width };
        };
        // 两种前端挂载结构不同（经典 = position:fixed 覆盖层；Nodes 2.0 = 节点 body 栅格），
        // 但「面板根元素宽度」在两者都直接决定固定宽度内容能否居中而不溢出。
        return {
            nodeWidth: node.size?.[0],
            widgetWidth: widget?.width,
            root: root ? box(root) : null,
            content: content ? box(content) : null,
            rows: document.querySelectorAll(".wosai-ig-row").length,
        };
    });
}

async function buildNode(page) {
    return page.evaluate(async (nodeType) => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const frames = async (count) => {
            for (let index = 0; index < count; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        };
        app.graph.clear();

        const child = LiteGraph.createNode("CheckpointLoaderSimple");
        child.pos = [140, 120];
        app.graph.add(child);

        const group = new LiteGraph.LGraphGroup("UI test group");
        group.pos = [80, 60];
        group.size = [520, 300];
        app.graph.add(group);

        const node = LiteGraph.createNode(nodeType);
        if (!node) throw new Error(`${nodeType} could not be created`);
        node.pos = [140, 440];
        app.graph.add(node);

        // 固定视图，保证标题带落在画布可见区域
        app.canvas.ds.scale = 1;
        app.canvas.ds.offset = [80, 40];
        app.canvas.setDirty(true, true);
        await frames(3);
        await new Promise((resolve) => setTimeout(resolve, 600));

        globalThis.__wosaiIgTestNode = node;
        return Boolean(node.widgets?.find((item) => item.element));
    }, NODE_TYPE);
}

// 覆盖层容器由前端异步挂载（先出现在节点里，再被搬进 .dom-widget），
// 固定等待在慢机上会读到 null，改为轮询到真正挂载为止。
async function waitForWidgetMount(page) {
    await page.waitForFunction(() => {
        const node = globalThis.__wosaiIgTestNode;
        const root = node?.widgets?.find((item) => item.element)?.element;
        if (!root?.isConnected) return false;
        const rect = root.getBoundingClientRect();
        return rect.width > 0 && root.querySelector(".wosai-ig-row");
    }, null, { timeout: 20000, polling: 100 });
}

async function titleClickPoint(page) {
    return page.evaluate(() => {
        const app = globalThis.app;
        const node = globalThis.__wosaiIgTestNode;
        const canvasRect = app.canvas.canvas.getBoundingClientRect();
        const ds = app.canvas.ds;
        const titleHeight = globalThis.LiteGraph.NODE_TITLE_HEIGHT || 30;
        const offsetX = Array.isArray(ds.offset) ? ds.offset[0] : ds.offset.x;
        const offsetY = Array.isArray(ds.offset) ? ds.offset[1] : ds.offset.y;
        return {
            x: canvasRect.left + (node.pos[0] + node.size[0] / 2 + offsetX) * ds.scale,
            y: canvasRect.top + (node.pos[1] - titleHeight / 2 + offsetY) * ds.scale,
        };
    });
}

test("IgnoreGroups preview panel keeps its width when the node title is clicked", async ({ page }) => {
    await page.goto("/?wosai_ui_test=ignore-groups-width-bootstrap");
    await waitForWosai(page, [NODE_TYPE]);
    const originalMode = await readNodes2Setting(page);

    try {
        for (const [mode, enabled] of [["classic", false], ["nodes2", true]]) {
            await writeNodes2Setting(page, enabled);
            await page.goto(`/?wosai_ui_test=ignore-groups-width-${mode}`);
            await waitForWosai(page, [NODE_TYPE]);

            expect(await buildNode(page)).toBe(true);
            // 确认本轮确实跑在预期的渲染器上，避免模式串味后假通过
            const nodeContainers = await page.evaluate(
                () => document.querySelectorAll("[data-node-id]").length,
            );
            expect(nodeContainers > 0).toBe(enabled);
            await waitForWidgetMount(page);
            const before = await layoutSnapshot(page);
            expect(before.nodeWidth).toBeGreaterThan(0);
            expect(before.root.width).toBeGreaterThan(0);
            // 内容水平居中且有少量余量（各模式内缩不同），但不得越出面板根元素
            expect(before.content.left).toBeGreaterThanOrEqual(before.root.left - 1);
            expect(before.content.right).toBeLessThanOrEqual(before.root.right + 1);

            // 上游写入 widget.width 必须被丢弃（真实 ComfyUI widget 对象）
            const pinned = await page.evaluate(() => {
                const node = globalThis.__wosaiIgTestNode;
                const widget = node.widgets.find((item) => item.element);
                const original = widget.width;
                widget.width = 245;
                return { original, afterWrite: widget.width, nodeWidth: node.size[0] };
            });
            expect(pinned.afterWrite).toBe(pinned.original);
            expect(pinned.original).toBeCloseTo(pinned.nodeWidth, 0);

            if (!enabled) {
                const point = await titleClickPoint(page);
                await page.mouse.move(point.x, point.y);
                await page.mouse.down();
                await page.waitForTimeout(120);
                await page.mouse.up();
                await page.waitForTimeout(400);
            }

            const after = await layoutSnapshot(page);
            expect(after.root.width).toBeCloseTo(before.root.width, 1);
            expect(after.root.left).toBeCloseTo(before.root.left, 1);
            expect(after.content.left).toBeGreaterThanOrEqual(after.root.left - 1);
            expect(after.content.right).toBeLessThanOrEqual(after.root.right + 1);
        }
    } finally {
        await writeNodes2Setting(page, originalMode);
        await page.goto("/?wosai_ui_test=ignore-groups-width-restore");
        await waitForWosai(page, [NODE_TYPE]);
    }
});
