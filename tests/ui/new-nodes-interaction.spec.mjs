import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import {
    readNodes2Setting,
    waitForWosai,
    writeNodes2Setting,
} from "./comfy-test-helpers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const comfyRoot = process.env.COMFYUI_PATH || path.resolve(here, "..", "..", "..", "..");

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const MODEL_FIXTURE = [
    {
        name: "wosai-test-a.safetensors",
        base_model: "SDXL",
        fp_format: "fp16",
        is_nsfw: false,
        has_preview: false,
    },
    {
        name: "wosai-test-b.safetensors",
        base_model: "Pony",
        fp_format: "fp16",
        is_nsfw: true,
        has_preview: false,
    },
    {
        name: "wosai-test-c.safetensors",
        base_model: "SDXL",
        fp_format: "bf16",
        is_nsfw: false,
        has_preview: true,
    },
];

async function gotoClassic(page, marker) {
    await page.goto(`/?wosai_ui_test=${marker}`);
    await waitForWosai(page, [
        "WOSAI_BatchImageLoad",
        "WOSAI_ModelBrowser",
        "WOSAI_InteractiveCrop",
        "WOSAI_BrushMask",
        "WOSAI_PromptBatch",
        "WOSAI_VideoUpload",
        "WOSAI_SeedVault",
        "WOSAI_OmniSlider2D",
        "WOSAI_Reroute",
    ]);
}

test("batch image, prompt batch, and video widgets sync DOM state with serialized widgets", async ({ page }) => {
    await page.goto("/?wosai_ui_test=new-nodes-data");
    await waitForWosai(page, ["WOSAI_BatchImageLoad", "WOSAI_PromptBatch", "WOSAI_VideoUpload"]);
    const originalMode = await readNodes2Setting(page);
    await writeNodes2Setting(page, false);

    const videoName = `wosai_e2e_${Date.now()}.mp4`;
    let uploadedVideoPath = null;

    try {
        const result = await page.evaluate(async ({ pngBase64, videoName }) => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            const frames = async (count) => {
                for (let index = 0; index < count; index += 1) {
                    await new Promise((resolve) => requestAnimationFrame(resolve));
                }
            };
            const widget = (node, name) => node.widgets?.find((entry) => entry.name === name);
            const waitUntil = async (predicate, label, timeout = 5000) => {
                const started = Date.now();
                while (Date.now() - started < timeout) {
                    const value = predicate();
                    if (value) return value;
                    await new Promise((resolve) => setTimeout(resolve, 25));
                }
                throw new Error(`timed out waiting for ${label}`);
            };
            const apiModule = await import("/scripts/api.js");

            app.graph.clear();
            const batch = LiteGraph.createNode("WOSAI_BatchImageLoad");
            batch.pos = [100, 100];
            app.graph.add(batch);
            app.canvas?.setDirty?.(true, true);
            await frames(4);
            await new Promise((resolve) => setTimeout(resolve, 80));

            const batchRoot = document.querySelector(".wosai-batch");
            const batchWidget = widget(batch, "images_json");
            const bytes = Uint8Array.from(atob(pngBase64), (char) => char.charCodeAt(0));
            const imageFile = new File([bytes], "wosai-e2e-batch.png", { type: "image/png" });
            const uploadResult = await batch.onDroppedFiles([imageFile]);
            const uploadedMetas = JSON.parse(batchWidget.value || "[]");
            const cardCountAfterUpload = batchRoot.querySelectorAll(".wosai-batch-item").length;
            const firstThumb = batchRoot.querySelector("figure img")?.getAttribute("src") || "";
            batchRoot.querySelectorAll(".wosai-batch-toolbar button")[1].click();
            const clearedMetas = JSON.parse(batchWidget.value || "[]");
            const cardCountAfterClear = batchRoot.querySelectorAll(".wosai-batch-item").length;

            app.graph.clear();
            const promptBatch = LiteGraph.createNode("WOSAI_PromptBatch");
            promptBatch.pos = [100, 100];
            app.graph.add(promptBatch);
            app.canvas?.setDirty?.(true, true);
            await frames(4);
            await new Promise((resolve) => setTimeout(resolve, 80));

            const promptRoot = document.querySelector(".wosai-pbatch");
            const editor = promptRoot.querySelector(".wosai-pbatch-editor");
            editor.value = "alpha\nbeta\ngamma";
            editor.dispatchEvent(new Event("input", { bubbles: true }));
            const promptsJson = JSON.parse(widget(promptBatch, "prompts_json").value);
            const promptCount = promptRoot.querySelector(".wosai-pbatch-count").textContent;
            widget(promptBatch, "auto_increment").value = true;
            widget(promptBatch, "index").value = 0;
            apiModule.api.dispatchEvent(new CustomEvent("executed", {
                detail: { node: promptBatch.id, output: { index: 1, total: 3 } },
            }));
            const indexAfterFirst = widget(promptBatch, "index").value;
            apiModule.api.dispatchEvent(new CustomEvent("executed", {
                detail: { node: promptBatch.id, output: { index: 2, total: 3 } },
            }));
            const indexAfterWrap = widget(promptBatch, "index").value;

            app.graph.clear();
            const videoNode = LiteGraph.createNode("WOSAI_VideoUpload");
            videoNode.pos = [100, 100];
            app.graph.add(videoNode);
            app.canvas?.setDirty?.(true, true);
            await frames(4);
            await new Promise((resolve) => setTimeout(resolve, 80));

            const videoRoot = document.querySelector(".wosai-video");
            const videoWidget = widget(videoNode, "video");
            // Leftover videos in input/wosai_videos become the combo default;
            // reset so waitUntil detects the upload instead of a stale value.
            videoWidget.value = "";
            const videoFile = new File([new Uint8Array([0, 1, 2, 3, 4])], videoName, { type: "video/mp4" });
            const transfer = new DataTransfer();
            transfer.items.add(videoFile);
            videoRoot.dispatchEvent(new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                dataTransfer: transfer,
            }));
            const uploadedRelative = await waitUntil(
                () => {
                    const value = String(videoWidget.value || "");
                    return value.startsWith("wosai_videos/") ? value : null;
                },
                "video upload",
            );

            const invalidTransfer = new DataTransfer();
            invalidTransfer.items.add(new File(["not a video"], "wosai-invalid.txt", { type: "text/plain" }));
            videoRoot.dispatchEvent(new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                dataTransfer: invalidTransfer,
            }));
            await new Promise((resolve) => setTimeout(resolve, 150));
            const statusAfterInvalid = videoRoot.querySelector(".wosai-video-status").textContent;
            const valueAfterInvalid = String(videoWidget.value || "");

            return {
                uploadResult,
                uploadedMetas,
                cardCountAfterUpload,
                firstThumb,
                clearedMetas,
                cardCountAfterClear,
                promptsJson,
                promptCount,
                indexAfterFirst,
                indexAfterWrap,
                uploadedRelative,
                videoWidgetValues: Array.isArray(videoWidget.options?.values)
                    ? videoWidget.options.values
                    : [],
                statusAfterInvalid,
                valueAfterInvalid,
            };
        }, { pngBase64: PNG_BASE64, videoName });

        uploadedVideoPath = result.uploadedRelative;

        expect(result.uploadResult).toBe(true);
        expect(result.uploadedMetas).toEqual([
            { filename: "wosai-e2e-batch.png", subfolder: "", type: "temp" },
        ]);
        expect(result.cardCountAfterUpload).toBe(1);
        expect(result.firstThumb).toContain("filename=wosai-e2e-batch.png");
        expect(result.clearedMetas).toEqual([]);
        expect(result.cardCountAfterClear).toBe(0);

        expect(result.promptsJson).toEqual(["alpha", "beta", "gamma"]);
        expect(result.promptCount).toContain("3");
        expect(result.indexAfterFirst).toBe(2);
        expect(result.indexAfterWrap).toBe(0);

        expect(result.uploadedRelative).toMatch(/^wosai_videos\/wosai_e2e_\d+\.mp4$/);
        expect(result.videoWidgetValues).toContain(result.uploadedRelative);
        expect(result.valueAfterInvalid).toBe(result.uploadedRelative);
        expect(result.statusAfterInvalid).toBeTruthy();
        expect(result.statusAfterInvalid).not.toBe(result.uploadedRelative);
    } finally {
        await writeNodes2Setting(page, originalMode);
        if (uploadedVideoPath) {
            const target = path.join(comfyRoot, "input", ...uploadedVideoPath.split("/"));
            await fs.unlink(target).catch(() => {});
        }
    }
});

test("brush mask, interactive crop dialog, and 2D slider respond to real pointer input", async ({ page }) => {
    await page.goto("/?wosai_ui_test=new-nodes-pointer");
    await waitForWosai(page, ["WOSAI_BrushMask", "WOSAI_InteractiveCrop", "WOSAI_OmniSlider2D"]);
    const originalMode = await readNodes2Setting(page);
    await writeNodes2Setting(page, false);

    try {
        // 1) Brush mask: drag inside the canvas, then clear.
        const brushBox = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            app.graph.clear();
            const node = LiteGraph.createNode("WOSAI_BrushMask");
            node.pos = [100, 100];
            app.graph.add(node);
            app.canvas?.setDirty?.(true, true);
            for (let index = 0; index < 4; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
            const root = document.querySelector(".wosai-ie-brush");
            const canvas = root.querySelector(".wosai-ie-canvas");
            return {
                nodeId: node.id,
                root: root.getBoundingClientRect().toJSON(),
                canvas: canvas.getBoundingClientRect().toJSON(),
                ranges: root.querySelectorAll('input[type="range"]').length,
                buttons: root.querySelectorAll("button").length,
            };
        });
        expect(brushBox.root.width).toBeGreaterThan(0);
        expect(brushBox.canvas.width).toBeGreaterThan(0);
        expect(brushBox.canvas.left).toBeGreaterThanOrEqual(brushBox.root.left - 1);
        expect(brushBox.canvas.right).toBeLessThanOrEqual(brushBox.root.right + 1);
        expect(brushBox.canvas.bottom).toBeLessThanOrEqual(brushBox.root.bottom + 1);
        expect(brushBox.buttons).toBe(1);
        expect(brushBox.ranges).toBe(1);

        const startX = brushBox.canvas.left + brushBox.canvas.width * 0.2;
        const startY = brushBox.canvas.top + brushBox.canvas.height * 0.3;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(
            brushBox.canvas.left + brushBox.canvas.width * 0.6,
            brushBox.canvas.top + brushBox.canvas.height * 0.7,
            { steps: 6 },
        );
        await page.mouse.up();
        await page.waitForTimeout(80);

        const brushState = await page.evaluate(async (nodeId) => {
            const node = globalThis.app.graph.getNodeById(nodeId);
            const widget = (name) => node.widgets?.find((entry) => entry.name === name);
            const strokes = JSON.parse(widget("strokes_json").value || "[]");
            const range = document.querySelector(".wosai-ie-brush input[type=range]");
            range.value = "40";
            range.dispatchEvent(new Event("input", { bubbles: true }));
            document.querySelector(".wosai-ie-brush button").click();
            const cleared = JSON.parse(widget("strokes_json").value || "[]");
            return {
                strokes,
                brushSize: widget("brush_size").value,
                cleared,
            };
        }, brushBox.nodeId);
        expect(brushState.strokes.length).toBe(1);
        expect(brushState.strokes[0].length).toBeGreaterThan(2);
        for (const [x, y] of brushState.strokes[0]) {
            expect(x).toBeGreaterThanOrEqual(0);
            expect(x).toBeLessThanOrEqual(1);
            expect(y).toBeGreaterThanOrEqual(0);
            expect(y).toBeLessThanOrEqual(1);
        }
        expect(brushState.brushSize).toBe(40);
        expect(brushState.cleared).toEqual([]);

        // 2) Interactive crop dialog: draw a box, confirm, then reopen and cancel.
        const cropSetup = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            const apiModule = await import("/scripts/api.js");
            app.graph.clear();
            const node = LiteGraph.createNode("WOSAI_InteractiveCrop");
            node.pos = [100, 100];
            app.graph.add(node);
            app.canvas?.setDirty?.(true, true);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            apiModule.api.dispatchEvent(new CustomEvent("wosai_interactive_init", {
                detail: { node_id: String(node.id), width: 400, height: 200 },
            }));
            const dialog = document.querySelector(".wosai-ie-backdrop");
            const canvas = dialog?.querySelector(".wosai-ie-canvas");
            return {
                nodeId: node.id,
                dialog: Boolean(dialog),
                canvas: canvas ? canvas.getBoundingClientRect().toJSON() : null,
            };
        });
        expect(cropSetup.dialog).toBe(true);
        expect(cropSetup.canvas.width).toBeGreaterThan(0);

        const dragStartX = cropSetup.canvas.left + cropSetup.canvas.width * 0.3;
        const dragStartY = cropSetup.canvas.top + cropSetup.canvas.height * 0.35;
        const dragEndX = cropSetup.canvas.left + cropSetup.canvas.width * 0.65;
        const dragEndY = cropSetup.canvas.top + cropSetup.canvas.height * 0.7;
        await page.mouse.move(dragStartX, dragStartY);
        await page.mouse.down();
        await page.mouse.move(dragEndX, dragEndY, { steps: 5 });
        await page.mouse.up();
        await page.waitForTimeout(80);
        await page.evaluate(() => {
            document.querySelector(".wosai-ie-actions button").click();
        });
        await page.waitForTimeout(120);

        const cropState = await page.evaluate(async (nodeId) => {
            const node = globalThis.app.graph.getNodeById(nodeId);
            const widget = node.widgets?.find((entry) => entry.name === "crop_json");
            const apiModule = await import("/scripts/api.js");
            const first = JSON.parse(widget.value || "{}");
            apiModule.api.dispatchEvent(new CustomEvent("wosai_interactive_init", {
                detail: { node_id: String(nodeId), width: 400, height: 200 },
            }));
            const reopened = Boolean(document.querySelector(".wosai-ie-backdrop"));
            document.querySelector(".wosai-ie-actions button:nth-child(2)").click();
            const afterCancel = Boolean(document.querySelector(".wosai-ie-backdrop"));
            return {
                first,
                afterCancel,
                reopened,
                valueAfterCancel: widget.value,
            };
        }, cropSetup.nodeId);
        expect(cropState.reopened).toBe(true);
        expect(cropState.afterCancel).toBe(false);
        expect(cropState.first.source_width).toBe(400);
        expect(cropState.first.source_height).toBe(200);
        expect(cropState.first.x).toBeGreaterThan(40);
        expect(cropState.first.x).toBeLessThan(90);
        expect(cropState.first.y).toBeGreaterThan(30);
        expect(cropState.first.y).toBeLessThan(80);
        expect(cropState.first.width).toBeGreaterThan(170);
        expect(cropState.first.width).toBeLessThan(230);
        expect(cropState.first.height).toBeGreaterThan(80);
        expect(cropState.first.height).toBeLessThan(130);

        // 3) OmniSlider 2D: drag pad, toggle config, switch float output type.
        const sliderSetup = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            app.graph.clear();
            const node = LiteGraph.createNode("WOSAI_OmniSlider2D");
            node.pos = [100, 100];
            app.graph.add(node);
            app.canvas?.setDirty?.(true, true);
            for (let index = 0; index < 4; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
            const pad = document.querySelector(".wosai-s2d-pad");
            return { nodeId: node.id, pad: pad.getBoundingClientRect().toJSON() };
        });
        expect(sliderSetup.pad.width).toBeGreaterThan(0);
        expect(sliderSetup.pad.height).toBeGreaterThan(0);
        await page.mouse.move(
            sliderSetup.pad.left + sliderSetup.pad.width * 0.25,
            sliderSetup.pad.top + sliderSetup.pad.height * 0.75,
        );
        await page.mouse.down();
        await page.mouse.up();
        await page.waitForTimeout(80);

        const sliderState = await page.evaluate((nodeId) => {
            const node = globalThis.app.graph.getNodeById(nodeId);
            const widget = (name) => node.widgets?.find((entry) => entry.name === name);
            const root = document.querySelector(".wosai-s2d");
            const readoutAfterPointer = root.querySelector(".wosai-s2d-readout").textContent;
            const knob = root.querySelector(".wosai-s2d-knob");
            const pointerValues = {
                Xi: widget("Xi").value,
                Yi: widget("Yi").value,
                knobLeft: knob.style.left,
                knobTop: knob.style.top,
            };
            root.querySelector(".wosai-s2d-toggle").click();
            const expanded = root.classList.contains("is-expanded");
            const configDisplay = getComputedStyle(root.querySelector(".wosai-s2d-config")).display;
            const fields = root.querySelectorAll(".wosai-s2d-field input");
            fields[1].value = "200";
            fields[1].dispatchEvent(new Event("change", { bubbles: true }));
            widget("isfloatX").value = 1;
            node._wosaiSlider2D?.syncFromWidget();
            return {
                pointerValues,
                readoutAfterPointer,
                expanded,
                configDisplay,
                config: JSON.parse(widget("config").value || "{}"),
                Xi: widget("Xi").value,
                Xf: widget("Xf").value,
                outputTypes: (node.outputs || []).map((port) => port.type),
            };
        }, sliderSetup.nodeId);
        expect(sliderState.pointerValues.Xi).toBe(256);
        expect(sliderState.pointerValues.Yi).toBe(768);
        expect(sliderState.pointerValues.knobLeft).toBe("25%");
        expect(sliderState.pointerValues.knobTop).toBe("75%");
        expect(sliderState.readoutAfterPointer).toContain("256");
        expect(sliderState.readoutAfterPointer).toContain("768");
        expect(sliderState.expanded).toBe(true);
        expect(sliderState.configDisplay).toBe("grid");
        expect(sliderState.config.maxX).toBe(200);
        expect(sliderState.Xi).toBe(200);
        expect(sliderState.Xf).toBe(200);
        expect(sliderState.outputTypes).toEqual(["FLOAT", "INT"]);
    } finally {
        await writeNodes2Setting(page, originalMode);
    }
});

test("model browser, seed vault, and directional reroute expose their UI flows", async ({ page }) => {
    let notesPost = null;
    await page.route(/\/wosai\/models\?type=/, (route) => route.fulfill({ json: MODEL_FIXTURE }));
    await page.route(/\/wosai\/model_notes\?/, async (route) => {
        if (route.request().method() === "POST") {
            notesPost = route.request().postDataJSON();
            await route.fulfill({ json: { ok: true } });
            return;
        }
        await route.fulfill({
            json: { items: [{ title: "wosai-test-a.safetensors", content: "existing note" }] },
        });
    });

    await gotoClassic(page, "new-nodes-menus");
    const originalMode = await readNodes2Setting(page);
    await writeNodes2Setting(page, false);

    try {
        // 1) Model browser: open dialog, filter, pick, and save notes.
        const dialogState = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            app.graph.clear();
            const node = LiteGraph.createNode("WOSAI_ModelBrowser");
            node.pos = [100, 100];
            app.graph.add(node);
            app.canvas?.setDirty?.(true, true);
            for (let index = 0; index < 4; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
            const browse = node.widgets?.find((widget) => widget.type === "button");
            if (!browse) throw new Error("Model Browser button widget missing");
            browse.callback();
            const waitUntil = async (predicate, label, timeout = 5000) => {
                const started = Date.now();
                while (Date.now() - started < timeout) {
                    const value = predicate();
                    if (value) return value;
                    await new Promise((resolve) => setTimeout(resolve, 25));
                }
                throw new Error(`timed out waiting for ${label}`);
            };
            const cards = () => [...document.querySelectorAll(".wosai-mb-card")];
            await waitUntil(() => cards().length === 2, "initial model cards");
            const initialNames = cards().map((card) => card.querySelector(".wosai-mb-name")?.textContent);
            const nsfwToggle = document.querySelector(".wosai-mb-filters input[type=checkbox]");
            nsfwToggle.click();
            await new Promise((resolve) => setTimeout(resolve, 40));
            const allNames = cards().map((card) => card.querySelector(".wosai-mb-name")?.textContent);
            const baseSelects = [...document.querySelectorAll(".wosai-mb-filters select")].map(
                (select) => [...select.options].map((option) => option.value),
            );
            const search = document.querySelector(".wosai-mb-filters input[type=search]");
            search.value = "test-b";
            search.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 40));
            const searched = cards().map((card) => card.querySelector(".wosai-mb-name")?.textContent);
            search.value = "";
            search.dispatchEvent(new Event("input", { bubbles: true }));
            const baseSelect = document.querySelectorAll(".wosai-mb-filters select")[0];
            baseSelect.value = "SDXL";
            baseSelect.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 40));
            const sdxl = cards().map((card) => card.querySelector(".wosai-mb-name")?.textContent);
            const previewCards = cards().filter((card) => card.querySelector(".wosai-mb-cover img")).length;
            baseSelect.value = "";
            baseSelect.dispatchEvent(new Event("change", { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 40));
            cards()[0].querySelector(".wosai-mb-actions button").click();
            const pickedValue = node.widgets.find((widget) => widget.name === "selected_model").value;
            const closedAfterPick = !document.querySelector(".wosai-mb-backdrop");
            browse.callback();
            await waitUntil(() => cards().length === 2, "reopened model cards");
            cards()[0].querySelectorAll(".wosai-mb-actions button")[1].click();
            const notesBox = await waitUntil(() => document.querySelector(".wosai-mb-notes"), "notes box");
            const notesText = notesBox.querySelector("textarea");
            const initialNotes = notesText.value;
            notesText.value = "updated note";
            notesBox.querySelector("button").click();
            await waitUntil(() => notesBox.querySelector("span")?.textContent, "notes save status");
            return {
                initialNames,
                allNames,
                baseSelects,
                searched,
                sdxl,
                previewCards,
                pickedValue,
                closedAfterPick,
                initialNotes,
            };
        });
        expect(dialogState.initialNames.sort()).toEqual([
            "wosai-test-a.safetensors",
            "wosai-test-c.safetensors",
        ]);
        expect(dialogState.allNames.sort()).toEqual([
            "wosai-test-a.safetensors",
            "wosai-test-b.safetensors",
            "wosai-test-c.safetensors",
        ]);
        expect(dialogState.baseSelects[0]).toEqual(["", "Pony", "SDXL"]);
        expect(dialogState.baseSelects[1]).toEqual(["", "bf16", "fp16"]);
        expect(dialogState.searched).toEqual(["wosai-test-b.safetensors"]);
        expect(dialogState.sdxl.sort()).toEqual([
            "wosai-test-a.safetensors",
            "wosai-test-c.safetensors",
        ]);
        expect(dialogState.previewCards).toBe(1);
        expect(dialogState.pickedValue).toBe("wosai-test-a.safetensors");
        expect(dialogState.closedAfterPick).toBe(true);
        expect(dialogState.initialNotes).toContain("existing note");
        expect(notesPost?.items?.[0]?.content).toBe("updated note");

        // 2) Seed vault: step, wrap, random, queue, history, executed event.
        const seedState = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            const apiModule = await import("/scripts/api.js");
            app.graph.clear();
            const node = LiteGraph.createNode("WOSAI_SeedVault");
            node.pos = [100, 100];
            app.graph.add(node);
            app.canvas?.setDirty?.(true, true);
            for (let index = 0; index < 4; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
            await new Promise((resolve) => setTimeout(resolve, 80));
            const widget = (name) => node.widgets?.find((entry) => entry.name === name);
            const widgetNames = node.widgets?.map((entry) => entry.name) ?? [];
            widget("min").value = 0;
            widget("max").value = 10;
            widget("seed").value = 10;
            node._wosaiSeed.syncFromWidget();
            const buttons = [...document.querySelectorAll(".wosai-seed-toolbar button")];
            buttons[2].click();
            const afterWrapUp = widget("seed").value;
            buttons[2].click();
            const afterIncrement = widget("seed").value;
            buttons[1].click();
            const afterDecrement = widget("seed").value;
            buttons[0].click();
            const randomValue = widget("seed").value;
            const historyBefore = [...node.properties.wosai_seed_history];
            let queueCalls = 0;
            const originalQueue = app.queuePrompt;
            app.queuePrompt = () => {
                queueCalls += 1;
            };
            try {
                buttons[3].click();
            } finally {
                app.queuePrompt = originalQueue;
            }
            widget("mode").value = "increment";
            apiModule.api.dispatchEvent(new CustomEvent("executed", {
                detail: {
                    node: node.id,
                    output: { wosai_seed_vault: [{ seed: 3, display_seed: 3, range: "0-10" }] },
                },
            }));
            const seedAfterIncrementEvent = widget("seed").value;
            widget("mode").value = "manual";
            apiModule.api.dispatchEvent(new CustomEvent("executed", {
                detail: { node: node.id, output: { seed: 12345 } },
            }));
            return {
                widgetNames,
                seedAfterIncrementEvent,
                afterWrapUp,
                afterIncrement,
                afterDecrement,
                randomValue,
                historyBefore,
                queueCalls,
                historyAfter: [...node.properties.wosai_seed_history],
                chips: document.querySelectorAll(".wosai-seed-chip").length,
            };
        });
        expect(seedState.afterWrapUp).toBe(0);
        expect(seedState.widgetNames).not.toContain("control_after_generate");
        expect(seedState.seedAfterIncrementEvent).toBe(3);
        expect(seedState.afterIncrement).toBe(1);
        expect(seedState.afterDecrement).toBe(0);
        expect(seedState.randomValue).toBeGreaterThanOrEqual(0);
        expect(seedState.randomValue).toBeLessThanOrEqual(10);
        expect(seedState.historyBefore.length).toBeGreaterThan(0);
        expect(seedState.historyBefore.length).toBeLessThanOrEqual(5);
        expect(seedState.queueCalls).toBe(1);
        expect(seedState.historyAfter[0]).toBe(12345);

        // 3) Directional reroute: menu presets, geometry, upstream type propagation.
        const rerouteState = await page.evaluate(async () => {
            const app = globalThis.app;
            const LiteGraph = globalThis.LiteGraph;
            app.graph.clear();
            const node = LiteGraph.createNode("WOSAI_Reroute");
            node.pos = [260, 160];
            app.graph.add(node);
            const source = LiteGraph.createNode("WOSAI_TextBox");
            source.pos = [100, 160];
            app.graph.add(source);
            app.canvas?.setDirty?.(true, true);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const link = source.connect(0, node, 0);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const typesAfterConnect = {
                input: node.inputs?.[0]?.type,
                output: node.outputs?.[0]?.type,
                linked: Boolean(link),
            };
            const defaultProps = { ...node.properties };
            const options = node.getExtraMenuOptions(app.canvas, []);
            const directionMenu = options.find((option) => Array.isArray(option.submenu));
            const presetCount = directionMenu?.submenu?.length ?? 0;
            directionMenu.submenu.find((item) => item.content === "↓")?.callback();
            const width = node.size[0];
            const height = node.size[1];
            return {
                resizable: node.resizable,
                defaultProps,
                presetCount,
                typesAfterConnect,
                afterDirections: {
                    input: { dir: node.inputs[0].dir, pos: [...node.inputs[0].pos] },
                    output: { dir: node.outputs[0].dir, pos: [...node.outputs[0].pos] },
                    props: {
                        input: node.properties.wosaiDirIn,
                        output: node.properties.wosaiDirOut,
                    },
                },
                size: [width, height],
            };
        });
        expect(rerouteState.resizable).toBe(false);
        expect(rerouteState.defaultProps.wosaiDirIn).toBe("LEFT");
        expect(rerouteState.defaultProps.wosaiDirOut).toBe("RIGHT");
        expect(rerouteState.presetCount).toBe(12);
        expect(rerouteState.typesAfterConnect.input).toBe("STRING");
        expect(rerouteState.typesAfterConnect.output).toBe("STRING");
        expect(rerouteState.typesAfterConnect.linked).toBe(true);
        expect(rerouteState.afterDirections.props).toEqual({ input: "UP", output: "DOWN" });
        expect(rerouteState.afterDirections.input.dir).toBe("UP");
        expect(rerouteState.afterDirections.input.pos).toEqual([rerouteState.size[0] / 2, 0]);
        expect(rerouteState.afterDirections.output.dir).toBe("DOWN");
        expect(rerouteState.afterDirections.output.pos).toEqual([
            rerouteState.size[0] / 2,
            rerouteState.size[1],
        ]);
    } finally {
        await writeNodes2Setting(page, originalMode);
    }
});
