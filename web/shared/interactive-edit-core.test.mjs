import assert from "node:assert/strict";
import test from "node:test";
import {
    boxFromPoints, clampBox, decodeStrokes, encodeStrokes, pointToNormalized,
} from "./interactive-edit-core.js";

test("clampBox restricts oversized dimensions but keeps negative expansion", () => {
    const box = clampBox({ x: -20, y: 10, width: 99999, height: -5 }, 512, 512);
    assert.equal(box.x, -20);
    assert.equal(box.width, 16384);
    assert.equal(box.height, 1);
    assert.equal(box.source_width, 512);
});

test("boxFromPoints normalizes drags in any direction", () => {
    assert.deepEqual(
        { x: boxFromPoints({ x: 80, y: 90 }, { x: 20, y: 30 }, 100, 100).x,
          y: boxFromPoints({ x: 80, y: 90 }, { x: 20, y: 30 }, 100, 100).y,
          width: boxFromPoints({ x: 80, y: 90 }, { x: 20, y: 30 }, 100, 100).width },
        { x: 20, y: 30, width: 60 },
    );
});

test("pointToNormalized clamps to unit interval", () => {
    assert.deepEqual(pointToNormalized(-5, 250, 100, 200), [0, 1]);
    assert.deepEqual(pointToNormalized(50, 100, 100, 200), [0.5, 0.5]);
});

test("encodeStrokes and decodeStrokes round-trip", () => {
    const strokes = [[[0, 0], [0.5, 0.5], [1, 1]]];
    assert.deepEqual(decodeStrokes(encodeStrokes(strokes)), strokes);
    assert.deepEqual(decodeStrokes("invalid"), []);
    assert.deepEqual(decodeStrokes([[[2, -1]]]), [[[1, 0]]]);
});
