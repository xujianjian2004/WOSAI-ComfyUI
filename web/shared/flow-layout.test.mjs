// flow-layout 纯函数单测（node:test）
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { flowLayout, boxesFromNodes } from './flow-layout.js';

const B = (id, x, y, w, h, inputs = []) => ({ id, x, y, w, h, inputs });

test('线性链：横向三层按 x 递增', () => {
    const src = [B(1, 90, 10, 100, 40), B(2, 0, 10, 100, 40, [1]), B(3, 0, 10, 100, 40, [2])];
    const out = flowLayout(src, 'horizontal', { gap: 20, titleH: 24 });
    assert.deepEqual(out.map((b) => b.x), [0, 120, 240]);
    assert.deepEqual(out.map((b) => b.y), [10, 10, 10]);
    assert.deepEqual(src.map((b) => b.x), [90, 0, 0], '入参不可变');
});

test('分叉：同一上游的两个下游排同一层，副轴按原 y 排序', () => {
    const src = [B(1, 0, 0, 100, 40), B(2, 0, 0, 100, 40, [1]), B(3, 0, 200, 100, 40, [1])];
    const out = flowLayout(src, 'horizontal', { gap: 10, titleH: 0 });
    assert.equal(out[0].x, 0);
    assert.equal(out[1].x, 110);
    assert.equal(out[2].x, 110);
    assert.ok(out[1].y < out[2].y);
});

test('跨接（最短路会放错层）：level 走最长路径', () => {
    // 1 → 2 → 3，同时 1 → 3；3 必须在第 2 层而不是第 1 层
    const src = [B(1, 0, 0, 80, 30), B(2, 0, 0, 80, 30, [1]), B(3, 0, 0, 80, 30, [1, 2])];
    const out = flowLayout(src, 'horizontal', { gap: 5, titleH: 0 });
    assert.equal(out[0].x, 0);
    assert.equal(out[1].x, 85);
    assert.equal(out[2].x, 170);
});

test('纵向：主步进含标题高度，副步进只算宽度', () => {
    const src = [B(1, 50, 0, 100, 40), B(2, 50, 0, 100, 40, [1]), B(3, 50, 0, 60, 40, [1])];
    const out = flowLayout(src, 'vertical', { gap: 10, titleH: 30 });
    assert.deepEqual(out.map((b) => b.y), [0, 80, 80]);
    assert.deepEqual(out.map((b) => b.x), [50, 50, 160]);
});

test('重复 id 不串层：按下标建图', () => {
    const src = [B(7, 0, 0, 100, 40), B(7, 0, 0, 100, 40, [7])];
    const out = flowLayout(src, 'horizontal', { gap: 10, titleH: 0 });
    assert.equal(out[1].x, 110);
});

test('环不无限递归', () => {
    const src = [B(1, 0, 0, 100, 40, [2]), B(2, 0, 0, 100, 40, [1])];
    const out = flowLayout(src, 'horizontal', { gap: 10, titleH: 0 });
    assert.equal(out.length, 2);
    assert.ok(out.every((b) => Number.isFinite(b.x) && Number.isFinite(b.y)));
});

test('非有限坐标只跳过坏节点', () => {
    const src = [B(1, 0, 0, 100, 40), B(2, NaN, 0, 100, 40, [1]), B(3, 0, 0, 100, 40, [1])];
    const out = flowLayout(src, 'horizontal', { gap: 10, titleH: 0 });
    assert.ok(Number.isNaN(out[1].x));
    assert.equal(out[2].x, 110);
});

test('<2 或空输入返回 []', () => {
    assert.deepEqual(flowLayout([B(1, 0, 0, 1, 1)]), []);
    assert.deepEqual(flowLayout(null), []);
});

test('boxesFromNodes 只读且识别图内上游', () => {
    const a = { id: 1, pos: [10, 20], size: [100, 50], inputs: [] };
    const b = { id: 2, pos: [0, 0], size: [80, 40], inputs: [{ link: 9 }] };
    const graph = { links: new Map([[9, { origin_id: 1 }]]) };
    const boxes = boxesFromNodes([a, b], graph);
    assert.deepEqual(boxes[0].inputs, []);
    assert.deepEqual(boxes[1].inputs, [1]);
    assert.equal(boxes[0].h, 50);
    assert.deepEqual(a.pos, [10, 20]);
});
