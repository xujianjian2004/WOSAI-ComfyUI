// WOSAI 浮层避让：摆放是纯函数，纯几何断言即可覆盖全部候选分支。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
    getTopToolbarRect,
    resolveFloatingPanelPosition,
    PANEL_INSET,
    TOOLBAR_GAP,
} from "./panel-placement.js";

const VIEWPORT = { width: 1200, height: 800 };
// 顶部工具栏：横跨 400..1100，纵向 60..140
const TOOLBAR = { left: 400, top: 60, right: 1100, bottom: 140 };

const place = (overrides = {}) => resolveFloatingPanelPosition({
    x: 300,
    y: 100,
    width: 320,
    height: 420,
    viewport: VIEWPORT,
    toolbar: TOOLBAR,
    ...overrides,
});

test("没有工具栏时只做视口夹取", () => {
    assert.deepEqual(place({ toolbar: null, x: -50, y: -50 }), { x: PANEL_INSET, y: PANEL_INSET });
    assert.deepEqual(
        place({ toolbar: null, x: 5000, y: 5000 }),
        { x: VIEWPORT.width - 320 - PANEL_INSET, y: VIEWPORT.height - 420 - PANEL_INSET },
    );
});

test("与工具栏不相交时保持期望位置", () => {
    // 面板在工具栏下方：300..620 / 200..620
    assert.deepEqual(place({ y: 200 }), { x: 300, y: 200 });
});

test("重叠时优先下移到工具栏下方", () => {
    const pos = place({ y: 100 });
    assert.equal(pos.y, TOOLBAR.bottom + TOOLBAR_GAP);
    assert.equal(pos.x, 300);
});

test("下方空间不足时改为左让", () => {
    // 面板高 680：下移后会被视口夹回、仍压住工具栏，只能左让
    const pos = place({ height: 680, y: 100 });
    assert.equal(pos.x, TOOLBAR.left - TOOLBAR_GAP - 320);
    assert.equal(pos.y, 100);
});

test("左让越界时改为右让", () => {
    // 面板贴着左边：左让会跑出视口被夹回原位，只剩右侧可行
    const pos = resolveFloatingPanelPosition({
        x: 8,
        y: 100,
        width: 300,
        height: 680,
        viewport: { width: 1200, height: 800 },
        toolbar: { left: 200, top: 60, right: 400, bottom: 140 },
    });
    assert.equal(pos.x, 400 + TOOLBAR_GAP);
    assert.equal(pos.y, 100);
});

test("左右都放不下时取重叠面积最小的位置", () => {
    const pos = resolveFloatingPanelPosition({
        x: 8,
        y: 100,
        width: 500,
        height: 680,
        viewport: { width: 1200, height: 800 },
        toolbar: { left: 300, top: 60, right: 700, bottom: 140 },
    });
    // 右让会被夹到最右（692），与工具栏只剩 8 宽重叠，比下移的 208 宽更小
    assert.equal(pos.x, VIEWPORT.width - 500 - PANEL_INSET);
    assert.equal(pos.y, 100);
});

test("放不下时不会把面板推出视口", () => {
    const pos = resolveFloatingPanelPosition({
        x: 8,
        y: 8,
        width: 1000,
        height: 780,
        viewport: VIEWPORT,
        toolbar: { left: 0, top: 0, right: 1200, bottom: 160 },
    });
    assert.ok(pos.x >= PANEL_INSET);
    assert.ok(pos.y >= PANEL_INSET);
    assert.ok(pos.x + 1000 <= VIEWPORT.width - PANEL_INSET + 1);
    assert.ok(pos.y + 780 <= VIEWPORT.height - PANEL_INSET + 1);
});

test("零尺寸工具栏视为无障碍", () => {
    assert.deepEqual(
        place({ toolbar: { left: 100, top: 100, right: 100, bottom: 100 } }),
        { x: 300, y: 100 },
    );
});

test("用户实测场景：选区靠上、面板贴顶时向左让开工具栏", () => {
    // 面板 480x550、视口 1485x649、工具栏 492..1300 / 87..180
    const pos = resolveFloatingPanelPosition({
        x: 30,
        y: 8,
        width: 480,
        height: 550,
        viewport: { width: 1485, height: 649 },
        toolbar: { left: 492, top: 87, right: 1300, bottom: 180 },
    });
    // 下方只剩 649-8-188=453 < 550，左让：492-8-480=4 -> 夹到 8
    assert.equal(pos.x, PANEL_INSET);
    // 左让后 8..488 与工具栏 492.. 不相交
    assert.ok(pos.x + 480 <= 492);
});

test("getTopToolbarRect 在无 DOM 环境返回 null", () => {
    assert.equal(getTopToolbarRect(null), null);
    assert.equal(getTopToolbarRect({}), null);
});
