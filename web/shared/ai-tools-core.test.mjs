import assert from "node:assert/strict";
import test from "node:test";

import {
    clampInteger,
    formatImageList,
    formatPromptList,
    parseImageList,
    parsePromptList,
    patchPromptNodeInputs,
    splitPromptLines,
} from "./ai-tools-core.js";

test("image list helpers trim, drop empty lines, and round-trip", () => {
    assert.deepEqual(parseImageList(" a.png \n\n sub/b.png\r\n"), ["a.png", "sub/b.png"]);
    assert.deepEqual(parseImageList(["x.png", " ", "y.png"]), ["x.png", "y.png"]);
    assert.equal(formatImageList(["a.png", "", " b.png "]), "a.png\nb.png");
});

test("prompt list helpers tolerate invalid JSON and normalize null items", () => {
    assert.deepEqual(parsePromptList('["a", null, "b"]'), ["a", "", "b"]);
    assert.deepEqual(parsePromptList("not json"), []);
    assert.equal(formatPromptList(["a", null]), '["a",""]');
});

test("splitPromptLines normalizes newlines and drops empty entries", () => {
    assert.deepEqual(splitPromptLines(" a \\n"), ["a \\n"]);
    assert.deepEqual(splitPromptLines("a\r\nb\u2028c"), ["a", "b", "c"]);
});

test("patchPromptNodeInputs clones and patches the target node only", () => {
    const base = { output: { "7": { class_type: "X", inputs: { index: 0 } } } };
    const patched = patchPromptNodeInputs(base, 7, { mode: "single", index: 3 });
    assert.equal(patched.output["7"].inputs.index, 3);
    assert.equal(patched.output["7"].inputs.mode, "single");
    assert.equal(base.output["7"].inputs.index, 0);
    assert.equal(patchPromptNodeInputs(base, 99, { index: 0 }), null);
});

test("clampInteger floors and clamps values", () => {
    assert.equal(clampInteger(3.9, 0, 10), 3);
    assert.equal(clampInteger("bad", 2, 5), 2);
    assert.equal(clampInteger(99, 0, 5), 5);
});
