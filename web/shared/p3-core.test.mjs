import test from "node:test";
import assert from "node:assert/strict";
import {
    DIRECTION_PRESETS,
    MAX_SEED,
    clampSeed,
    normalizeDirections,
    normalizeSeedBounds,
    padToAxes,
    pushSeedHistory,
    quantizeAxis,
    randomSeed,
    slotGeometry,
    stepSeed,
} from "./p3-core.js";

test("seed bounds and stepping wrap within range", () => {
    assert.deepEqual(normalizeSeedBounds(-5, MAX_SEED + 100), { low: 0, high: MAX_SEED });
    assert.deepEqual(normalizeSeedBounds(10, 5), { low: 10, high: 10 });
    assert.deepEqual(normalizeSeedBounds(undefined, undefined), { low: 0, high: MAX_SEED });
    assert.deepEqual(normalizeSeedBounds(0, undefined), { low: 0, high: MAX_SEED });
    assert.deepEqual(normalizeSeedBounds(0, "bad"), { low: 0, high: MAX_SEED });
    assert.deepEqual(normalizeSeedBounds("", ""), { low: 0, high: MAX_SEED });
    assert.equal(clampSeed(99, 0, 10), 10);
    assert.equal(stepSeed(9, 0, 10, 1), 10);
    assert.equal(stepSeed(10, 0, 10, 1), 0);
    assert.equal(stepSeed(0, 0, 10, -1), 10);
    assert.equal(randomSeed(5, 5, 5), 5);
    const picked = randomSeed(0, 100, 42);
    assert.ok(picked >= 0 && picked <= 100 && picked !== 42);
});

test("seed history deduplicates and caps at five", () => {
    assert.deepEqual(pushSeedHistory([1, 2, 3], 2), [2, 1, 3]);
    assert.deepEqual(pushSeedHistory([1, 2, 3, 4, 5], 6), [6, 1, 2, 3, 4]);
});

test("direction pairs never collide and presets are distinct", () => {
    assert.deepEqual(normalizeDirections("LEFT", "LEFT"), { input: "LEFT", output: "RIGHT" });
    assert.deepEqual(normalizeDirections("UP", "RIGHT"), { input: "UP", output: "RIGHT" });
    assert.deepEqual(normalizeDirections("BAD", "BAD"), { input: "LEFT", output: "RIGHT" });
    assert.equal(new Set(DIRECTION_PRESETS.map((p) => `${p.input}:${p.output}`)).size, DIRECTION_PRESETS.length);
    assert.deepEqual(slotGeometry("DOWN", 40, 60, 0), { x: 20, y: 60, dir: "DOWN" });
    assert.deepEqual(slotGeometry("LEFT", 40, 60, 12), { x: 0, y: 12, dir: "LEFT" });
});

test("2D pad quantization respects bounds and step", () => {
    assert.equal(quantizeAxis(15, 0, 100, 10), 20);
    assert.equal(quantizeAxis(15, 0, 100, 10, false), 15);
    assert.equal(quantizeAxis(999, 0, 100, 10), 100);
    const config = {
        minX: 0, maxX: 100, stepX: 25, snap: true,
        minY: 10, maxY: 110, stepY: 20,
    };
    assert.deepEqual(padToAxes(0.6, 0.5, config), { x: 50, y: 70 });
});
