import assert from "node:assert/strict";
import test from "node:test";

import {
    clearAlignPreview,
    getAlignPreview,
    previewGuides,
    projectBoxes,
    resolveProjection,
    setAlignPreview,
    syncAlignPreview,
} from "./align-preview.js";

const BOXES = [
    { x: 100, y: 120, w: 80, h: 60 },
    { x: 300, y: 260, w: 120, h: 90 },
];

test("左/右/顶/底对齐各画一条贯穿选框的基准线", () => {
    const left = previewGuides("left", BOXES);
    assert.equal(left.length, 1);
    assert.equal(left[0].axis, "x");
    assert.equal(left[0].value, 100);
    // 必须比选框本身长：只和边框等长会被幽灵框盖住，看不出「这是基准」
    assert.ok(left[0].from < 120);
    assert.ok(left[0].to > 350);

    const right = previewGuides("right", BOXES);
    assert.equal(right[0].axis, "x");
    assert.equal(right[0].value, 420);

    const top = previewGuides("top", BOXES);
    assert.equal(top[0].axis, "y");
    assert.equal(top[0].value, 120);
    assert.ok(top[0].from < 100 && top[0].to > 420);

    const bottom = previewGuides("bottom", BOXES);
    assert.equal(bottom[0].axis, "y");
    assert.equal(bottom[0].value, 350);
});

test("居中类按选框中线取基准，复合命令只认对齐轴", () => {
    const hCenter = previewGuides("h_center", BOXES);
    assert.equal(hCenter[0].value, (100 + 420) / 2);

    const vCenter = previewGuides("v_center", BOXES);
    assert.equal(vCenter[0].value, (120 + 350) / 2);

    // dist_h+top → 分布轴没有共享边，但对齐轴（顶）仍需基准线
    const composite = previewGuides("dist_h+top", BOXES);
    assert.equal(composite.length, 1);
    assert.equal(composite[0].axis, "y");
    assert.equal(composite[0].value, 120);

    // 纯分布 / 等尺寸没有共享边，不该凭空画线
    assert.deepEqual(previewGuides("dist_h", BOXES), []);
    assert.deepEqual(previewGuides("eq_both", BOXES), []);
    assert.deepEqual(previewGuides("v_center", BOXES.slice(0, 1)), []);
});

test("拉伸沿用同一条边作为基准", () => {
    assert.equal(previewGuides("stretch_left", BOXES)[0].value, 100);
    assert.equal(previewGuides("stretch_right", BOXES)[0].value, 420);
    assert.equal(previewGuides("stretch_top", BOXES)[0].value, 120);
    assert.equal(previewGuides("stretch_bottom", BOXES)[0].value, 350);
});

test("图坐标 → 视口投影：offset 是图单位，scale 同时作用于盒与原点", () => {
    const canvas = {
        ds: { scale: 2, offset: [5, 7] },
        canvas: { getBoundingClientRect: () => ({ left: 10, top: 20 }) },
    };
    const projection = resolveProjection(canvas);
    assert.equal(projection.scale, 2);
    assert.equal(projection.originX, 10 + 5 * 2);
    assert.equal(projection.originY, 20 + 7 * 2);

    const rects = projectBoxes([{ x: 3, y: 4, w: 5, h: 6 }], projection);
    assert.deepEqual(rects[0], {
        left: 20 + 3 * 2,
        top: 34 + 4 * 2,
        width: 10,
        height: 12,
    });
});

test("offset 为 Float64Array 时同样成立（Array.isArray 会漏判）", () => {
    const canvas = {
        ds: { scale: 1.5, offset: new Float64Array([2, 3]) },
        canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
    };
    const projection = resolveProjection(canvas);
    assert.equal(projection.originX, 3);
    assert.equal(projection.originY, 4.5);
});

test("缺画布 / 脏数据时投影退化为恒等，不产生 NaN", () => {
    const projection = resolveProjection(undefined);
    assert.deepEqual(projection, { scale: 1, originX: 0, originY: 0 });
    const rects = projectBoxes([{ x: 1, y: 2, w: 3, h: 4 }], projection);
    assert.deepEqual(rects[0], { left: 1, top: 2, width: 3, height: 4 });
});

test("非法盒被过滤；全非法或空输入等价于清除", () => {
    clearAlignPreview();
    const input = [{ x: 10, y: 20, w: 30, h: 40 }, { x: Number.NaN, y: 0, w: 10, h: 10 }, null];
    const preview = setAlignPreview({ boxes: input, cmd: "left" });
    assert.equal(preview.boxes.length, 1);
    assert.deepEqual(preview.boxes[0], { x: 10, y: 20, w: 30, h: 40 });
    assert.equal(getAlignPreview(), preview);

    // 入参被复制：外部后来改原数组，不应污染已展示的预览
    input[0].x = 777;
    assert.equal(getAlignPreview().boxes[0].x, 10);

    assert.equal(setAlignPreview({ boxes: [{ x: 0, y: 0, w: -1, h: 10 }] }), null);
    assert.equal(getAlignPreview(), null);
});

test("清除是幂等的，且没有预览时重绘回调不触发", () => {
    clearAlignPreview();
    const original = globalThis.app;
    let dirty = 0;
    globalThis.app = { canvas: { setDirty() { dirty += 1; } } };
    try {
        assert.equal(clearAlignPreview(), false);
        assert.equal(dirty, 0);
        setAlignPreview({ boxes: BOXES, cmd: "left" });
        assert.equal(dirty, 1);
        assert.equal(clearAlignPreview(), true);
        assert.equal(dirty, 2);
    } finally {
        globalThis.app = original;
    }
});

test("无画布时同步是空转，不抛异常", () => {
    setAlignPreview({ boxes: BOXES, cmd: "left" });
    assert.doesNotThrow(() => syncAlignPreview(undefined));
    clearAlignPreview();
});
