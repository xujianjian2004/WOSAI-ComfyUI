import { expect, test } from "@playwright/test";

import { settleFrames, waitForWosai } from "./comfy-test-helpers.mjs";

// 回归：对齐面板的「预览并应用」。
//   悬停方向键 → 画布出现目标位置的蓝色实线幽灵框（状态由 window.__wosaiAlignPreviewState 暴露）；
//   点击 → 节点按预览坐标落地、预览立刻撤掉；
//   移出 → 预览消失。
// 这里刻意断言「悬停不改模型」：预览与 apply 共用同一份计算，若哪天预览偷偷写 pos，
// 用户会在没点按钮时就看到节点动，属于最严重的交互事故。

const PANEL = "#wosai-align-panel";
const LEFT_BUTTON = `${PANEL} .wosai-al-tian-btn.cell-left`;

async function setupSelection(page) {
    await page.goto("/?wosai_ui_test=align-preview");
    await waitForWosai(page, ["CheckpointLoaderSimple", "CLIPTextEncode", "KSampler"]);

    return page.evaluate(async () => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const frames = async (count) => {
            for (let index = 0; index < count; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        };
        app.graph.clear();

        const nodes = [
            LiteGraph.createNode("CheckpointLoaderSimple"),
            LiteGraph.createNode("CLIPTextEncode"),
            LiteGraph.createNode("KSampler"),
        ];
        const positions = [[180, 160], [520, 320], [860, 520]];
        nodes.forEach((node, index) => {
            node.pos = positions[index];
            app.graph.add(node);
        });
        app.canvas.setDirty(true, true);
        await frames(3);

        app.canvas.deselectAll?.();
        nodes.forEach((node, index) => app.canvas.selectNode?.(node, index > 0));
        app.canvas.setDirty(true, true);
        await frames(2);

        window.__wosaiOpenAlignPanel?.();
        await frames(3);
        const panel = document.getElementById("wosai-align-panel");
        if (!panel || panel.style.display === "none") throw new Error("对齐面板没有打开");

        return {
            positions: nodes.map((node) => [node.pos[0], node.pos[1]]),
            nodeCount: app.graph._nodes.length,
        };
    });
}

test("悬停方向键画出目标预览，点击后按预览坐标应用且预览消失", async ({ page }) => {
    const before = await setupSelection(page);
    const button = page.locator(LEFT_BUTTON);
    await expect(button).toBeEnabled();

    await button.hover();
    await settleFrames(page, 2);

    // 幽灵框与基准线必须是实线：虚线回退会让这条契约静默失效
    const lineStyles = await page.evaluate(() => {
        const ghost = document.querySelector(".wosai-align-ghost");
        const guide = document.querySelector(".wosai-align-guide.is-x");
        return {
            ghost: ghost ? getComputedStyle(ghost).borderTopStyle : null,
            guide: guide ? getComputedStyle(guide).borderLeftStyle : null,
        };
    });
    expect(lineStyles.ghost, "幽灵框必须是实线").toBe("solid");
    expect(lineStyles.guide, "对齐基准线必须是实线").toBe("solid");

    const preview = await page.evaluate(() => window.__wosaiAlignPreviewState?.());
    expect(preview, "悬停后必须存在预览状态").not.toBeNull();
    expect(preview.boxes).toHaveLength(before.nodeCount);
    expect(preview.guides).toHaveLength(1);
    expect(preview.guides[0].axis).toBe("x");

    const minX = Math.min(...before.positions.map(([x]) => x));
    for (const box of preview.boxes) {
        expect(box.x).toBeCloseTo(minX, 1);
        expect(box.w).toBeGreaterThan(0);
        expect(box.h).toBeGreaterThan(0);
    }

    // 悬停只画不改：节点必须还停在原位
    const whileHovering = await page.evaluate(() => (
        globalThis.app.graph._nodes.map((node) => [node.pos[0], node.pos[1]])
    ));
    expect(whileHovering).toEqual(before.positions);

    await button.click();
    await settleFrames(page, 2);
    const after = await page.evaluate(() => ({
        positions: globalThis.app.graph._nodes.map((node) => [node.pos[0], node.pos[1]]),
        preview: window.__wosaiAlignPreviewState?.(),
    }));
    expect(after.positions.map(([x]) => x)).toEqual([minX, minX, minX]);
    expect(after.preview, "应用后旧目标的幽灵框必须撤掉").toBeNull();
});

test("移出按钮立刻撤掉预览，画布上不留残影", async ({ page }) => {
    await setupSelection(page);
    const button = page.locator(LEFT_BUTTON);
    await button.hover();
    await settleFrames(page, 2);
    expect(await page.evaluate(() => Boolean(window.__wosaiAlignPreviewState?.()))).toBe(true);

    await page.mouse.move(24, 24);
    await settleFrames(page, 2);
    expect(await page.evaluate(() => window.__wosaiAlignPreviewState?.())).toBeNull();
});
