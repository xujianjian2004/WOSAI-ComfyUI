import assert from "node:assert/strict";
import test from "node:test";

import {
    STORED_PAYLOAD_KEY,
    rememberComparePayload,
    storedComparePayload,
    storedCompareSide,
} from "./compare-payload-store.js";

const nodeWith = (properties = {}) => ({ properties });

test("只保留可重建字段：运行时 URL 不进属性", () => {
    const side = storedCompareSide({
        kind: "image",
        filename: "wosai_compare_a_deadbeef.png",
        subfolder: "",
        type: "temp",
        width: 256,
        height: 256,
        url: "/view?filename=x&rand=123&channel=rgb",
        batch_index: 0,
    });
    assert.deepEqual(side, {
        kind: "image",
        filename: "wosai_compare_a_deadbeef.png",
        subfolder: "",
        type: "temp",
        width: 256,
        height: 256,
        batch_index: 0,
    });
    assert.equal("url" in side, false);
});

test("没有文件名的侧一律视为空", () => {
    assert.equal(storedCompareSide(null), null);
    assert.equal(storedCompareSide({ kind: "unknown" }), null);
    assert.equal(storedCompareSide({ filename: "" }), null);
    assert.equal(storedCompareSide("nope"), null);
});

test("写入后能原样读回，且不产生多余键", () => {
    const node = nodeWith();
    rememberComparePayload(node, {
        a: { kind: "image", filename: "a.png", type: "temp", url: "/view?rand=1" },
        b: { kind: "image", filename: "b.png", type: "temp" },
    });
    assert.deepEqual(storedComparePayload(node), {
        a: { kind: "image", filename: "a.png", type: "temp" },
        b: { kind: "image", filename: "b.png", type: "temp" },
    });
});

test("内容没变时不重写属性，避免把工作流反复标脏", () => {
    const node = nodeWith();
    rememberComparePayload(node, { a: { filename: "a.png", type: "temp" }, b: null });
    const first = node.properties[STORED_PAYLOAD_KEY];
    rememberComparePayload(node, {
        a: { filename: "a.png", type: "temp", url: "/view?rand=999" },
        b: null,
    });
    assert.equal(node.properties[STORED_PAYLOAD_KEY], first, "同一内容必须复用同一个对象");
});

test("两侧都清空时删掉属性键，而不是留一个空壳", () => {
    const node = nodeWith();
    rememberComparePayload(node, { a: { filename: "a.png" }, b: null });
    assert.ok(node.properties[STORED_PAYLOAD_KEY]);
    rememberComparePayload(node, { a: null, b: null });
    assert.equal(STORED_PAYLOAD_KEY in node.properties, false);
    assert.equal(storedComparePayload(node), null);
});

test("属性缺失或损坏时安全降级", () => {
    assert.equal(storedComparePayload(null), null);
    assert.equal(storedComparePayload(nodeWith()), null);
    assert.equal(storedComparePayload(nodeWith({ [STORED_PAYLOAD_KEY]: "broken" })), null);
    assert.equal(storedComparePayload(nodeWith({ [STORED_PAYLOAD_KEY]: { a: {}, b: {} } })), null);
    const noProps = {};
    rememberComparePayload(noProps, { a: { filename: "a.png" } });
    assert.equal(noProps.properties, undefined);
});
