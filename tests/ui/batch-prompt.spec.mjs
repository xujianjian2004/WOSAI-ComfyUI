import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
    readNodes2Setting,
    settleFrames,
    waitForWosai,
    writeNodes2Setting,
} from "./comfy-test-helpers.mjs";

const I18N_MODULE_URL = "/extensions/WOSAI-ComfyUI/shared/i18n.js";

test("batch prompt cards, imports, settings and queueing", async ({ page }) => {
    const prompts = [];
    const deletes = [];
    const dialogs = [];
    page.on("dialog", (dialog) => {
        dialogs.push(dialog.message());
        dialog.dismiss().catch(() => {});
    });
    const isEndpoint = (pathname, name) => pathname === `/${name}` || pathname === `/api/${name}`;
    await page.route((url) => isEndpoint(url.pathname, "prompt"), async (route) => {
        if (route.request().method() !== "POST") return route.continue();
        const body = JSON.parse(route.request().postData() || "{}");
        prompts.push(body);
        const id = `mock-${prompts.length}`;
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ prompt_id: id, number: prompts.length, node_errors: {} }),
        });
    });
    await page.route((url) => isEndpoint(url.pathname, "queue"), async (route) => {
        const request = route.request();
        if (request.method() === "POST") {
            const body = JSON.parse(request.postData() || "{}");
            if (Array.isArray(body.delete)) deletes.push(...body.delete);
            await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
            return;
        }
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ queue_running: [], queue_pending: [] }),
        });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForWosai(page, ["WOSAI_BatchPrompt", "WOSAI_BatchEnhancedSettings"]);
    await page.evaluate(() => {
        document.querySelectorAll('[data-slot="dialog-portal"]').forEach((el) => el.remove());
        const graph = globalThis.app.graph;
        const promptNode = globalThis.LiteGraph.createNode("WOSAI_BatchPrompt");
        const settingsNode = globalThis.LiteGraph.createNode("WOSAI_BatchEnhancedSettings");
        const unrelated = globalThis.LiteGraph.createNode("WOSAI_LogicSwitch");
        graph.add(promptNode);
        graph.add(settingsNode);
        graph.add(unrelated);
        promptNode.setPos?.(40, 40);
        settingsNode.setPos?.(720, 40);
        unrelated.setPos?.(720, 420);
        const inputIndex = promptNode.inputs.findIndex((input) => input.name === "enhanced_settings");
        settingsNode.connect(0, promptNode, inputIndex);
        globalThis.__bp = { promptNode, settingsNode, unrelated };
    });
    await settleFrames(page, 6);
    await page.waitForTimeout(300);

    const panel = page.locator(".wosai-bp-panel");
    const grid = panel.locator(".wosai-bp-grid");
    const cards = grid.locator(".wosai-bp-card");
    const status = panel.locator(".wosai-bp-status");
    const info = panel.locator(".wosai-bp-info");
    const importInput = panel.locator(".wosai-bp-import-input");
    const btn = (locator, text) => locator.locator("button", { hasText: text });
    const readWidgets = () => page.evaluate(() => {
        const promptNode = globalThis.__bp.promptNode;
        const settingsNode = globalThis.__bp.settingsNode;
        const read = (node, name) => node.widgets.find((w) => w.name === name)?.value;
        return {
            prompts: read(promptNode, "prompts_json"),
            index: read(promptNode, "index"),
            maxTasks: read(promptNode, "max_tasks"),
            scope: read(settingsNode, "execution_scope"),
            start: read(settingsNode, "start_number"),
            interval: read(settingsNode, "interval_seconds"),
            random: read(settingsNode, "random_order"),
        };
    });

    // 初始状态
    await expect(panel).toBeVisible();
    await expect(cards).toHaveCount(0);
    await expect(panel.locator(".wosai-bp-empty")).toBeVisible();
    await expect(status).toHaveText("准备就绪");
    await expect(info).toHaveText("共 0 条，当前第 0 条");
    await expect(page.locator(".wosai-bp-settings-panel")).toBeVisible();

    // 导入文本（替换）
    await btn(panel, "导入文本").click();
    await expect(importInput).toBeVisible();
    await importInput.fill("first\n2. second\n- third");
    await btn(panel, "替换导入").click();
    await expect(cards).toHaveCount(3);
    const cardValues = () => cards.locator("textarea").evaluateAll((els) => els.map((el) => el.value));
    await expect.poll(cardValues).toEqual(["first", "second", "third"]);
    await expect(info).toHaveText("共 3 条，当前第 1 条");
    expect(JSON.parse((await readWidgets()).prompts)).toEqual(["first", "second", "third"]);

    // 追加导入
    await importInput.fill("fourth");
    await btn(panel, "追加导入").click();
    await expect(cards).toHaveCount(4);
    await expect(cards.locator("textarea").nth(3)).toHaveValue("fourth");

    // 编辑卡片并同步到隐藏控件
    await cards.locator("textarea").nth(1).fill("second edited");
    await cards.locator("textarea").nth(1).blur();
    await expect.poll(async () => JSON.parse((await readWidgets()).prompts)[1])
        .toBe("second edited");

    // 新增空卡片 / 删除为空卡片（保留空位并撤销）
    await btn(panel, "新增卡片").click();
    await expect(cards).toHaveCount(5);
    expect((await readWidgets()).index).toBe(4);
    await cards.nth(4).locator("button", { hasText: "删" }).click();
    await expect(cards).toHaveCount(4);
    const deleteToast = page.locator(".wosai-toast").last();
    await expect(deleteToast).toContainText("已删除第 5 条");
    await deleteToast.locator(".wosai-toast-action").click();
    await expect(cards).toHaveCount(5);
    await expect(cards.locator("textarea").nth(3)).toHaveValue("fourth");
    // 删除刚才恢复出来的空卡片，回到 4 条
    await cards.nth(4).locator("button", { hasText: "删" }).click();
    await expect(cards).toHaveCount(4);
    // 删除第 4 条，保留前 3 条做队列测试
    await cards.nth(3).locator("button", { hasText: "删" }).click();
    await expect(cards).toHaveCount(3);

    // 上移 / 下移与单选
    await cards.nth(2).locator("button", { hasText: "↑" }).click();
    await expect.poll(cardValues).toEqual(["first", "third", "second edited"]);
    // 选中第 3 条（内容为 second edited）
    await btn(cards.nth(2), "单选").click();
    await expect(status).toContainText("已单选第 3 条");
    await expect(cards.nth(2)).toHaveClass(/is-active/);
    expect((await readWidgets()).index).toBe(2);

    // TXT 按行导入
    const chooserPromise = page.waitForEvent("filechooser");
    await btn(panel, "txt分割导入").click();
    const splitChooser = await chooserPromise;
    await splitChooser.setFiles({
        name: "lines.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("fifth\n\nsixth"),
    });
    await expect(cards).toHaveCount(5);
    await expect(cards.locator("textarea").nth(3)).toHaveValue("fifth");
    await expect(cards.locator("textarea").nth(4)).toHaveValue("sixth");
    await expect(status).toContainText("txt分割导入 2 条");

    // TXT 文件夹导入
    const folder = await fs.mkdtemp(path.join(os.tmpdir(), "wosai-bp-"));
    await fs.writeFile(path.join(folder, "b.txt"), "folder b", "utf8");
    await fs.writeFile(path.join(folder, "a.txt"), "folder a", "utf8");
    try {
        const folderChooserPromise = page.waitForEvent("filechooser");
        await btn(panel, "导入txt文件夹").click();
        const folderChooser = await folderChooserPromise;
        await folderChooser.setFiles(folder);
        await expect(cards).toHaveCount(7);
        await expect(cards.locator("textarea").nth(5)).toHaveValue("folder a");
        await expect(cards.locator("textarea").nth(6)).toHaveValue("folder b");
        await expect(status).toContainText("已导入 2 个 txt 提示词");
    } finally {
        await fs.rm(folder, { recursive: true, force: true });
    }

    // 清空 + 撤销
    await btn(panel, "清空").click();
    await expect(cards).toHaveCount(0);
    const clearToast = page.locator(".wosai-toast").last();
    await expect(clearToast).toContainText("已清空 7 条提示词");
    await clearToast.locator(".wosai-toast-action").click();
    await expect(cards).toHaveCount(7);
    await btn(panel, "清空").click();
    await expect(cards).toHaveCount(0);
    // 重新导入 3 条做队列测试
    await importInput.fill("first\nsecond edited\nthird");
    await btn(panel, "替换导入").click();
    await expect(cards).toHaveCount(3);

    // 设置节点：输入归一化与范围选择
    const settingsPanel = page.locator(".wosai-bp-settings-panel");
    const intervalInput = settingsPanel.locator("input[type='number']").nth(0);
    const startInput = settingsPanel.locator("input[type='number']").nth(1);
    const randomInput = settingsPanel.locator("input[type='checkbox']");
    await intervalInput.fill("-5");
    await intervalInput.blur();
    await expect(intervalInput).toHaveValue("0");
    await startInput.fill("0");
    await startInput.blur();
    await expect(startInput).toHaveValue("1");
    expect((await readWidgets()).interval).toBe(0);
    expect((await readWidgets()).start).toBe(1);
    await randomInput.check();
    expect((await readWidgets()).random).toBe(true);
    await randomInput.uncheck();
    await btn(settingsPanel, "执行整个工作流").click();
    expect((await readWidgets()).scope).toBe("full_workflow");
    await expect(btn(settingsPanel, "执行整个工作流")).toHaveClass(/is-active/);
    await btn(settingsPanel, "只执行当前线").click();
    expect((await readWidgets()).scope).toBe("current_line");

    // 单选执行
    await btn(cards.nth(1), "单选").click();
    await btn(panel, "单选执行").click();
    await expect.poll(() => prompts.length).toBe(1);
    const promptId = await page.evaluate(() => String(globalThis.__bp.promptNode.id));
    const unrelatedId = await page.evaluate(() => String(globalThis.__bp.unrelated.id));
    const settingsId = await page.evaluate(() => String(globalThis.__bp.settingsNode.id));
    expect(prompts[0].prompt[promptId].inputs.index).toBe(1);
    expect(prompts[0].prompt[promptId].inputs.prompts_json).toContain("second edited");
    await expect(status).toContainText("已提交第 2 条提示词");
    // 只执行当前线：不相关节点被裁剪；连接的增强设置作为祖先生存
    expect(prompts[0].prompt[promptId]).toBeTruthy();
    expect(prompts[0].prompt[settingsId]).toBeTruthy();
    expect(prompts[0].prompt[unrelatedId]).toBeUndefined();

    // 批量执行（当前线，按顺序）
    prompts.length = 0;
    await btn(panel, "批量执行").click();
    await expect(status).toContainText("完成提交 3/3");
    expect(prompts.length).toBe(3);
    expect(prompts.map((body) => body.prompt[promptId].inputs.index)).toEqual([0, 1, 2]);
    expect(prompts.every((body) => body.prompt[unrelatedId] === undefined)).toBe(true);

    // 整个工作流 + 从指定编号开始
    prompts.length = 0;
    await btn(settingsPanel, "执行整个工作流").click();
    await startInput.fill("2");
    await startInput.blur();
    expect((await readWidgets()).start).toBe(2);
    await btn(panel, "批量执行").click();
    await expect(status).toContainText("完成提交 2/2");
    expect(prompts.length).toBe(2);
    expect(prompts.map((body) => body.prompt[promptId].inputs.index)).toEqual([1, 2]);
    expect(prompts.every((body) => body.prompt[unrelatedId])).toBe(true);

    // 最大任务数：面板内联确认（不使用原生 confirm）
    await startInput.fill("1");
    await startInput.blur();
    await btn(settingsPanel, "只执行当前线").click();
    const maxInput = panel.locator(".wosai-bp-number");
    await maxInput.fill("1");
    await maxInput.blur();
    expect((await readWidgets()).maxTasks).toBe(1);
    prompts.length = 0;
    await btn(panel, "批量执行").click();
    const confirmBox = panel.locator(".wosai-bp-confirm");
    await expect(confirmBox).toBeVisible();
    await expect(confirmBox).toContainText("超过最大任务数 1");
    expect(prompts.length).toBe(0);
    await btn(confirmBox, "取消").click();
    await expect(confirmBox).toBeHidden();
    await expect(status).toHaveText("已取消批量提交");
    expect(prompts.length).toBe(0);
    await btn(panel, "批量执行").click();
    await expect(confirmBox).toBeVisible();
    await btn(confirmBox, "继续提交").click();
    await expect.poll(() => prompts.length).toBe(3);
    await expect(status).toContainText("完成提交 3/3");
    expect(dialogs).toEqual([]);

    // 停止执行：清理已提交与未执行队列
    prompts.length = 0;
    deletes.length = 0;
    await maxInput.fill("5");
    await maxInput.blur();
    await intervalInput.fill("0.5");
    await intervalInput.blur();
    expect((await readWidgets()).interval).toBe(0.5);
    await btn(panel, "批量执行").click();
    await expect.poll(() => prompts.length).toBe(1);
    await btn(panel, "停止执行").click();
    await expect.poll(() => deletes.length).toBeGreaterThan(0);
    expect(deletes).toContain("mock-1");
    await expect(status).toContainText("已停止");
    expect(dialogs).toEqual([]);
});

test("batch prompt layout, restored workflow values and cleanup in both modes", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForWosai(page, ["WOSAI_BatchPrompt", "WOSAI_BatchEnhancedSettings"]);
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
                const promptNode = globalThis.LiteGraph.createNode("WOSAI_BatchPrompt");
                const settingsNode = globalThis.LiteGraph.createNode("WOSAI_BatchEnhancedSettings");
                graph.add(promptNode);
                graph.add(settingsNode);
                promptNode.setPos?.(40, 40);
                settingsNode.setPos?.(740, 40);
                const inputIndex = promptNode.inputs.findIndex((input) => input.name === "enhanced_settings");
                settingsNode.connect(0, promptNode, inputIndex);
                globalThis.__bp = { promptNode, settingsNode };
            });
            await settleFrames(page, 8);
            await page.waitForTimeout(400);
            const panel = page.locator(".wosai-bp-panel");
            await panel.locator("button", { hasText: "导入文本" }).click();
            await panel.locator(".wosai-bp-import-input").fill("alpha\nbeta\ngamma");
            await panel.locator("button", { hasText: "替换导入" }).click();
            await expect(panel.locator(".wosai-bp-card")).toHaveCount(3);
            await settleFrames(page, 4);

            const metrics = await page.evaluate(() => {
                const toRect = (el) => {
                    if (!el) return null;
                    const r = el.getBoundingClientRect();
                    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
                };
                const panelEl = document.querySelector(".wosai-bp-panel");
                const settingsEl = document.querySelector(".wosai-bp-settings-panel");
                const promptNode = globalThis.__bp.promptNode;
                const settingsNode = globalThis.__bp.settingsNode;
                return {
                    panel: toRect(panelEl),
                    promptHost: toRect(document.querySelector(`[data-node-id="${promptNode.id}"]`)),
                    settings: toRect(settingsEl),
                    settingsHost: toRect(document.querySelector(`[data-node-id="${settingsNode.id}"]`)),
                    panelOverflow: panelEl.scrollWidth - panelEl.clientWidth,
                    settingsOverflow: settingsEl.scrollWidth - settingsEl.clientWidth,
                    toolbarButtons: [...panelEl.querySelectorAll(".wosai-bp-bar button")].map((button) => ({
                        text: button.textContent,
                        disabled: button.disabled,
                        rect: toRect(button),
                    })),
                    scopeButtons: [...settingsEl.querySelectorAll(".wosai-bp-segment")].map((button) => ({
                        text: button.textContent,
                        rect: toRect(button),
                    })),
                };
            });
            expect(metrics.panel).toBeTruthy();
            expect(metrics.panelOverflow).toBeLessThanOrEqual(1);
            expect(metrics.settingsOverflow).toBeLessThanOrEqual(1);
            const toolbarTops = metrics.toolbarButtons.map((button) => button.rect.top);
            expect(Math.max(...toolbarTops) - Math.min(...toolbarTops)).toBeLessThanOrEqual(2);
            for (const button of metrics.toolbarButtons) {
                expect(button.rect.width).toBeGreaterThan(16);
                expect(button.rect.height).toBeGreaterThan(14);
                expect(button.rect.right).toBeLessThanOrEqual(metrics.panel.right + 1);
            }
            const scopeTops = metrics.scopeButtons.map((button) => button.rect.top);
            expect(scopeTops.length).toBe(2);
            expect(Math.max(...scopeTops) - Math.min(...scopeTops)).toBeLessThanOrEqual(2);
            for (const button of metrics.scopeButtons) {
                expect(button.rect.right).toBeLessThanOrEqual(metrics.settings.right + 1);
            }
            if (enabled) {
                expect(metrics.promptHost).toBeTruthy();
                expect(metrics.panel.left).toBeGreaterThanOrEqual(metrics.promptHost.left - 2);
                expect(metrics.panel.right).toBeLessThanOrEqual(metrics.promptHost.right + 2);
                expect(metrics.panel.bottom).toBeLessThanOrEqual(metrics.promptHost.bottom + 2);
                expect(metrics.settingsHost).toBeTruthy();
                expect(metrics.settings.bottom).toBeLessThanOrEqual(metrics.settingsHost.bottom + 2);
            }

            // 语言切换即时刷新按钮与标签
            await setLang("en");
            await expect(panel.locator("button", { hasText: "Run Batch" })).toBeVisible();
            await expect(panel.locator("button", { hasText: "Run Selected" })).toBeVisible();
            await expect(panel.locator("button", { hasText: "Add Card" })).toBeVisible();
            await expect(panel.locator(".wosai-bp-textarea").first()).toHaveAttribute("aria-label", "Prompt #1");
            await expect(page.locator(".wosai-bp-settings-panel button", { hasText: "Current line only" })).toBeVisible();
            await setLang(originalLang);
            await expect(panel.locator("button", { hasText: "批量执行" })).toBeVisible();
            await expect(page.locator(".wosai-bp-settings-panel button", { hasText: "只执行当前线" })).toBeVisible();
        }

        // 反序列化恢复与旧中文枚举归一化；节点删除清理 DOM
        await writeNodes2Setting(page, false);
        await page.evaluate(() => {
            const graph = globalThis.app.graph;
            graph.clear();
            const loadedPrompt = globalThis.LiteGraph.createNode("WOSAI_BatchPrompt");
            const loadedSettings = globalThis.LiteGraph.createNode("WOSAI_BatchEnhancedSettings");
            loadedPrompt.configure({
                widgets_values: [JSON.stringify(["restored a", "restored b"]), 1, 25],
            });
            loadedSettings.configure({
                // 兼容旧版中文执行范围值
                widgets_values: [1.5, 2, true, "\u53ea\u6267\u884c\u5f53\u524d\u7ebf"],
            });
            graph.add(loadedPrompt);
            graph.add(loadedSettings);
            loadedPrompt.setPos?.(40, 40);
            loadedSettings.setPos?.(740, 40);
            globalThis.__loaded = { loadedPrompt, loadedSettings };
        });
        await settleFrames(page, 6);
        await expect(page.locator(".wosai-bp-card textarea")).toHaveCount(2);
        await expect.poll(() => page.locator(".wosai-bp-card textarea").evaluateAll((els) => els.map((el) => el.value)))
            .toEqual(["restored a", "restored b"]);
        await expect(page.locator(".wosai-bp-info")).toHaveText("共 2 条，当前第 2 条");
        await expect(page.locator(".wosai-bp-panel .wosai-bp-number")).toHaveValue("25");
        const settingsValues = await page.evaluate(() => {
            const node = globalThis.__loaded.loadedSettings;
            const read = (name) => node.widgets.find((w) => w.name === name)?.value;
            return {
                interval: read("interval_seconds"),
                start: read("start_number"),
                random: read("random_order"),
                scope: read("execution_scope"),
                index: globalThis.__loaded.loadedPrompt.widgets.find((w) => w.name === "index")?.value,
                maxTasks: globalThis.__loaded.loadedPrompt.widgets.find((w) => w.name === "max_tasks")?.value,
            };
        });
        expect(settingsValues).toEqual({
            interval: 1.5,
            start: 2,
            random: true,
            scope: "current_line",
            index: 1,
            maxTasks: 25,
        });
        const settingsPanel = page.locator(".wosai-bp-settings-panel");
        await expect(settingsPanel.locator("input[type='number']").nth(0)).toHaveValue("1.5");
        await expect(settingsPanel.locator("input[type='number']").nth(1)).toHaveValue("2");
        await expect(settingsPanel.locator("input[type='checkbox']")).toBeChecked();
        await expect(settingsPanel.locator("button", { hasText: "只执行当前线" })).toHaveClass(/is-active/);

        await page.evaluate(() => {
            const graph = globalThis.app.graph;
            graph.remove(globalThis.__loaded.loadedPrompt);
            graph.remove(globalThis.__loaded.loadedSettings);
        });
        await expect(page.locator(".wosai-bp-panel")).toHaveCount(0);
        await expect(page.locator(".wosai-bp-settings-panel")).toHaveCount(0);
        expect(errors.filter((message) => /batch-prompt|BatchPrompt|WOSAI_Batch/.test(message))).toEqual([]);
    } finally {
        await writeNodes2Setting(page, originalMode);
        await setLang(originalLang);
    }
});
