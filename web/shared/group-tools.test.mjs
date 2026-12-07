// group-tools 纯函数单测（node:test）
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nodeBox, groupBox, groupBoundsForNodes, resizeGroupTitle, decideGroupMode, pointInBox, groupFontSize, groupTitleHeight } from './group-tools.js';

test('nodeBox 含标题条：y 上移、h 增加', () => {
    const n = { pos: [10, 40], size: [100, 60] };
    assert.deepEqual(nodeBox(n, 30), { x: 10, y: 10, w: 100, h: 90 });
});

test('nodeBox 容忍 Float64Array：类数组判定', () => {
    const n = { pos: new Float64Array([5, 8]), size: new Float64Array([20, 30]) };
    assert.deepEqual(nodeBox(n, 30), { x: 5, y: -22, w: 20, h: 60 });
});

test('groupBox 兼容 _pos/_size 与 Float64Array', () => {
    const g = { _pos: new Float64Array([1, 2]), _size: new Float64Array([300, 200]) };
    assert.deepEqual(groupBox(g), { x: 1, y: 2, w: 300, h: 200 });
});

test('groupBox 兼容 _bounding', () => {
    assert.deepEqual(groupBox({ _bounding: [3, 4, 50, 60] }), { x: 3, y: 4, w: 50, h: 60 });
});

test('groupBoundsForNodes 不依赖 boundingRect', () => {
    const nodes = [
        { pos: [100, 100], size: [80, 40], boundingRect: [0, 0, 0, 0] },
        { pos: [300, 200], size: [60, 40], boundingRect: [0, 0, 0, 0] },
    ];
    const b = groupBoundsForNodes(nodes, { pad: 10, titleH: 30 });
    assert.deepEqual(b, { x: 90, y: 30, w: 280, h: 220 });
});

test('groupBoundsForNodes 跳过畸形节点', () => {
    const b = groupBoundsForNodes([{ pos: [], size: [] }, { pos: [0, 0], size: [10, 10] }], { pad: 0, titleH: 30 });
    assert.deepEqual(b, { x: 0, y: -60, w: 10, h: 70 });
});

test('resizeGroupTitle：底边不动、标题向上伸', () => {
    const b = { x: 0, y: -30, w: 200, h: 230 };
    const out = resizeGroupTitle(b, 20, 40);
    assert.equal(out.y + out.h, b.y + b.h);
    assert.ok(out.y < b.y);
    assert.equal(out.w, b.w);
});

test('resizeGroupTitle：位移量 = 标题条高度差（20→40 只挪 20px）', () => {
    const b = { x: 5, y: -30, w: 200, h: 230 };
    const out = resizeGroupTitle(b, 20, 40);
    assert.equal(out.y, b.y - 20, '标题条 30→50，组顶只该上移 20');
    assert.equal(out.h, b.h + 20);
    // 反向必须严格还原（面板允许来回点同一档）
    const back = resizeGroupTitle(out, 40, 20);
    assert.deepEqual(back, b);
});

test('groupTitleHeight：默认字号 20 → 30，与原生 NODE_TITLE_HEIGHT 一致', () => {
    assert.equal(groupTitleHeight(20), 30);
    assert.equal(groupTitleHeight(100), 110);
    assert.equal(groupTitleHeight(undefined), 30);
});

test('groupFontSize：只认 8–200 的数值，坏数据回落默认', () => {
    assert.equal(groupFontSize({ font_size: 60 }), 60);
    assert.equal(groupFontSize({ font_size: '80' }), 80);
    assert.equal(groupFontSize({ font_size: 4 }), 20);
    assert.equal(groupFontSize({}), 20);
    assert.equal(groupFontSize(null), 20);
});

test('decideGroupMode：全匹配再点恢复', () => {
    const a = { mode: 2 }, b = { mode: 2 };
    assert.equal(decideGroupMode([a, b], 2), 0);
    b.mode = 0;
    assert.equal(decideGroupMode([a, b], 2), 2);
});

test('decideGroupMode：跳过钉住节点', () => {
    assert.equal(decideGroupMode([{ mode: 2, flags: { pinned: true } }], 2), -1);
    assert.equal(decideGroupMode([], 4), -1);
    assert.equal(decideGroupMode([{ mode: 0 }], 0), -1);
});

test('pointInBox 边界', () => {
    const b = { x: 0, y: 0, w: 100, h: 50 };
    assert.equal(pointInBox(b, 100, 50), true);
    assert.equal(pointInBox(b, 101, 50), false);
    assert.equal(pointInBox(b, NaN, 10), false);
});
