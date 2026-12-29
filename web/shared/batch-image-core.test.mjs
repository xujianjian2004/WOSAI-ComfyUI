import assert from "node:assert/strict";
import test from "node:test";
import { labelOf, normalizeMetas, resolveSelection, serializeMetas, thumbUrl } from "./batch-image-core.js";

test("normalizeMetas rejects traversal, absolute paths, and unknown types", () => {
    const result = normalizeMetas([
        { filename: "a.png", subfolder: "sub", type: "temp" },
        { filename: "../secret.png", type: "input" },
        { filename: "/etc/passwd", type: "input" },
        { filename: "b.jpg", subfolder: "a/../b", type: "input" },
        { filename: "c.webp", type: "remote" },
        { filename: "d.png", subfolder: "ok/dir", type: "output" },
    ]);
    assert.deepEqual(result, [
        { filename: "a.png", subfolder: "sub", type: "temp" },
        { filename: "d.png", subfolder: "ok/dir", type: "output" },
    ]);
});

test("normalizeMetas keeps unicode names while still blocking unsafe paths", () => {
    const result = normalizeMetas([
        { filename: "我的 图片.png", type: "temp" },
        { filename: "图 1.jpg", subfolder: "参考 图", type: "input" },
        { filename: "a/b.png", type: "input" },
        { filename: "a..png", type: "input" },
    ]);
    assert.deepEqual(result, [
        { filename: "我的 图片.png", subfolder: "", type: "temp" },
        { filename: "图 1.jpg", subfolder: "参考 图", type: "input" },
    ]);
});

test("serializeMetas round-trips a normalized list", () => {
    const metas = [{ filename: "x.png", subfolder: "", type: "temp" }];
    assert.deepEqual(normalizeMetas(serializeMetas(metas)), metas);
    assert.equal(serializeMetas("not json"), "[]");
});

test("thumbUrl uses rgb channel and encodes subfolder", () => {
    const url = thumbUrl({ filename: "a b.png", subfolder: "my dir", type: "temp" });
    assert.match(url, /^\/view\?/);
    assert.match(url, /channel=rgb/);
    assert.match(url, /filename=a\+b\.png/);
    assert.match(url, /subfolder=my\+dir/);
});

test("labelOf skips empty parts", () => {
    assert.equal(labelOf({ filename: "a.png", subfolder: "", type: "temp" }), "temp/a.png");
});

test("resolveSelection matches the backend range rules", () => {
    assert.deepEqual(resolveSelection(4, -1, -1, -1), [3]);
    assert.deepEqual(resolveSelection(4, 0, -1, -1), [0]);
    assert.deepEqual(resolveSelection(4, -1, 1, 2), [1, 2]);
    assert.deepEqual(resolveSelection(4, -1, 3, 1), [1, 2, 3]);
    assert.deepEqual(resolveSelection(0, -1, -1, -1), []);
});
