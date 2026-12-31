import { test, expect } from "@playwright/test";
import { settleFrames, waitForWosai } from "./comfy-test-helpers.mjs";

test("dropping a desktop image folder without an absolute path copies it into input", async ({ page }) => {
    const uploads = [];
    const isEndpoint = (pathname, name) => pathname === `/${name}` || pathname === `/api/${name}`;
    await page.route((url) => isEndpoint(url.pathname, "upload/image"), async (route) => {
        uploads.push(route.request().postDataBuffer()?.toString("utf8") || route.request().postData() || "");
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ name: "photo.png", subfolder: "相册", type: "input" }),
        });
    });
    await page.route((url) => url.pathname.endsWith("/wosai/batch_images/list"), async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                pictures: [
                    { name: "相册/photo.png", v: "1" },
                ],
            }),
        });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForWosai(page, ["WOSAI_BatchLoadImages"]);
    await page.evaluate(() => {
        const graph = globalThis.app.graph;
        graph.clear();
        document.querySelectorAll('[data-slot="dialog-portal"]').forEach((el) => el.remove());
        const node = globalThis.LiteGraph.createNode("WOSAI_BatchLoadImages");
        graph.add(node);
        node.setPos?.(40, 40);
        globalThis.__dropNode = node;
    });
    await settleFrames(page, 8);
    await page.waitForTimeout(300);

    await page.evaluate(() => {
        const fileEntry = (name, type) => ({
            isDirectory: false,
            name,
            file: (ok) => ok(new File([new Uint8Array([1, 2, 3])], name, { type })),
        });
        const directoryEntry = (name, children) => ({
            isDirectory: true,
            name,
            createReader: () => {
                let read = false;
                return {
                    readEntries: (ok) => {
                        if (read) {
                            ok([]);
                            return;
                        }
                        read = true;
                        ok(children);
                    },
                };
            },
        });
        const folder = directoryEntry("相册", [
            directoryEntry("子目录", [fileEntry("b.png", "image/png")]),
            fileEntry("a.png", "image/png"),
            fileEntry("notes.txt", "text/plain"),
        ]);
        const dataTransfer = {
            files: [],
            items: [{ kind: "file", webkitGetAsEntry: () => folder }],
            getData: () => "",
        };
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        document.querySelector(".wosai-ai-panel").dispatchEvent(event);
    });

    await page.waitForFunction(() => {
        const node = globalThis.__dropNode;
        const read = (name) => node.widgets.find((widget) => widget.name === name)?.value;
        return read("source") === "input" && read("folder_path") === "相册";
    });
    await expect.poll(() => uploads.length).toBe(2);
    await expect(page.locator(".wosai-toast", { hasText: "已复制 2 张图片到输入目录" })).toBeVisible();
    await expect(page.locator(".wosai-toast", { hasText: "浏览器无法读取" })).toHaveCount(0);
    expect(uploads.some((body) => body.includes("相册/子目录"))).toBe(true);
    expect(uploads.some((body) => body.includes("notes.txt"))).toBe(false);
});

test("dropping a desktop folder resolves its absolute path without copying", async ({ page }) => {
    const uploads = [];
    const listQueries = [];
    const isEndpoint = (pathname, name) => pathname === `/${name}` || pathname === `/api/${name}`;
    await page.route((url) => isEndpoint(url.pathname, "upload/image"), async (route) => {
        uploads.push(route.request().postData() || "");
        await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
    });
    await page.route((url) => url.pathname.endsWith("/wosai/batch_images/resolve_folder"), async (route) => {
        const name = new URL(route.request().url()).searchParams.get("name");
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                name,
                path: name === "相册" ? "D:/Desktop/相册" : null,
            }),
        });
    });
    await page.route((url) => url.pathname.endsWith("/wosai/batch_images/list"), async (route) => {
        listQueries.push(new URL(route.request().url()).search);
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                source: "local",
                folder: "D:/Desktop/相册",
                images: ["photo.png"],
                pictures: [{ name: "photo.png", v: "1" }],
                total: 1,
                full: false,
            }),
        });
    });

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await waitForWosai(page, ["WOSAI_BatchLoadImages"]);
    await page.evaluate(() => {
        const graph = globalThis.app.graph;
        graph.clear();
        document.querySelectorAll('[data-slot="dialog-portal"]').forEach((el) => el.remove());
        const node = globalThis.LiteGraph.createNode("WOSAI_BatchLoadImages");
        graph.add(node);
        node.setPos?.(40, 40);
        globalThis.__dropNode = node;
    });
    await settleFrames(page, 8);
    await page.waitForTimeout(300);

    await page.evaluate(() => {
        const folder = {
            isDirectory: true,
            name: "相册",
            createReader: () => {
                let read = false;
                return {
                    readEntries: (ok) => {
                        if (read) {
                            ok([]);
                            return;
                        }
                        read = true;
                        ok([{
                            isDirectory: false,
                            name: "photo.png",
                            file: (done) => done(new File([new Uint8Array([1])], "photo.png", { type: "image/png" })),
                        }]);
                    },
                };
            },
        };
        const dataTransfer = {
            files: [],
            items: [{ kind: "file", webkitGetAsEntry: () => folder }],
            getData: () => "",
        };
        const event = new Event("drop", { bubbles: true, cancelable: true });
        Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
        document.querySelector(".wosai-ai-panel").dispatchEvent(event);
    });

    await page.waitForFunction(() => {
        const node = globalThis.__dropNode;
        const read = (name) => node.widgets.find((widget) => widget.name === name)?.value;
        return read("source") === "local" && read("folder_path") === "D:/Desktop/相册";
    });
    await expect(page.locator(".wosai-toast", { hasText: "已识别文件夹路径：D:/Desktop/相册" })).toBeVisible();
    await expect(page.locator(".wosai-toast", { hasText: "已复制" })).toHaveCount(0);
    expect(uploads).toEqual([]);
    await expect.poll(() => listQueries.length).toBeGreaterThan(0);
    expect(listQueries.some((query) => (
        decodeURIComponent(query).includes("source=local")
        && decodeURIComponent(query).includes("folder=D:/Desktop/相册")
    ))).toBe(true);
});
