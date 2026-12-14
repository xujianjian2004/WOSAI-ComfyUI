import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 契约：对齐面板的「悬停预览」是一条完整链路 —— 进入按钮画蓝色虚线、点击应用、
//   移出/关面板立刻撤掉；且预览只算坐标，绝不写节点（写入必须留给 apply*，才可撤销）。
//   另有一条双前端约束：预览必须是 DOM 覆盖层，不能画在 canvas 前景 ——
//   Nodes 2.0 的节点是 DOM 卡片，canvas 在它下面，画在 canvas 上的幽灵框会被整块遮住。

function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const align = source("../shared/layout-align.js");
const preview = source("../shared/align-preview.js");
const vars = source("../styles/wosai-variables.css");
const panelCss = source("../styles/layout-toolkit.css");
const manifest = JSON.parse(source("../../extension.json"));
const domWidget = source("../shared/dom-widget.js");

function blockBetween(startMarker, endMarker) {
    const start = align.indexOf(startMarker);
    assert.ok(start >= 0, `未找到片段起点：${startMarker}`);
    const end = align.indexOf(endMarker, start);
    assert.ok(end > start, `未找到片段终点：${endMarker}`);
    return align.slice(start, end);
}

test("每个会改几何的按钮都接了悬停预览，一个都不能漏", () => {
    for (const cmd of ["left", "right", "top", "bottom"]) {
        assert.match(align, new RegExp(`_previewAlign\\("${cmd}"\\)`), `方向键 ${cmd} 缺少预览`);
    }
    for (const cmd of ["eq_w", "eq_h", "eq_both"]) {
        assert.match(align, new RegExp(`_previewResize\\("${cmd}"\\)`), `尺寸键 ${cmd} 缺少预览`);
    }
    assert.match(align, /_previewFlow\('horizontal'\)/);
    assert.match(align, /_previewFlow\('vertical'\)/);
    assert.match(align, /_previewStretch\(c\)/);
    assert.match(align, /_previewResetSize/);
});

test("预览生产者只算坐标，不写节点", () => {
    const section = blockBetween("── 悬停预览", "── 重置尺寸");
    assert.doesNotMatch(section, /\.pos\s*=/, "预览不得写 node.pos");
    assert.doesNotMatch(section, /\.size\s*=/, "预览不得写 node.size");
    assert.doesNotMatch(section, /\bsetSize\(/, "预览不得改尺寸");
    assert.doesNotMatch(section, /apply[A-Z]/, "预览不得调用 apply*（写入必须走带 undo 的路径）");
    // 预览与执行必须同源计算，否则「看到的」和「点完的」会不一致
    assert.match(section, /compute\(boxes, cmd, \{ anchorIdx: findAnchorIdx\(boxes\) \}\)/);
    assert.match(section, /flowLayout\(boxesFromNodes\(nodes/);
});

test("进入即画、移出即撤，点击先撤再应用", () => {
    assert.match(align, /button\.addEventListener\("pointerenter", show\)/);
    assert.match(align, /button\.addEventListener\("pointerleave", clearAlignPreview\)/);
    assert.match(align, /button\.addEventListener\("pointercancel", clearAlignPreview\)/);
    assert.match(align, /button\.addEventListener\("blur", clearAlignPreview\)/);
    assert.match(align, /button\.addEventListener\("click", clearAlignPreview\)/);
    // 点击处理器自己也要撤：监听器顺序可能随重构改变，不能只赌事件顺序
    assert.match(align, /clearAlignPreview\(\); action\(\);/);
    // 选区落定、面板关闭都必须撤
    assert.match(align, /\/\/ 选区一落定就撤预览[\s\S]{0,120}clearAlignPreview\(\);/);
    assert.match(align, /\/\/ 面板一收，悬停前提就消失了[\s\S]{0,160}clearAlignPreview\(\);/);
});

test("前景绘制钩子只做位置同步，注册与回收成对", () => {
    assert.match(align, /registerForegroundDraw\(syncAlignPreview\)/);
    assert.match(align, /unregisterForegroundDraw\(syncAlignPreview\)/);
    assert.match(align, /_ensurePreviewDrawer\(\);/);
    // 钩子必须每帧按画布变换同步，否则平移/缩放后幽灵框会漂在旧位置
    // 钩子签名是 (ctx, canvas)：画布实例在第二个参数，取错就会按 scale=1 画偏
    assert.match(preview, /export function syncAlignPreview\(ctxOrCanvas, maybeCanvas\)/);
    assert.match(preview, /const canvas = maybeCanvas[\s\S]{0,100}globalThis\.app\?\.canvas/);
});

test("预览用 DOM 覆盖层，不画 canvas 前景（Nodes 2.0 会遮住）", () => {
    assert.match(preview, /document\.createElement\("div"\)/);
    assert.match(preview, /className = "wosai-align-preview"/);
    assert.match(preview, /className = "wosai-align-ghost"/);
    assert.match(preview, /className = `wosai-align-guide is-\$\{guide\.axis\}`/);
    // 不得出现 canvas 画线调用：画在 canvas 上会被 DOM 节点卡片遮住
    assert.doesNotMatch(preview, /ctx\.stroke\(/);
    assert.doesNotMatch(preview, /setLineDash/);
    // 覆盖层必须指针穿透，否则会挡住画布拖动
    const host = panelCss.match(/\.wosai-align-preview \{[^}]*\}/)?.[0] ?? "";
    assert.match(host, /pointer-events: none;/);
    assert.match(host, /position: fixed;/);
    assert.match(host, /z-index: var\(--ws-z-align-preview\);/);
});

test("悬停预览的虚线、颜色、圆角全部由令牌与样式表提供", () => {
    const ghost = panelCss.match(/\.wosai-align-ghost \{[^}]*\}/)?.[0] ?? "";
    assert.match(ghost, /border: var\(--ws-align-preview-border-width\) dashed var\(--ws-align-preview\);/);
    assert.match(ghost, /border-radius: var\(--ws-align-preview-radius\);/);
    assert.match(panelCss, /\.wosai-align-guide\.is-x \{\s*border-left: var\(--ws-align-preview-guide-width\) dashed var\(--ws-align-preview\);/);
    assert.match(panelCss, /\.wosai-align-guide\.is-y \{\s*border-top: var\(--ws-align-preview-guide-width\) dashed var\(--ws-align-preview\);/);
    // 几何令牌必须真的定义，别让 var() 落空后虚线变成 0 宽
    assert.match(vars, /--ws-align-preview-border-width:\s*2px;/);
    assert.match(vars, /--ws-align-preview-guide-width:\s*1px;/);
    assert.match(vars, /--ws-align-preview-radius:\s*6px;/);
    // JS 里不许写死颜色（lint 有硬编码检查，这里再兜一层语义）
    assert.doesNotMatch(preview, /#[0-9a-f]{3,8}\b/i, "预览逻辑不得硬编码颜色");
    assert.doesNotMatch(preview, /\d+px\b/, "预览逻辑不得硬编码像素尺寸");
});

test("预览色深浅主题都定义，层级低于面板、高于节点层", () => {
    const darkStart = vars.indexOf("\n:root,");
    const lightStart = vars.lastIndexOf("\n[data-theme=\"light\"]");
    assert.ok(darkStart >= 0 && lightStart > darkStart, "未找到深浅主题块");
    const dark = vars.slice(darkStart, lightStart);
    const light = vars.slice(lightStart);
    assert.match(dark, /--ws-align-preview:\s*#[0-9a-f]{6};/i, "深色主题缺少预览色");
    assert.match(light, /--ws-align-preview:\s*#[0-9a-f]{6};/i, "浅色主题缺少预览色");

    const zPreview = Number(/--ws-z-align-preview:\s*(\d+);/.exec(dark)?.[1]);
    const zPanel = Number(/--ws-z-panel:\s*(\d+);/.exec(dark)?.[1]);
    assert.ok(Number.isFinite(zPreview) && Number.isFinite(zPanel), "缺少层级令牌");
    assert.ok(zPreview > 1, "幽灵框必须高于画布/节点层");
    assert.ok(zPreview < zPanel, "幽灵框不得盖住 WOSAI 面板");

    // 令牌表与 dom-widget 的副引用版本必须和清单一致，否则新色会被旧 CSS 缓存吞掉
    const manifestVar = manifest.css.find(entry => entry.includes("wosai-variables.css"));
    const manifestVersion = /\?v=(\d+)$/.exec(manifestVar)?.[1];
    const domVersion = /wosai-variables\.css\?v=(\d+)/.exec(domWidget)?.[1];
    assert.ok(manifestVersion && domVersion, "未找到 wosai-variables.css 的版本引用");
    assert.equal(domVersion, manifestVersion, "wosai-variables.css 版本双源必须相等");
});

test("预览坐标把标题条算进可见矩形", () => {
    // 对齐引擎的 y 是主体顶边；幽灵框要按可见矩形画，必须减掉标题高
    assert.match(align, /function _visualBoxes\(results\)/);
    assert.match(align, /y: r\.y - th/);
});
