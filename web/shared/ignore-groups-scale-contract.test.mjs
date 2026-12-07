// 忽略编组缩放契约：操作缩放比滑块后，node.size 必须严格跟随档位变化。
// 背景：_applyScale() 原先只调用 _igEnsureMinimumSize()，该函数会保留当前
// 较大的 node.size，导致缩小档位时节点尺寸不跟随收缩。
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
    IG_WIDGET_HOST_INSET,
    liftToMinimum,
    scaledDimensions,
} from "./ignore-groups-geometry.js";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SOURCE = fs.readFileSync(path.join(ROOT, "ignore-groups.js"), "utf8");

function extractFunctionBody(code, name) {
    const start = code.indexOf(`function ${name}`);
    if (start === -1) return null;
    const brace = code.indexOf("{", start);
    if (brace === -1) return null;
    let depth = 0;
    let end = -1;
    for (let i = brace; i < code.length; i += 1) {
        if (code[i] === "{") depth += 1;
        else if (code[i] === "}") {
            depth -= 1;
            if (depth === 0) { end = i + 1; break; }
        }
    }
    return code.slice(brace, end);
}

const APPLY_SCALE_BODY = extractFunctionBody(SOURCE, "_applyScale");
const ENSURE_MIN_BODY = extractFunctionBody(SOURCE, "_igEnsureMinimumSize");

test("_applyScale 存在且包含缩放样式更新", () => {
    assert.ok(APPLY_SCALE_BODY, "必须能抽取出 _applyScale 函数体");
    assert.match(APPLY_SCALE_BODY, /contentEl\.style\.zoom\s*=\s*.*String\(s\)/,
        "必须设置 contentEl.style.zoom 为当前档位");
    assert.match(APPLY_SCALE_BODY, /rootEl\.style\.height\s*=\s*\(\s*bh\s*\*\s*s\s*\)\s*\+\s*"px"/,
        "必须按缩放后的内容高度更新 rootEl（原生标题带随缩放比放大，不再需要覆盖位移）");
    assert.ok(!APPLY_SCALE_BODY.includes("marginTop"),
        "面板由 widget.y 静态锚在框内，不得再用负 marginTop 上移");
});

test("_applyScale 必须直接按 scaledSize() 设置 node.size（不只是保证最小尺寸）", () => {
    assert.match(APPLY_SCALE_BODY, /_igSetNodeSize\(\s*scaledSize\(\)\s*\)/,
        "缩放后必须直接把 node.size 设为 scaledSize()，否则缩小档位不会收缩");
});

test("_applyScale 仍应先设置 minSize / DOM 最小约束，再写精确尺寸", () => {
    const ensureIndex = APPLY_SCALE_BODY.indexOf("_igEnsureMinimumSize()");
    const setIndex = APPLY_SCALE_BODY.indexOf("_igSetNodeSize(scaledSize())");
    assert.ok(ensureIndex !== -1, "_applyScale 必须调用 _igEnsureMinimumSize 以设置 minSize");
    assert.ok(setIndex !== -1, "_applyScale 必须调用 _igSetNodeSize(scaledSize())");
    assert.ok(ensureIndex < setIndex,
        "必须先设 minSize/DOM 约束，再写精确尺寸，保证 Nodes 2.0 外框尊重下限");
});

test("尺寸夹取保持「只抬升、不收缩」语义（行为断言）", () => {
    assert.ok(ENSURE_MIN_BODY, "必须能抽取出 _igEnsureMinimumSize 函数体");
    assert.match(ENSURE_MIN_BODY, /liftToMinimum\(/, "最小尺寸约束必须走共享纯函数");
    assert.deepEqual(liftToMinimum([100, 80], [120, 60]), [120, 80]);
    assert.deepEqual(liftToMinimum([400, 500], [120, 60]), [400, 500]);
    assert.deepEqual(liftToMinimum(undefined, [120, 60]), [120, 60]);
    assert.deepEqual(scaledDimensions(375, 200, 2, IG_WIDGET_HOST_INSET, 4), [798, 408]);
    // 375 内容 + 24 宿主内缩（经典 20 / Nodes 2.0 24，取大者）
    assert.deepEqual(scaledDimensions(375, 200, 0, IG_WIDGET_HOST_INSET), [399, 200]);
});

function extractSliderHandler(code, eventName) {
    const marker = `zSlider.addEventListener("${eventName}", () => {`;
    const start = code.indexOf(marker);
    if (start === -1) return null;
    const brace = code.indexOf("{", start);
    let depth = 0;
    for (let i = brace; i < code.length; i += 1) {
        if (code[i] === "{") depth += 1;
        else if (code[i] === "}") {
            depth -= 1;
            if (depth === 0) return code.slice(brace + 1, i);
        }
    }
    return null;
}

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

test("缩放比滑条拖动中不改尺寸，松手后一次性应用", () => {
    const input = extractSliderHandler(SOURCE, "input");
    const change = extractSliderHandler(SOURCE, "change");
    assert.ok(input, "必须能抽取出 zSlider 的 input 处理");
    assert.ok(change, "必须能抽取出 zSlider 的 change 处理");
    const inputCode = stripComments(input);
    assert.match(inputCode, /igScale\s*=\s*parseFloat/, "拖动中仍要更新档位变量");
    assert.match(inputCode, /zVal\.textContent/, "拖动中仍要更新数值显示");
    assert.doesNotMatch(inputCode, /_applyScale|applyPopupScale|\bsave\s*\(|style\.zoom|setSize/,
        "拖动中禁止重排节点/重绘画布/持久化，否则节点会弹跳闪烁且滑条会跳走");
    assert.match(change, /_applyScale\(\)/, "松手后必须应用节点缩放");
    assert.match(change, /applyPopupScale\(\)/, "松手后必须应用弹窗缩放");
    assert.match(change, /save\(\)/, "松手后必须持久化档位");
});
