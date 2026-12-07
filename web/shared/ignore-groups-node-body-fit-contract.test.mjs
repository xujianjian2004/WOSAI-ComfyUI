import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 契约：忽略编组节点的固定宽度内容必须始终居中于宿主卡片，且不得溢出边界。
// 背景：DOM Widget 实际可用宽 = node.size − 宿主内缩（经典 20、Nodes 2.0 24）。
// 旧实现按 isNodes20Mode() 补偿，但节点创建期 Vue body 未挂载 ⇒ 补偿恒 0；
// 且 LiteGraph 的 setSize 不读 node.minSize ⇒ 拖拽/恢复可把节点压到内容宽度以下。
function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const IG = source("../ignore-groups.js");
const CSS = source("../styles/ignore-groups.css");
const VARS = source("../styles/wosai-variables.css");
const DOM_WIDGET = source("../shared/dom-widget.js");

function scaledSizeBody() {
    const match = IG.match(/function scaledSize\(\) \{([\s\S]*?)\n {4}\}/);
    assert.ok(match, "找不到 scaledSize() 实现");
    return match[1];
}

test("宽度补偿是无状态常量，覆盖两种前端的宿主内缩", () => {
    const m = IG.match(/const IG_WIDGET_HOST_INSET = (\d+);/);
    assert.ok(m, "缺少 DOM Widget 宿主内缩补偿常量");
    // 实测：经典 20、Nodes 2.0 24（12/边）⇒ 常量为两者最大值，否则 Nodes 2.0 下内容溢出
    assert.ok(Number(m[1]) >= 24, "补偿必须覆盖两种宿主内缩的最大值 24");

    const body = scaledSizeBody();
    const widthLine = body.split("\n").find((line) => line.includes("calcWidth()"));
    assert.ok(widthLine, "scaledSize 宽度必须由 calcWidth() 推导");
    assert.match(widthLine, /IG_WIDGET_HOST_INSET/);
    assert.doesNotMatch(widthLine, /isNodes20Mode/,
        "宽度不得依赖创建期必然为 false 的模式探测");
    // 高度仍按模式补偿垂直 padding，不应被顺手删掉
    assert.match(body, /padY/);
});

test("setSize 入口硬夹取到当前最小尺寸，且清理时恢复", () => {
    assert.match(IG, /const _origSetSizeFn = node\.setSize;/,
        "必须保存原始 setSize 以便恢复");
    const wrap = IG.match(/node\.setSize = function \(size\) \{([\s\S]*?)\n {8}\};/);
    assert.ok(wrap, "找不到 setSize 包装实现");
    assert.match(wrap[1], /const min = scaledSize\(\);/, "夹取基准必须是当前缩放档的尺寸");
    assert.match(wrap[1], /liftToMinimum\(size, min\)/,
        "夹取必须走共享纯函数，避免与 _igEnsureMinimumSize 两套口径");
    assert.match(wrap[1], /_origSetSizeFn\.call\(this,/);
    assert.match(IG, /if \(_origSetSizeFn\) node\.setSize = _origSetSizeFn;/,
        "节点销毁时必须恢复原实现");
});

test("内容在宿主卡片内居中，且不允许被 flex 压缩回溢出", () => {
    const root = CSS.match(/\.wosai-ig \{([\s\S]*?)\n\}/);
    assert.ok(root, "找不到 .wosai-ig 规则");
    assert.match(root[1], /display:\s*flex/);
    assert.match(root[1], /justify-content:\s*center/);

    const content = CSS.match(/\.wosai-ig-content \{([\s\S]*?)\n\}/);
    assert.ok(content, "找不到 .wosai-ig-content 规则");
    assert.match(content[1], /flex:\s*none/);
});

test("DOM widget 宽度锚定 node.size，避免点击标题后覆盖层收窄", () => {
    /* 实测：前端 WidgetLegacy.draw() 在点击标题时把 widget.width 写成隐藏
       legacy 宿主的 clientWidth（245）⇒ 覆盖层容器 375→225，固定宽度内容
       被 flex 居中挤出卡片。防线 = 宽度只认 node.size，上游写入丢弃。 */
    assert.match(DOM_WIDGET, /export function pinWidgetWidthToNode/,
        "共享层必须提供宽度锚定工具");
    assert.match(DOM_WIDGET, /set: \(\) => \{\}/,
        "宽度写入必须被丢弃，否则上游会再次覆盖");
    assert.match(IG, /import \{[^}]*pinWidgetWidthToNode[^}]*\} from "\.\/shared\/dom-widget\.js"/,
        "忽略编组必须引用共享锚定工具");
    assert.match(IG, /pinWidgetWidthToNode\(domWidget, node\)/,
        "忽略编组的 DOM widget 必须锚定到 node.size");
    assert.doesNotMatch(IG, /domWidget\.width\s*=/,
        "不得再自行写 widget.width（真源只有 node.size）");
});

test("已删除令牌不得回流（无自动防线，靠本断言兜住）", () => {
    assert.doesNotMatch(VARS, /--ws-ig-node-body-padding-x/);
    assert.doesNotMatch(IG, /--ws-ig-node-body-padding-x/);
    // 垂直方向仍在使用，不能一起删掉
    assert.match(VARS, /--ws-ig-node-body-padding-y/);
    assert.match(IG, /--ws-ig-node-body-padding-y/);
});
