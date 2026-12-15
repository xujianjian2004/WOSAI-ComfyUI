import { expect, test } from "@playwright/test";
import { waitForWosai } from "./comfy-test-helpers.mjs";

const NODE_TYPE = "WOSAI_ImageCompare";
const SAVE_IMAGE = "家居.jpg";

// 回归：images(IMAGE) 输出接上 / 拔掉 SaveImage 后，对比预览必须保持不变。
// 旧实现有两个洞：① 输出端口的连线变动也重解析上游；② 从输入 origin 出发的
// 同源兄弟 BFS 会穿过对比节点借到 SaveImage 的缓存。SaveImage 存的只是 A 的
// 透传，却同时落到 A/B 两侧，画面立刻「破图」。
test("output port link changes do not replace the compare preview", async ({ page }) => {
    await page.goto("/?wosai_ui_test=image-compare-output-link");
    await waitForWosai(page, [NODE_TYPE, "EmptyImage", "SaveImage", "LoadImage"]);
    const skip = page.getByRole("button", { name: "Skip for now" });
    if (await skip.count()) await skip.click();

    // 用真实的节点对象与前端缓存，避免依赖一次完整执行（队列会被限流）。
    const setup = await page.evaluate(async (saveImage) => {
        const app = globalThis.app;
        const L = globalThis.LiteGraph;
        app.graph.clear();
        const a = L.createNode("EmptyImage");
        const b = L.createNode("EmptyImage");
        const save = L.createNode("SaveImage");
        const compare = L.createNode("WOSAI_ImageCompare");
        for (const node of [a, b, save, compare]) app.graph.add(node);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => setTimeout(resolve, 0));

        if (typeof compare.__wosaiCompareSetImages !== "function") {
            return { ready: false };
        }
        // 两侧都接纯计算上游：它没有自己的前端缓存，旧代码只能靠「同源兄弟」
        // 借图，才会踩到 SaveImage 的透传缓存。
        a.connect(0, compare, 0);
        b.connect(0, compare, 1);
        compare.__wosaiCompareSetImages({
            a: {
                kind: "image", filename: "wosai_compare_a_test.png",
                subfolder: "", type: "temp", width: 64, height: 64,
            },
            b: {
                kind: "image", filename: "wosai_compare_b_test.png",
                subfolder: "", type: "temp", width: 64, height: 64,
            },
        });
        // SaveImage 的缓存指向一张真实存在的文件：探针能加载，旧代码才会真的污染载荷
        app.nodeOutputs[save.id] = {
            images: [{ filename: saveImage, subfolder: "", type: "input" }],
        };
        return { ready: true, compareId: compare.id, saveId: save.id, aId: a.id, bId: b.id };
    }, SAVE_IMAGE);
    expect(setup.ready, "对比节点控件应已挂载").toBe(true);

    const payload = async () => page.evaluate((id) => {
        const node = globalThis.app.graph.getNodeById(id);
        const stored = node?.properties?.wosai_compare_payload ?? {};
        return [stored.a?.filename ?? null, stored.b?.filename ?? null];
    }, setup.compareId);

    expect(await payload()).toEqual([
        "wosai_compare_a_test.png",
        "wosai_compare_b_test.png",
    ]);

    // 尺寸探针走 new Image()：本地 /view 偶发限流会让探针落空，旧代码因此
    // 有时「碰巧不破图」。这里让探针同步成功，缺陷与修复都变成确定性的。
    await page.evaluate(() => {
        const native = globalThis.Image;
        globalThis.__wosaiRestoreImage = () => { globalThis.Image = native; };
        globalThis.Image = class {
            constructor() {
                this.naturalWidth = 64;
                this.naturalHeight = 64;
            }
            set src(_value) {
                queueMicrotask(() => this.onload?.());
            }
        };
    });

    // ① 接上输出 → SaveImage：只改输出连线，两侧素材都不能被换掉
    await page.evaluate(({ compareId, saveId }) => {
        const app = globalThis.app;
        app.graph.getNodeById(compareId).connect(0, app.graph.getNodeById(saveId), 0);
    }, setup);
    await page.waitForTimeout(600);
    expect(await payload(), "接上保存节点后不应读下游缓存").toEqual([
        "wosai_compare_a_test.png",
        "wosai_compare_b_test.png",
    ]);

    // 即便执行事件再次触发刷新（SaveImage 执行完成），也不能借下游缓存换图
    await page.evaluate(({ compareId }) => {
        globalThis.app.graph.getNodeById(compareId).__wosaiCompareRefreshUpstream?.();
    }, setup);
    await page.waitForTimeout(600);
    expect(await payload(), "下游执行不应污染 A/B 两侧").toEqual([
        "wosai_compare_a_test.png",
        "wosai_compare_b_test.png",
    ]);

    // ② 拔掉输出连线 / 移除保存节点：同样不该动预览
    await page.evaluate(({ saveId }) => {
        const app = globalThis.app;
        app.graph.remove(app.graph.getNodeById(saveId));
    }, setup);
    await page.waitForTimeout(600);
    expect(await payload(), "移除保存节点后不应丢图").toEqual([
        "wosai_compare_a_test.png",
        "wosai_compare_b_test.png",
    ]);

    await page.evaluate(() => globalThis.__wosaiRestoreImage?.());

    // ③ 输入侧连线仍要自动出图：这部分能力不能因为修输出端口而退化
    await page.evaluate(({ compareId, aId }) => {
        const app = globalThis.app;
        const L = globalThis.LiteGraph;
        const load = L.createNode("LoadImage");
        load.widgets.find((w) => w.name === "image").value = "家居.jpg";
        app.graph.add(load);
        app.nodeOutputs[load.id] = {
            images: [{ filename: "家居.jpg", subfolder: "", type: "input" }],
        };
        load.connect(0, app.graph.getNodeById(compareId), 0);
    }, setup);
    await page.waitForFunction((id) => {
        const node = globalThis.app.graph.getNodeById(id);
        return node?.properties?.wosai_compare_payload?.a?.filename === "家居.jpg";
    }, setup.compareId, { timeout: 5000 });
    expect(await payload()).toEqual(["家居.jpg", "wosai_compare_b_test.png"]);
});
