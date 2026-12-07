// layout-history 纯逻辑单测（node:test）
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHistory, snapshotGeometry, planRestore } from './layout-history.js';

const node = (id, x, y, w, h) => ({ id, pos: [x, y], size: [w, h] });

test('push → undo → redo 精确还原', () => {
    const h = createHistory();
    const n = node(1, 0, 0, 100, 50);
    const before = snapshotGeometry([n]);
    n.pos = [200, 300];
    const after = snapshotGeometry([n]);
    h.push(before);
    assert.equal(h.canUndo(), true);
    assert.equal(h.canRedo(), false);

    const undoTarget = h.undo(after);
    assert.deepEqual(undoTarget[0].pos, [0, 0]);
    assert.equal(h.canRedo(), true);

    const redoTarget = h.redo(snapshotGeometry([n]));
    assert.deepEqual(redoTarget[0].pos, [200, 300]);
});

test('新操作清空 redo 分支', () => {
    const h = createHistory();
    const n = node(1, 0, 0, 10, 10);
    h.push(snapshotGeometry([n]));
    n.pos = [5, 5];
    h.undo(snapshotGeometry([n]));
    assert.equal(h.canRedo(), true);
    h.push(snapshotGeometry([n]));
    assert.equal(h.canRedo(), false);
});

test('redo 基准取本次改动节点，与当前选区无关', () => {
    const h = createHistory();
    const a = node(1, 0, 0, 10, 10);
    const b = node(2, 50, 50, 10, 10);
    h.push(snapshotGeometry([a]));
    a.pos = [9, 9];
    h.undo(snapshotGeometry([a]));
    const target = h.redo(snapshotGeometry([b]));
    assert.equal(target[0].node, a, '恢复目标仍是 a 而不是当前选区 b');
});

test('栈深上限', () => {
    const h = createHistory(3);
    const n = node(1, 0, 0, 10, 10);
    for (let i = 0; i < 5; i++) { n.pos = [i, i]; h.push(snapshotGeometry([n])); }
    assert.equal(h.undoDepth, 3);
});

test('快照过滤畸形节点', () => {
    const bad = { id: 2, pos: [], size: [10, 10] };
    const s = snapshotGeometry([node(1, 0, 0, 10, 10), bad]);
    assert.equal(s.length, 1);
    const nan = node(3, NaN, 4, 5, 6);
    assert.deepEqual(snapshotGeometry([nan])[0].pos, [0, 4]);
});

test('planRestore 跳过已删除节点', () => {
    const a = node(1, 1, 1, 1, 1);
    const b = node(2, 2, 2, 2, 2);
    const s = snapshotGeometry([a, b]);
    const plan = planRestore(s, new Set([b]));
    assert.equal(plan.length, 1);
    assert.equal(plan[0].node, b);
});

test('空栈 undo/redo 返回 null', () => {
    const h = createHistory();
    assert.equal(h.undo([]), null);
    assert.equal(h.redo([]), null);
});
