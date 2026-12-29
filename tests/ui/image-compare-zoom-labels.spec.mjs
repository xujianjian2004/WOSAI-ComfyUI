import { expect, test } from "@playwright/test";
import { waitForWosai } from "./comfy-test-helpers.mjs";

const NODE_TYPE = "WOSAI_ImageCompare";

// 2:1 与 1:2 两张内联 SVG（data URL 不受 /view 权限与网络影响），
// 特意用不同宽高比验证「按各自内容坐标系同步」而不是按面板像素对齐。
const SVG_A = "data:image/svg+xml;utf8,"
    + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="1000">'
        + '<rect width="2000" height="1000" fill="#c33"/></svg>');
const SVG_B = "data:image/svg+xml;utf8,"
    + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="2000">'
        + '<rect width="1000" height="2000" fill="#36c"/></svg>');

async function setupCompare(page) {
    await page.goto("/?wosai_ui_test=image-compare-zoom");
    await waitForWosai(page, [NODE_TYPE]);
    const skip = page.getByRole("button", { name: "Skip for now" });
    if (await skip.count()) await skip.click();

    const result = await page.evaluate(async ({ svgA, svgB }) => {
        const app = globalThis.app;
        const LiteGraph = globalThis.LiteGraph;
        const frames = async (count) => {
            for (let index = 0; index < count; index += 1) {
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        };
        app.graph.clear();
        const node = LiteGraph.createNode("WOSAI_ImageCompare");
        node.pos = [120, 120];
        app.graph.add(node);
        app.canvas.setDirty(true, true);
        await frames(4);
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (typeof node.__wosaiCompareSetImages !== "function") {
            throw new Error("对比节点 DOM 控件尚未挂载");
        }
        node.properties.wosai_compare_view = "slide";
        node.properties.wosai_compare_swapped = false;
        node.__wosaiCompareSyncState();
        node.__wosaiCompareSetImages({
            a: { kind: "image", filename: "a.svg", subfolder: "", type: "input", width: 400, height: 200, url: svgA },
            b: { kind: "image", filename: "b.svg", subfolder: "", type: "input", width: 200, height: 400, url: svgB },
        });
        await frames(6);
        const root = node.__wosaiCompareRoot;
        const imgs = [...root.querySelectorAll("img")];
        for (let attempt = 0; attempt < 40; attempt += 1) {
            if (imgs.every((img) => img.complete && img.naturalWidth > 0)) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        return {
            nodeId: node.id,
            loaded: imgs.map((img) => [img.complete, img.naturalWidth, img.naturalHeight]),
            stageRect: root.querySelector(".wosai-image-compare-stage").getBoundingClientRect().toJSON(),
        };
    }, { svgA: SVG_A, svgB: SVG_B });
    expect(result.loaded.every(([done, w]) => done && w > 0), "SVG 素材应已解码").toBe(true);
    expect(result.stageRect.width, "舞台应有布局宽度").toBeGreaterThan(0);
    return result.nodeId;
}

/** 在页面里对 stage 派发指针/滚轮事件并返回观测快照。 */
async function stageSnapshot(page, nodeId) {
    return page.evaluate((id) => {
        const app = globalThis.app;
        const node = app.graph.getNodeById(id);
        const root = node.__wosaiCompareRoot;
        const stage = root.querySelector(".wosai-image-compare-stage");
        const imgs = [...root.querySelectorAll("img")];
        const badge = root.querySelector(".wosai-image-compare-zoom");
        const wrap = root.querySelector(".wosai-image-compare-labels");
        return {
            classes: [...stage.classList],
            transforms: imgs.map((img) => img.style.transform || ""),
            origins: imgs.map((img) => getComputedStyle(img).transformOrigin),
            badge: badge.textContent,
            badgeDisplay: getComputedStyle(badge).display,
            labelsDisplay: getComputedStyle(wrap).display,
            labelTexts: [...wrap.querySelectorAll(".wosai-image-compare-label")].map((el) => el.textContent),
            labelOut: [...wrap.querySelectorAll(".wosai-image-compare-label")].map((el) => el.classList.contains("is-out")),
            canvasScale: app.canvas?.ds?.scale ?? null,
            swapped: Boolean(node.properties.wosai_compare_swapped),
            viewMode: node.properties.wosai_compare_view,
        };
    }, nodeId);
}

test("滑动标签随交换对调，仅真实滑动时出现，切到双拼即隐藏", async ({ page }) => {
    const nodeId = await setupCompare(page);
    const before = await stageSnapshot(page, nodeId);
    expect(before.classes).not.toContain("is-labeling");
    // 未交换：分割线左侧（底层）是图片 B、右侧（上层）是图片 A（中英文案都以字母结尾）
    expect(before.labelTexts[0].trim()).toMatch(/B$/);
    expect(before.labelTexts[1].trim()).toMatch(/A$/);

    const result = await page.evaluate(async (id) => {
        const root = globalThis.app.graph.getNodeById(id).__wosaiCompareRoot;
        const stage = root.querySelector(".wosai-image-compare-stage");
        const rect = stage.getBoundingClientRect();
        const move = (ratio) => stage.dispatchEvent(new PointerEvent("pointermove", {
            bubbles: true,
            clientX: rect.left + rect.width * ratio,
            clientY: rect.top + 10,
        }));
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const snap = () => ({
            labeling: stage.classList.contains("is-labeling"),
            leftText: root.querySelector(".is-left").textContent,
            rightText: root.querySelector(".is-right").textContent,
            leftOut: root.querySelector(".is-left").classList.contains("is-out"),
            rightOut: root.querySelector(".is-right").classList.contains("is-out"),
            labelsDisplay: getComputedStyle(root.querySelector(".wosai-image-compare-labels")).display,
        });
        const out = {};
        move(0.3);
        out.shown = snap();
        // 同一位置附近微移（split 变化 < 0.5%）不应重新弹标签
        move(0.7);
        await wait(900);
        out.afterFade = snap();
        move(0.7005);
        out.tinyMove = snap();
        // 端点：分割线贴左 / 贴右时被裁的标签挂 is-out
        move(0.005);
        out.leftEdge = snap();
        move(0.995);
        out.rightEdge = snap();

        // 交换 A/B：标签身份对调（左变 A、右变 B）
        root.querySelector(".wosai-image-compare-swap").click();
        await wait(50);
        out.swapped = { ...snap(), swapped: Boolean(globalThis.app.graph.getNodeById(id).properties.wosai_compare_swapped) };

        // 切到左右并排：标签层不显示，且重置为未交换后的原状态
        root.querySelector('.wosai-image-compare-view[data-view="side"]').click();
        await wait(80);
        out.side = snap();
        return out;
    }, nodeId);

    expect(result.shown.labeling, "滑分割线应显示标签").toBe(true);
    expect(result.shown.leftText).toBe(before.labelTexts[0]);
    expect(result.afterFade.labeling, "停下后标签应自动淡出").toBe(false);
    expect(result.tinyMove.labeling, "微移不该重新弹标签").toBe(false);
    expect(result.leftEdge.labeling).toBe(true);
    expect(result.leftEdge.leftOut, "左端时左标签应隐藏").toBe(true);
    expect(result.leftEdge.rightOut).toBe(false);
    expect(result.rightEdge.rightOut, "右端时右标签应隐藏").toBe(true);
    expect(result.rightEdge.leftOut).toBe(false);
    expect(result.swapped.swapped).toBe(true);
    expect(result.swapped.leftText, "交换后左侧标签应变为图片 A").toBe(before.labelTexts[1]);
    expect(result.swapped.rightText, "交换后右侧标签应变为图片 B").toBe(before.labelTexts[0]);
    expect(result.side.leftText, "切回双拼后标签文本恢复为交换后的身份").toBe(before.labelTexts[1]);
    expect(result.side.labelsDisplay).toBe("none");
    expect(result.side.labeling).toBe(false);
});

test("左右两栏滚轮同步放大同一细节，端点与复位行为正确", async ({ page }) => {
    const nodeId = await setupCompare(page);
    // 先切到左右并排（此刻未交换：左栏 = 图片 A、右栏 = 图片 B）
    await page.evaluate((id) => {
        globalThis.app.graph.getNodeById(id).__wosaiCompareRoot
            .querySelector('.wosai-image-compare-view[data-view="side"]').click();
    }, nodeId);
    await page.waitForTimeout(120);

    const result = await page.evaluate(async (id) => {
        const app = globalThis.app;
        const node = app.graph.getNodeById(id);
        const root = node.__wosaiCompareRoot;
        const stage = root.querySelector(".wosai-image-compare-stage");
        const view = (mode) => root.querySelector(`.wosai-image-compare-view[data-view="${mode}"]`);
        const imgs = [...root.querySelectorAll("img")];
        const badge = root.querySelector(".wosai-image-compare-zoom");
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const wheel = (target, init) => {
            const ev = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
            target.dispatchEvent(ev);
            return ev;
        };
        const scaleOf = (img) => {
            const match = /scale\(([\d.]+)\)/.exec(img.style.transform || "");
            return match ? Number(match[1]) : 1;
        };
        const snap = () => ({
            zoomed: stage.classList.contains("is-zoomed"),
            get scale() { return scaleOf(imgs[0]); },
            transforms: imgs.map((img) => img.style.transform || ""),
            origin: getComputedStyle(imgs[0]).transformOrigin,
            badge: badge.textContent,
            badgeDisplay: getComputedStyle(badge).display,
            canvasScale: app.canvas?.ds?.scale ?? null,
            panning: stage.classList.contains("is-panning"),
            swapped: Boolean(node.properties.wosai_compare_swapped),
        });

        const out = {};
        const rect = stage.getBoundingClientRect();
        out.initial = snap();
        out.initialCanvasScale = out.initial.canvasScale;

        // ① 滚轮放大：两栏同倍率、同一归一化锚点
        const ev1 = wheel(stage, {
            deltaY: -240,
            clientX: rect.left + rect.width * 0.3,
            clientY: rect.top + rect.height * 0.4,
        });
        await wait(30);
        out.zoom1 = { ...snap(), prevented: ev1.defaultPrevented };
        out.scaleTop = scaleOf(imgs[0]);
        out.scaleBase = scaleOf(imgs[1]);

        // ② Ctrl+滚轮：不拦截，交给画布的滚轮转发（图片倍率不能变）
        const beforeCtrl = snap();
        const evCtrl = wheel(stage, { deltaY: -240, ctrlKey: true, clientX: rect.left + 10, clientY: rect.top + 10 });
        await wait(30);
        out.ctrl = {
            prevented: evCtrl.defaultPrevented,
            scaleUnchanged: scaleOf(imgs[0]) === beforeCtrl.scale,
            canvasScaleBefore: beforeCtrl.canvasScale,
            canvasScaleAfter: app.canvas?.ds?.scale ?? null,
        };

        // ③ 拖动平移：放大后按住拖动改变平移量
        const beforePan = imgs.map((img) => img.style.transform);
        stage.dispatchEvent(new PointerEvent("pointerdown", {
            bubbles: true, pointerId: 1, button: 0, buttons: 1,
            clientX: rect.left + rect.width * 0.25, clientY: rect.top + rect.height * 0.5,
        }));
        const panningDuring = stage.classList.contains("is-panning");
        stage.dispatchEvent(new PointerEvent("pointermove", {
            bubbles: true, pointerId: 1, buttons: 1,
            clientX: rect.left + rect.width * 0.25 + 40, clientY: rect.top + rect.height * 0.5 + 12,
        }));
        const afterPan = imgs.map((img) => img.style.transform);
        stage.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
        out.pan = { panningDuring, panningAfter: stage.classList.contains("is-panning"), beforePan, afterPan };

        // ④ 双击复位
        stage.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: rect.left + 20, clientY: rect.top + 20 }));
        await wait(30);
        out.afterDblclick = snap();

        // ⑤ Esc 复位
        wheel(stage, { deltaY: -240, clientX: rect.left + rect.width * 0.5, clientY: rect.top + rect.height * 0.5 });
        await wait(20);
        const zoomedAgain = stage.classList.contains("is-zoomed");
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await wait(20);
        out.esc = { zoomedAgain, ...snap() };

        // ⑥ 1× 继续下滚：不拦，交回画布
        const evDown = wheel(stage, { deltaY: 240, clientX: rect.left + 10, clientY: rect.top + 10 });
        await wait(30);
        out.atBaseDown = { ...snap(), prevented: evDown.defaultPrevented };

        // ⑦ 交换 A/B 会复位缩放
        wheel(stage, { deltaY: -240, clientX: rect.left + rect.width * 0.5, clientY: rect.top + rect.height * 0.5 });
        await wait(20);
        const zoomedBeforeSwap = stage.classList.contains("is-zoomed");
        root.querySelector(".wosai-image-compare-swap").click();
        await wait(40);
        out.swap = { zoomedBeforeSwap, ...snap() };

        // ⑧ 切回滑动视图：滚轮不再缩放（交给画布）
        wheel(stage, { deltaY: -240, clientX: rect.left + rect.width * 0.5, clientY: rect.top + rect.height * 0.5 });
        await wait(20);
        view("slide").click();
        await wait(80);
        const evSlide = wheel(stage, { deltaY: -240, clientX: rect.left + rect.width * 0.5, clientY: rect.top + rect.height * 0.5 });
        await wait(20);
        out.slide = { ...snap(), prevented: evSlide.defaultPrevented };
        return out;
    }, nodeId);

    // 初始：未缩放、无变换、画布比例被记录
    expect(result.initial.zoomed).toBe(false);
    expect(result.initial.transforms).toEqual(["", ""]);
    expect(result.initial.origin).toBe("0px 0px");

    // ① 放大：两栏同倍数、各自有非零平移；徽标可见；画布缩放不变
    expect(result.zoom1.zoomed).toBe(true);
    expect(result.zoom1.prevented, "放大时应拦截滚轮").toBe(true);
    expect(result.scaleTop).toBeGreaterThan(1);
    expect(result.scaleTop).toBeCloseTo(result.scaleBase, 3);
    // 两栏都写入了同一倍率的平移+缩放（内容比例不同时平移量可同可异，
    // 「同倍率 + 同归一化中心」由 scaleTop/scaleBase 与纯函数单测共同锁定）
    expect(result.zoom1.transforms[0]).toContain("translate");
    expect(result.zoom1.transforms[1]).toContain("translate");
    expect(result.zoom1.badge).toMatch(/×$/);
    expect(result.zoom1.badgeDisplay).not.toBe("none");
    expect(result.zoom1.canvasScale).toBeCloseTo(result.initialCanvasScale, 6);

    // ② Ctrl+滚轮放行给画布：图片倍率不动，事件被 root 的转发器接管（preventDefault）
    expect(result.ctrl.scaleUnchanged).toBe(true);
    expect(result.ctrl.prevented).toBe(true);

    // ③ 拖动平移：平移期间有 is-panning，松手清除，两栏平移量都变化
    expect(result.pan.panningDuring).toBe(true);
    expect(result.pan.panningAfter).toBe(false);
    expect(result.pan.afterPan[0]).not.toBe(result.pan.beforePan[0]);
    expect(result.pan.afterPan[1]).not.toBe(result.pan.beforePan[1]);

    // ④ 双击复位
    expect(result.afterDblclick.zoomed).toBe(false);
    expect(result.afterDblclick.transforms).toEqual(["", ""]);
    expect(result.afterDblclick.badge).toBe("");

    // ⑤ Esc 复位
    expect(result.esc.zoomedAgain).toBe(true);
    expect(result.esc.zoomed).toBe(false);
    expect(result.esc.transforms).toEqual(["", ""]);

    // ⑥ 1× 下滚放行（画布转发器 preventDefault，但图片仍 1×）
    expect(result.atBaseDown.zoomed).toBe(false);
    expect(result.atBaseDown.prevented).toBe(true);

    // ⑦ 交换复位缩放
    expect(result.swap.zoomedBeforeSwap).toBe(true);
    expect(result.swap.zoomed).toBe(false);
    expect(result.swap.swapped).toBe(true);

    // ⑧ 滑动视图不接管滚轮
    expect(result.slide.zoomed).toBe(false);
    expect(result.slide.transforms).toEqual(["", ""]);
});
