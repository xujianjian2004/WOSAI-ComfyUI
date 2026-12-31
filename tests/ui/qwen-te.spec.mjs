import { test, expect } from "@playwright/test";
import { readNodes2Setting, settleFrames, waitForWosai, writeNodes2Setting } from "./comfy-test-helpers.mjs";

const I18N_MODULE_URL = "/extensions/WOSAI-ComfyUI/shared/i18n.js";

test("QwenTE nodes expose localized labels and combo display in both modes", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForWosai(page, [
        "WOSAI_QwenTEModelLoader",
        "WOSAI_QwenTEImageInfer",
        "WOSAI_QwenTEUnload",
    ]);
    const originalMode = await readNodes2Setting(page);
    const originalLang = await page.evaluate(async (url) => (await import(url)).getCurrentLang(), I18N_MODULE_URL);
    const setLang = async (language) => {
        await page.evaluate(async ({ url, next }) => {
            await (await import(url)).setLang(next);
            await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        }, { url: I18N_MODULE_URL, next: language });
    };
    try {
        for (const enabled of [false, true]) {
            await writeNodes2Setting(page, enabled);
            await page.waitForTimeout(300);
            await page.evaluate(() => {
                const graph = globalThis.app.graph;
                graph.clear();
                document.querySelectorAll('[data-slot="dialog-portal"]').forEach((el) => el.remove());
                const loader = globalThis.LiteGraph.createNode("WOSAI_QwenTEModelLoader");
                const infer = globalThis.LiteGraph.createNode("WOSAI_QwenTEImageInfer");
                const unload = globalThis.LiteGraph.createNode("WOSAI_QwenTEUnload");
                graph.add(loader);
                graph.add(infer);
                graph.add(unload);
                loader.setPos?.(40, 40);
                infer.setPos?.(460, 40);
                unload.setPos?.(880, 40);
                const modelSlot = infer.inputs.findIndex((input) => input.name === "model");
                loader.connect(0, infer, modelSlot);
                globalThis.__qwen = { loader, infer, unload };
            });
            await settleFrames(page, 8);
            await page.waitForTimeout(400);

            const info = await page.evaluate(() => {
                const { loader, infer, unload } = globalThis.__qwen;
                const widget = (node, name) => node.widgets.find((item) => item.name === name);
                const optionLabel = (node, name, value) => widget(node, name)?.options?.getOptionLabel?.(value);
                return {
                    loaderLabels: {
                        family: widget(loader, "model_family")?.label,
                        main: widget(loader, "main_model")?.label,
                        flash: widget(loader, "flash_attention")?.label,
                    },
                    loaderOptions: {
                        kvDefault: optionLabel(loader, "cache_type_k", "default"),
                        kvQ8: optionLabel(loader, "cache_type_k", "q8_0"),
                        flashDefault: optionLabel(loader, "flash_attention", "default"),
                        flashOn: optionLabel(loader, "flash_attention", "on"),
                        reasoning: optionLabel(loader, "reasoning_effort", "xhigh"),
                        none: optionLabel(loader, "mmproj", "none"),
                    },
                    inferLabels: {
                        mode: widget(infer, "input_mode")?.label,
                        prompt: widget(infer, "prompt")?.label,
                    },
                    inferOptions: {
                        image: optionLabel(infer, "input_mode", "image"),
                        frames: optionLabel(infer, "input_mode", "frames"),
                        video: optionLabel(infer, "input_mode", "video"),
                        text: optionLabel(infer, "input_mode", "text"),
                    },
                    loaderWidgetCount: loader.widgets.length,
                    inferWidgetCount: infer.widgets.length,
                    inferInputNames: infer.inputs.filter((input) => !input.widget).map((input) => input.name),
                    unloadInputNames: unload.inputs.map((input) => input.name),
                    unloadOutputCount: unload.outputs.length,
                    inferConnectedModel: Boolean(infer.inputs.find((input) => input.name === "model")?.link),
                };
            });
            expect(info.loaderWidgetCount).toBe(16);
            expect(info.inferWidgetCount).toBe(16);
            expect(info.inferInputNames).toEqual(
                ["model", "skill_loader", "image", "image_2", "image_3", "image_4", "image_5", "image_6", "image_7", "image_8"],
            );
            expect(info.unloadInputNames).toEqual(["any_input"]);
            expect(info.unloadOutputCount).toBe(1);
            expect(info.inferConnectedModel).toBe(true);

            if (originalLang === "en") {
                await setLang("zh");
            }
            const zhInfo = await page.evaluate(() => {
                const { loader, infer } = globalThis.__qwen;
                const widget = (node, name) => node.widgets.find((item) => item.name === name);
                return {
                    family: widget(loader, "model_family")?.label,
                    main: widget(loader, "main_model")?.label,
                    flashLabel: widget(loader, "flash_attention")?.label,
                    modeLabel: widget(infer, "input_mode")?.label,
                    kvDefault: widget(loader, "cache_type_k")?.options?.getOptionLabel?.("default"),
                    flashDefault: widget(loader, "flash_attention")?.options?.getOptionLabel?.("default"),
                    flashOn: widget(loader, "flash_attention")?.options?.getOptionLabel?.("on"),
                    reasoning: widget(loader, "reasoning_effort")?.options?.getOptionLabel?.("xhigh"),
                    none: widget(loader, "mmproj")?.options?.getOptionLabel?.("none"),
                    modeFrames: widget(infer, "input_mode")?.options?.getOptionLabel?.("frames"),
                    modeText: widget(infer, "input_mode")?.options?.getOptionLabel?.("text"),
                };
            });
            expect(zhInfo.family).toBe("模型系列");
            expect(zhInfo.main).toBe("主模型");
            expect(zhInfo.flashLabel).toBe("Flash Attention");
            expect(zhInfo.modeLabel).toBe("输入模式");
            expect(zhInfo.kvDefault).toBe("默认 (F16)");
            expect(zhInfo.flashDefault).toBe("不开启");
            expect(zhInfo.flashOn).toBe("开启");
            expect(zhInfo.reasoning).toBe("极高（质量优先）");
            expect(zhInfo.none).toBe("无");
            expect(zhInfo.modeFrames).toBe("逐帧");
            expect(zhInfo.modeText).toBe("文本");

            if (enabled) {
                await page.evaluate(() => {
                    const { infer } = globalThis.__qwen;
                    infer.widgets.find((item) => item.name === "input_mode").value = "frames";
                    infer.setDirtyCanvas?.(true, true);
                });
                await settleFrames(page, 4);
                const hostText = await page.evaluate(() => (
                    document.querySelector(`[data-node-id="${globalThis.__qwen.infer.id}"]`)?.innerText || ""
                ));
                expect(hostText).toContain("逐帧");
            }

            await setLang("en");
            const enInfo = await page.evaluate(() => {
                const { loader, infer } = globalThis.__qwen;
                const widget = (node, name) => node.widgets.find((item) => item.name === name);
                return {
                    family: widget(loader, "model_family")?.label,
                    main: widget(loader, "main_model")?.label,
                    modeLabel: widget(infer, "input_mode")?.label,
                    kvDefault: widget(loader, "cache_type_k")?.options?.getOptionLabel?.("default"),
                    flashDefault: widget(loader, "flash_attention")?.options?.getOptionLabel?.("default"),
                    reasoning: widget(loader, "reasoning_effort")?.options?.getOptionLabel?.("xhigh"),
                    modeFrames: widget(infer, "input_mode")?.options?.getOptionLabel?.("frames"),
                    modeText: widget(infer, "input_mode")?.options?.getOptionLabel?.("text"),
                };
            });
            expect(enInfo.family).toBe("Model family");
            expect(enInfo.main).toBe("Main model");
            expect(enInfo.modeLabel).toBe("Input mode");
            expect(enInfo.kvDefault).toBe("Default (F16)");
            expect(enInfo.flashDefault).toBe("Leave default");
            expect(enInfo.reasoning).toBe("Extra high (quality)");
            expect(enInfo.modeFrames).toBe("Per frame");
            expect(enInfo.modeText).toBe("Text");
            if (enabled) {
                await settleFrames(page, 4);
                const hostText = await page.evaluate(() => (
                    document.querySelector(`[data-node-id="${globalThis.__qwen.infer.id}"]`)?.innerText || ""
                ));
                expect(hostText).toContain("Per frame");
            }
            await setLang(originalLang);
        }
        expect(errors.filter((message) => /qwen|QwenTE|WOSAI_Qwen/.test(message))).toEqual([]);
    } finally {
        await writeNodes2Setting(page, originalMode);
        await setLang(originalLang);
    }
});
