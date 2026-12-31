import { readdir, readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import {
    readNodes2Setting,
    waitForWosai,
    writeNodes2Setting,
} from "./comfy-test-helpers.mjs";

const NODE_TYPES = [
    "WOSAI_PromptQueue",
    "WOSAI_BatchLoadImages",
    "WOSAI_Selector",
    "WOSAI_SizeSelect",
    "WOSAI_CommonColor",
    "WOSAI_TitleNote",
    "EmptyImage",
];

async function mountNode(page, type, pos = [120, 90], size = null) {
    return page.evaluate(async ({ type, pos, size }) => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const frames = async (count) => {
            for (let i = 0; i < count; i += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        };
        app.graph.clear();
        await frames(3);
        const node = LiteGraph.createNode(type);
        if (!node) throw new Error(`Node type unavailable: ${type}`);
        node.pos = [...pos];
        if (size) node.setSize([...size]);
        app.graph.add(node);
        await frames(4);
        await new Promise((resolve) => setTimeout(resolve, 140));
        globalThis.__uxNode = node;
        return { id: node.id, size: [...node.size] };
    }, { type, pos, size });
}

async function panelBounds(page, selector) {
    return page.evaluate(async (selector) => {
        const node = globalThis.__uxNode;
        const el = document.querySelector(selector);
        if (!el) return { found: false };
        const rect = el.getBoundingClientRect();
        const container = el.closest("[data-node-id]");
        let frame;
        if (container) {
            const cr = container.getBoundingClientRect();
            frame = { left: cr.left, right: cr.right, top: cr.top, bottom: cr.bottom, mode: "nodes2" };
        } else {
            const c = globalThis.app.canvas;
            const cr = c.canvas.getBoundingClientRect();
            const scale = c.ds.scale;
            const left = cr.left + (node.pos[0] + c.ds.offset[0]) * scale;
            const top = cr.top + (node.pos[1] + c.ds.offset[1]) * scale;
            frame = {
                left,
                right: left + node.size[0] * scale,
                top,
                bottom: top + node.size[1] * scale,
                mode: "classic",
            };
        }
        return {
            found: true,
            frame,
            rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
        };
    }, selector);
}

async function checkSharedFeedback(page) {
    return page.evaluate(async () => {
        const { showToast } = await import("/extensions/WOSAI-ComfyUI/shared/toast.js");
        const { showTip, hideTip } = await import("/extensions/WOSAI-ComfyUI/shared/tooltip.js");
        window.__uxUndo = 0;
        showToast("第一条", { type: "success" });
        showToast("第二条", { type: "warning" });
        showToast("第三条", { type: "info" });
        showToast("第四条", { type: "info" });
        await new Promise((resolve) => setTimeout(resolve, 30));
        const stack = document.querySelector("#wosai-toast-stack");
        const afterFour = stack.children.length;
        const longText = "这是一条很长的错误提示，用于验证自动换行与最大宽度，避免关键信息被裁切。".repeat(4);
        showToast(longText, {
            type: "error",
            action: { label: "Undo", onClick: () => { window.__uxUndo += 1; } },
        });
        await new Promise((resolve) => setTimeout(resolve, 60));
        const longToast = stack.children[stack.children.length - 1];
        const lr = longToast.getBoundingClientRect();
        longToast.querySelector(".wosai-toast-action")?.click();
        await new Promise((resolve) => setTimeout(resolve, 260));
        const stackAfterUndo = stack.children.length;
        showToast("same", {});
        showToast("same", {});
        await new Promise((resolve) => setTimeout(resolve, 30));
        const dedupe = [...stack.children].filter((item) => item.dataset.wosaiToastMsg === "same").length;
        stack.replaceChildren();

        const anchor = document.createElement("button");
        anchor.style.cssText = "position:fixed;left:calc(100vw - 40px);top:80px;width:24px;height:24px;z-index:999999;";
        anchor.textContent = "?";
        document.body.appendChild(anchor);
        const longTip =
            "提示示例：长参数名称不会被截断\n| Long parameter name should wrap instead of being clipped by the viewport";
        showTip(anchor, longTip);
        const tip = document.querySelector(".ws-tip");
        const tr = tip.getBoundingClientRect();
        const tipInfo = {
            whiteSpace: getComputedStyle(tip).whiteSpace,
            left: tr.left,
            right: tr.right,
            top: tr.top,
            bottom: tr.bottom,
            height: tr.height,
            width: tr.width,
        };
        hideTip();
        await new Promise((resolve) => setTimeout(resolve, 260));
        const hidden = getComputedStyle(tip).display === "none";
        anchor.remove();
        return {
            afterFour,
            stackAfterUndo,
            undoCount: window.__uxUndo,
            toast: { left: lr.left, right: lr.right, top: lr.top, bottom: lr.bottom, height: lr.height, width: lr.width },
            dedupe,
            tipInfo,
            hidden,
        };
    });
}

async function checkPromptQueue(page) {
    return page.evaluate(async () => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const frames = async (count) => {
            for (let i = 0; i < count; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        app.graph.clear();
        await frames(3);
        const node = LiteGraph.createNode("WOSAI_PromptQueue");
        node.pos = [120, 90];
        app.graph.add(node);
        await frames(4);
        await sleep(140);
        globalThis.__uxNode = node;
        const root = document.querySelector(".wosai-ai-panel");
        const buttons = [...root.querySelectorAll(".wosai-ai-toolbar button")];
        const dataWidget = node.widgets.find((w) => (w._wosaiOrigName || w.name) === "prompts_json");
        const indexWidget = node.widgets.find((w) => (w._wosaiOrigName || w.name) === "index");

        buttons[0].click();
        await frames(2);
        const cardsAfterAdd = root.querySelectorAll(".wosai-ai-card").length;
        const textarea = root.querySelector(".wosai-ai-textarea");
        textarea.value = "这是一段很长的提示词，用来验证输入联动与面板不溢出。".repeat(3);
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
        const stored = JSON.parse(dataWidget.value);
        indexWidget.value = 0;
        indexWidget.callback?.(0);
        const infoText = root.querySelector(".wosai-ai-info")?.textContent || "";

        root.querySelector(".wosai-ai-card-head .wosai-ai-btn--danger").click();
        await sleep(40);
        const cardsAfterDelete = root.querySelectorAll(".wosai-ai-card").length;
        document.querySelector(".wosai-toast .wosai-toast-action")?.click();
        await sleep(240);
        const cardsAfterUndo = root.querySelectorAll(".wosai-ai-card").length;
        const restoredText = JSON.parse(dataWidget.value)[0];

        buttons[4].click();
        await sleep(40);
        const cardsAfterClear = root.querySelectorAll(".wosai-ai-card").length;
        const emptyHint = root.querySelector(".wosai-ai-empty")?.textContent || "";
        document.querySelector(".wosai-toast .wosai-toast-action")?.click();
        await sleep(240);
        const cardsAfterClearUndo = root.querySelectorAll(".wosai-ai-card").length;

        buttons[3].click();
        await sleep(40);
        const menu = document.querySelector(".wosai-ai-menu");
        const menuRect = menu?.getBoundingClientRect();
        const menuItems = menu ? [...menu.querySelectorAll("button")].map((b) => b.textContent.trim()) : [];
        const expanded = buttons[3].getAttribute("aria-expanded");
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await sleep(60);
        const menuClosed = !document.querySelector(".wosai-ai-menu");
        const expandedAfter = buttons[3].getAttribute("aria-expanded");

        const rect = root.getBoundingClientRect();
        return {
            buttonCount: buttons.length,
            cardsAfterAdd,
            stored,
            infoText,
            cardsAfterDelete,
            cardsAfterUndo,
            restoredText,
            cardsAfterClear,
            emptyHint,
            cardsAfterClearUndo,
            menuOpen: Boolean(menu),
            menuItems,
            menuRect: menuRect
                ? { left: menuRect.left, right: menuRect.right, top: menuRect.top, bottom: menuRect.bottom }
                : null,
            expanded,
            menuClosed,
            expandedAfter,
            scrollWidth: root.scrollWidth,
            clientWidth: root.clientWidth,
            scrollHeight: root.scrollHeight,
            clientHeight: root.clientHeight,
            rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
        };
    });
}

async function checkBatchPanel(page) {
    return page.evaluate(async () => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const frames = async (count) => {
            for (let i = 0; i < count; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        app.graph.clear();
        await frames(3);
        const node = LiteGraph.createNode("WOSAI_BatchLoadImages");
        node.pos = [120, 90];
        app.graph.add(node);
        await frames(4);
        await sleep(160);
        globalThis.__uxNode = node;
        const root = document.querySelector(".wosai-ai-panel--batch") || document.querySelector(".wosai-ai-panel");
        const empty = root.querySelector(".wosai-ai-empty");
        const emptyText = empty?.textContent || "";
        const settingsBtn = [...root.querySelectorAll("button")].find((b) => b.getAttribute("aria-haspopup") === "true");
        const expandedBefore = settingsBtn?.getAttribute("aria-expanded");
        settingsBtn?.click();
        await sleep(60);
        const settings = root.querySelector(".wosai-ai-settings");
        const settingsOpen = Boolean(settings?.classList.contains("is-open"));
        const expandedOpen = settingsBtn?.getAttribute("aria-expanded");
        const sr = settings?.getBoundingClientRect();
        const rootRect = root.getBoundingClientRect();
        const settingsRect = sr
            ? { left: sr.left, right: sr.right, top: sr.top, bottom: sr.bottom, rootBottom: rootRect.bottom }
            : null;
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await sleep(60);
        const settingsClosed = !settings?.classList.contains("is-open");
        const expandedClosed = settingsBtn?.getAttribute("aria-expanded");
        const rect = root.getBoundingClientRect();
        return {
            emptyText,
            expandedBefore,
            settingsOpen,
            expandedOpen,
            settingsRect,
            settingsClosed,
            expandedClosed,
            scrollWidth: root.scrollWidth,
            clientWidth: root.clientWidth,
            scrollHeight: root.scrollHeight,
            clientHeight: root.clientHeight,
            rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
        };
    });
}

async function checkSimplePanels(page) {
    return page.evaluate(async () => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const frames = async (count) => {
            for (let i = 0; i < count; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
        };
        const result = {};
        app.graph.clear();
        await frames(3);
        let node = LiteGraph.createNode("WOSAI_Selector");
        node.pos = [120, 120];
        app.graph.add(node);
        await frames(4);
        await sleep(140);
        const selectorRoot = document.querySelector(".wosai-selector-widget");
        const selectorButtons = [...selectorRoot.querySelectorAll(".wosai-selector-button")];
        const initialPressed = selectorButtons.map((b) => b.getAttribute("aria-pressed"));
        selectorButtons[1]?.click();
        await frames(2);
        result.selector = {
            hint: selectorRoot.title,
            buttonCount: selectorButtons.length,
            titles: selectorButtons.map((b) => b.title),
            initialPressed,
            pressedAfter: selectorButtons.map((b) => b.getAttribute("aria-pressed")),
        };

        app.graph.clear();
        await frames(3);
        node = LiteGraph.createNode("WOSAI_SizeSelect");
        node.pos = [120, 90];
        app.graph.add(node);
        await frames(4);
        await sleep(160);
        globalThis.__uxNode = node;
        const ssRoot = document.querySelector(".ss-wrap");
        const controlButtons = [...ssRoot.querySelectorAll(".ss-control-btn")];
        const controlRow = ssRoot.querySelector(".ss-control-row");
        const ssRect = ssRoot.getBoundingClientRect();
        result.sizeSelect = {
            titles: controlButtons.slice(0, 2).map((b) => b.title),
            pressed: controlButtons.slice(0, 2).map((b) => b.getAttribute("aria-pressed")),
            rowOverflow: controlRow.scrollWidth - controlRow.clientWidth,
            rootOverflow: ssRoot.scrollWidth - ssRoot.clientWidth,
            rect: { left: ssRect.left, right: ssRect.right, top: ssRect.top, bottom: ssRect.bottom, width: ssRect.width, height: ssRect.height },
        };

        app.graph.clear();
        await frames(3);
        node = LiteGraph.createNode("WOSAI_CommonColor");
        node.pos = [240, 140];
        app.graph.add(node);
        await frames(4);
        await sleep(140);
        globalThis.__uxNode = node;
        const preset = node.widgets.find((w) => (w._wosaiOrigName || w.name) === "color_name");
        const scratch = document.createElement("canvas");
        scratch.width = 360;
        scratch.height = 30;
        const ctx2d = scratch.getContext("2d");
        preset.draw(ctx2d, node, node.size[0], 0);
        preset.mouse(
            { type: "pointerdown", clientX: window.innerWidth + 40, clientY: window.innerHeight + 40 },
            [node.size[0] / 2, 10],
            node,
        );
        await sleep(40);
        const menu = document.querySelector(".wosai-color-preset-menu");
        const mr = menu?.getBoundingClientRect();
        result.commonColor = {
            menuOpen: Boolean(menu),
            menuRect: mr ? { left: mr.left, right: mr.right, top: mr.top, bottom: mr.bottom } : null,
            viewport: { width: window.innerWidth, height: window.innerHeight },
        };
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        await sleep(60);
        result.commonColor.menuClosed = !document.querySelector(".wosai-color-preset-menu");

        app.graph.clear();
        await frames(3);
        node = LiteGraph.createNode("WOSAI_TitleNote");
        node.pos = [20, 20];
        app.graph.add(node);
        await frames(4);
        await sleep(120);
        globalThis.__uxNode = node;
        node.onDblClick?.({ preventDefault() {}, stopPropagation() {} });
        await frames(4);
        await sleep(320);
        const toolbar = document.querySelector(".titlenote-edit-toolbar");
        const tr = toolbar?.getBoundingClientRect();
        result.titleNote = {
            toolbarOpen: Boolean(toolbar),
            rect: tr ? { left: tr.left, right: tr.right, top: tr.top, bottom: tr.bottom, width: tr.width, height: tr.height } : null,
            viewport: { width: window.innerWidth, height: window.innerHeight },
            overflow: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : 0,
        };
        app.graph.clear();
        await frames(3);
        await sleep(80);
        result.titleNote.closedAfterClear = !document.querySelector(".titlenote-edit-toolbar");
        return result;
    });
}

test("UX polish keeps panels aligned, interactive and readable in Classic and Nodes 2.0", async ({ page }, testInfo) => {
    await page.goto("/?wosai_ui_test=ux-bootstrap");
    await waitForWosai(page, NODE_TYPES);
    const originalMode = await readNodes2Setting(page);
    const originalViewport = page.viewportSize();

    try {
        await writeNodes2Setting(page, false);
        await page.goto("/?wosai_ui_test=ux-shared");
        await waitForWosai(page, NODE_TYPES);
        const shared = await checkSharedFeedback(page);
        expect(shared.afterFour).toBeLessThanOrEqual(3);
        expect(shared.toast.width).toBeLessThanOrEqual(Math.min(560, 1440 * 0.88) + 1);
        expect(shared.toast.height).toBeGreaterThan(40);
        expect(shared.toast.left).toBeGreaterThanOrEqual(0);
        expect(shared.toast.right).toBeLessThanOrEqual(1440);
        expect(shared.undoCount).toBe(1);
        expect(shared.stackAfterUndo).toBe(2);
        expect(shared.dedupe).toBe(1);
        expect(shared.tipInfo.whiteSpace).toBe("pre-line");
        expect(shared.tipInfo.height).toBeGreaterThan(32);
        expect(shared.tipInfo.left).toBeGreaterThanOrEqual(5);
        expect(shared.tipInfo.right).toBeLessThanOrEqual(1440 - 5);
        expect(shared.hidden).toBe(true);

        for (const [mode, enabled] of [["classic", false], ["nodes2", true]]) {
            await writeNodes2Setting(page, enabled);
            await page.goto(`/?wosai_ui_test=ux-${mode}`);
            await waitForWosai(page, NODE_TYPES);
            expect(await readNodes2Setting(page)).toBe(enabled);

            // PromptQueue
            await mountNode(page, "WOSAI_PromptQueue");
            const pqBounds = await panelBounds(page, ".wosai-ai-panel");
            expect(pqBounds.found).toBe(true);
            expect(pqBounds.scrollWidth).toBeLessThanOrEqual(pqBounds.clientWidth + 1);
            expect(pqBounds.rect.bottom).toBeLessThanOrEqual(pqBounds.frame.bottom + 3);
            const pq = await checkPromptQueue(page);
            expect(pq.buttonCount).toBe(5);
            expect(pq.cardsAfterAdd).toBe(1);
            expect(pq.stored).toHaveLength(1);
            expect(pq.stored[0]).toContain("很长的提示词");
            expect(pq.infoText).toContain("#1");
            expect(pq.cardsAfterDelete).toBe(0);
            expect(pq.cardsAfterUndo).toBe(1);
            expect(pq.restoredText).toBe(pq.stored[0]);
            expect(pq.cardsAfterClear).toBe(0);
            expect(pq.emptyHint.length).toBeGreaterThan(0);
            expect(pq.cardsAfterClearUndo).toBe(1);
            expect(pq.menuOpen).toBe(true);
            expect(pq.menuItems).toHaveLength(3);
            expect(pq.expanded).toBe("true");
            expect(pq.menuClosed).toBe(true);
            expect(pq.expandedAfter).toBe("false");
            expect(pq.menuRect.left).toBeGreaterThanOrEqual(7);
            expect(pq.menuRect.right).toBeLessThanOrEqual(1440 - 7);
            expect(pq.menuRect.top).toBeGreaterThanOrEqual(7);
            expect(pq.menuRect.bottom).toBeLessThanOrEqual(900 - 7);
            expect(pq.scrollWidth).toBeLessThanOrEqual(pq.clientWidth + 1);
            expect(pq.scrollHeight).toBeLessThanOrEqual(pq.clientHeight + 1);
            await testInfo.attach(`ux-prompt-queue-${mode}`, {
                body: await page.screenshot({ fullPage: true }),
                contentType: "image/png",
            });

            // BatchLoadImages
            await mountNode(page, "WOSAI_BatchLoadImages");
            const batchBounds = await panelBounds(page, ".wosai-ai-panel--batch");
            expect(batchBounds.found).toBe(true);
            expect(batchBounds.rect.bottom).toBeLessThanOrEqual(batchBounds.frame.bottom + 3);
            expect(batchBounds.scrollWidth).toBeLessThanOrEqual(batchBounds.clientWidth + 1);
            const batch = await checkBatchPanel(page);
            expect(batch.emptyText.length).toBeGreaterThan(0);
            expect(batch.expandedBefore).toBe("false");
            expect(batch.settingsOpen).toBe(true);
            expect(batch.expandedOpen).toBe("true");
            expect(batch.settingsRect.left).toBeGreaterThanOrEqual(0);
            expect(batch.settingsClosed).toBe(true);
            expect(batch.expandedClosed).toBe("false");
            expect(batch.scrollWidth).toBeLessThanOrEqual(batch.clientWidth + 1);
            expect(batch.scrollHeight).toBeLessThanOrEqual(batch.clientHeight + 1);
            await testInfo.attach(`ux-batch-images-${mode}`, {
                body: await page.screenshot({ fullPage: true }),
                contentType: "image/png",
            });

            // Selector / SizeSelect / CommonColor / TitleNote
            const simple = await checkSimplePanels(page);
            expect(simple.selector.hint.length).toBeGreaterThan(0);
            expect(simple.selector.buttonCount).toBeGreaterThan(0);
            expect(simple.selector.titles.every((title) => title.length > 0)).toBe(true);
            expect(simple.selector.initialPressed.every((value) => value === "true" || value === "false")).toBe(true);
            expect(simple.selector.pressedAfter.filter((value) => value === "true")).toHaveLength(1);
            expect(simple.sizeSelect.titles.every((title) => title.length > 0)).toBe(true);
            expect(simple.sizeSelect.pressed.every((value) => value === "true" || value === "false")).toBe(true);
            expect(simple.sizeSelect.rowOverflow).toBeLessThanOrEqual(1);
            expect(simple.sizeSelect.rootOverflow).toBeLessThanOrEqual(1);
            expect(simple.commonColor.menuOpen).toBe(true);
            expect(simple.commonColor.menuRect.left).toBeGreaterThanOrEqual(7);
            expect(simple.commonColor.menuRect.top).toBeGreaterThanOrEqual(7);
            expect(simple.commonColor.menuRect.right).toBeLessThanOrEqual(simple.commonColor.viewport.width - 7);
            expect(simple.commonColor.menuRect.bottom).toBeLessThanOrEqual(simple.commonColor.viewport.height - 7);
            expect(simple.commonColor.menuClosed).toBe(true);
            expect(simple.titleNote.toolbarOpen).toBe(true);
            expect(simple.titleNote.rect.left).toBeGreaterThanOrEqual(7);
            expect(simple.titleNote.rect.top).toBeGreaterThanOrEqual(7);
            expect(simple.titleNote.rect.right).toBeLessThanOrEqual(simple.titleNote.viewport.width - 7);
            expect(simple.titleNote.rect.bottom).toBeLessThanOrEqual(simple.titleNote.viewport.height - 7);
            expect(simple.titleNote.rect.width).toBeLessThanOrEqual(simple.titleNote.viewport.width - 16 + 1);
            expect(simple.titleNote.overflow).toBeLessThanOrEqual(1);
            expect(simple.titleNote.closedAfterClear).toBe(true);
            await testInfo.attach(`ux-simple-${mode}`, {
                body: await page.screenshot({ fullPage: true }),
                contentType: "image/png",
            });
        }

        // Narrow window: toolbar adapts and stays inside the viewport.
        await page.setViewportSize({ width: 520, height: 640 });
        await writeNodes2Setting(page, false);
        await page.goto("/?wosai_ui_test=ux-narrow");
        await waitForWosai(page, NODE_TYPES);
        const narrow = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            app.graph.clear();
            for (let i = 0; i < 3; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
            const node = LiteGraph.createNode("WOSAI_TitleNote");
            node.pos = [20, 20];
            app.graph.add(node);
            for (let i = 0; i < 4; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => setTimeout(resolve, 120));
            node.onDblClick?.({ preventDefault() {}, stopPropagation() {} });
            for (let i = 0; i < 4; i += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
            await new Promise((resolve) => setTimeout(resolve, 700));
            const toolbar = document.querySelector(".titlenote-edit-toolbar");
            const rect = toolbar?.getBoundingClientRect();
            const result = {
                viewport: { width: window.innerWidth, height: window.innerHeight },
                rect: rect ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width } : null,
                overflow: toolbar ? toolbar.scrollWidth - toolbar.clientWidth : 0,
                scrollX: window.scrollX,
            };
            app.graph.clear();
            return result;
        });
        expect(narrow.scrollX).toBe(0);
        expect(narrow.rect.left).toBeGreaterThanOrEqual(7);
        expect(narrow.rect.right).toBeLessThanOrEqual(narrow.viewport.width - 7);
        expect(narrow.rect.top).toBeGreaterThanOrEqual(7);
        expect(narrow.rect.bottom).toBeLessThanOrEqual(narrow.viewport.height - 7);
        expect(narrow.rect.width).toBeLessThanOrEqual(narrow.viewport.width - 16 + 1);
        expect(narrow.overflow).toBeLessThanOrEqual(1);
        await testInfo.attach("ux-title-note-narrow", {
            body: await page.screenshot({ fullPage: true }),
            contentType: "image/png",
        });
    } finally {
        if (originalViewport) await page.setViewportSize(originalViewport);
        await writeNodes2Setting(page, originalMode);
    }
});

test("existing workflows still load and execute after UX changes", async ({ page }) => {
    await page.goto("/?wosai_ui_test=ux-workflows");
    await page.waitForFunction(() => Boolean(globalThis.app?.graph && globalThis.LiteGraph), null, {
        timeout: 60000,
    });
    const dir = new URL("../../workflows/", import.meta.url);
    const files = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
    expect(files.length).toBeGreaterThanOrEqual(3);

    for (const file of files) {
        const graph = JSON.parse(await readFile(new URL(`../../workflows/${file}`, import.meta.url), "utf8"));
        const result = await page.evaluate(async (graphData) => {
            await globalThis.app.loadGraphData(graphData);
            await new Promise((resolve) => setTimeout(resolve, 250));
            const prompt = await globalThis.app.graphToPrompt();
            const response = await fetch("/prompt", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ prompt: prompt.output }),
            });
            const text = await response.text();
            if (!response.ok) return { stage: "queue", status: response.status, body: text };
            const { prompt_id: id } = JSON.parse(text);
            const deadline = Date.now() + 90000;
            while (Date.now() < deadline) {
                const history = await (await fetch(`/history/${id}`)).json();
                if (history[id]) {
                    const entry = history[id];
                    return {
                        stage: "done",
                        status: entry.status,
                        outputs: Object.values(entry.outputs || {}).flatMap((out) => Object.keys(out || {})),
                        wosaiNodes: globalThis.app.graph._nodes
                            .filter((node) => String(node.type).startsWith("WOSAI_"))
                            .map((node) => node.type),
                    };
                }
                await new Promise((resolve) => setTimeout(resolve, 250));
            }
            return { stage: "timeout", id };
        }, graph);

        expect(result.stage, `${file}: ${JSON.stringify(result)}`).toBe("done");
        expect(result.status?.status_str, file).toBe("success");
        expect(result.status?.completed, file).toBe(true);
        expect(result.wosaiNodes.length, file).toBeGreaterThan(0);
        if (file === "WOSAI_8_nodes_compat_test.json") {
            expect(result.outputs).toEqual(expect.arrayContaining(["wosai_points", "wosai_compare"]));
        }
    }
});
