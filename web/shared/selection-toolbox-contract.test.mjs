// 选中工具栏接线契约：守住「一功能一入口」与原生按钮可发现性。
// 背景：截图中存在两个重复对齐入口（AusBoss 英文面板 + ComfyUI 原生
// ArrangeButton），且原生按钮在 ComfyUI 1.58.x 因 testid 落在组件包装层、
// 部分按钮缺定义而丢了中文标签。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const hub = source("../hub-bar.js");
const ext = source("../../extension.json");
const zh = JSON.parse(source("../locales/zh/menus.json"));
const en = JSON.parse(source("../locales/en/menus.json"));

test("对齐入口去重：AusBoss + 两个原生对齐图标都被标记且 CSS 隐藏", () => {
    assert.match(hub, /toolbox\.querySelectorAll\("\.ausboss-line-up-icon"\)/);
    // 真机 DOM 证据（2026-12-07 dump）：原生「整理」= layout-dashboard，
    // 原生「对齐」= align-start-vertical；旧假设 layout-grid 仅作旧版兼容。
    assert.match(hub, /icon-\[lucide--layout-dashboard\]/);
    assert.match(hub, /icon-\[lucide--align-start-vertical\]/);
    assert.match(hub, /icon-\[lucide--layout-grid\]/); // 旧版兼容
    assert.match(hub, /function _dedupeAlignButtons\(toolbox\)/);
    assert.match(hub, /button\[data-wosai-dedupe-align\]/);
    assert.match(hub, /button:has\(\.ausboss-line-up-icon\)/);
    // 面板级兜底：命令面板仍可打开 AusBoss 面板，入口隐藏不足以消解重复。
    assert.match(hub, /body > \.ausboss-line-up/);
});

test("颜色按钮 aria 识别 + 结构兜底（真机 data-testid 恒为 null）", () => {
    assert.match(hub, /ariaLabelKey: "nativeColor"/);
    assert.match(hub, /action\.ariaLabelKey/);
    assert.match(hub, /i\.pi\.pi-circle-fill/);
    assert.match(hub, /icon-\\\\\[lucide--chevron-down\\\\\]/);
});

test("选区变化后重新 skin + 去重（修 Vue 重建按钮导致标记丢失）", () => {
    const q = hub.match(/function _queueMiniBarSelectionRestore\(\) \{[\s\S]*?\n\}/);
    assert.ok(q, "选区恢复 helper 缺失");
    assert.match(q[0], /_applySelectionToolboxCaptions\(\)/);
});

test("原生按钮双路识别：iconClass 兜底覆盖 testId 落在包装层的情况", () => {
    const helperMatch = hub.match(/function _findNativeToolboxButton\(toolbox, action\) \{[\s\S]*?\n\}/);
    assert.ok(helperMatch, "双路查找 helper 缺失");
    const helper = helperMatch[0];
    assert.match(helper, /if \(action\.testId\)/);
    assert.match(helper, /if \(action\.iconClass\)/);
    // delete/subgraph/bypass/more 都补了 iconClass 兜底
    assert.match(hub, /\{ testId: "delete-button", iconClass: "icon-\[lucide--trash-2\]"/);
    assert.match(hub, /\{ testId: "bypass-button", iconClass: "icon-\[lucide--redo-dot\]"/);
});

test("原生刷新按钮补齐中文标签与图标", () => {
    assert.match(hub, /\{ testId: "refresh-button", iconClass: "icon-\[lucide--refresh-cw\]", key: "refresh", labelKey: "nativeRefresh" \}/);
    assert.match(hub, /refresh:\s*'<svg/);
    assert.ok(zh.layoutToolkit.nativeRefresh, "zh 缺少 nativeRefresh");
    assert.ok(en.layoutToolkit.nativeRefresh, "en 缺少 nativeRefresh");
});

test("去重保留 WOSAI 自己的对齐命令，不误伤", () => {
    assert.match(hub, /CORE_COMMANDS\.align/);
    assert.match(hub, /_openCoreAction\("align"\)/);
    assert.match(hub, /__wosaiOpenAlignPanel/);
});

test("原生按钮中文标签：testid 查找不再限定 button 元素", () => {
    assert.doesNotMatch(hub, /toolbox\.querySelector\(`button\[data-testid="\$\{action\.testId\}"\]`\)/);
    assert.match(hub, /toolbox\.querySelector\(`\[data-testid="\$\{action\.testId\}"\]`\)/);
    assert.match(hub, /_buttonAnchor\(marked\)/);
});

test("原生颜色选择器弹窗守卫兼容包装层", () => {
    assert.match(hub, /toolbox\.querySelector\('\[data-testid="color-picker-button"\]'\)/);
    assert.match(hub, /\[data-testid="color-picker-button"\] ~ \.absolute/);
});

test("原生按钮标签键中英双语齐备", () => {
    const keys = ["delete", "nativeInfo", "nativeColor", "nativeSubgraph", "nativeIgnore", "nativeRefresh"];
    for (const key of keys) {
        assert.ok(zh.layoutToolkit[key], `zh 缺少 ${key}`);
        assert.ok(en.layoutToolkit[key], `en 缺少 ${key}`);
    }
});

test("原生建组按钮去重：它真身是 Comfy.Graph.GroupSelectedNodes", () => {
    // 真机命令表：lucide--frame 那颗按钮的 handler = new LGraphGroup() + resizeTo，
    // 中文被译成「框选节点」⇒ 与 WOSAI 创建分组同能力双入口，必须隐藏原生那颗。
    assert.match(hub, /function _dedupeNativeGroupButton\(button\)/);
    assert.match(hub, /button\.setAttribute\("data-wosai-dedupe-group", ""\)/);
    assert.match(hub, /button\[data-wosai-dedupe-group\]/);
    assert.match(hub, /if \(frameButton\) _dedupeNativeGroupButton\(frameButton\)/);
    // 不能再把它 skin 成「框选」——那正是误导来源
    assert.doesNotMatch(hub, /_skinMiniButton\(frameButton, "frame"/);
    assert.doesNotMatch(hub, /nativeFrame/);
    assert.equal(zh.layoutToolkit.nativeFrame, undefined);
    assert.equal(en.layoutToolkit.nativeFrame, undefined);
});

test("扩展命令分发按 id 隔离：group 不会被 autoConnect 快捷分支截走", () => {
    // 真机复现：点工具栏「分组」按钮无反应——旧实现无条件读取
    // window.__wosaiAutoConnect，任何扩展命令都会去执行速联。
    const fn = hub.match(/async function _runExtraAction\(id, event\) \{[\s\S]*?\n\}/);
    assert.ok(fn, "_runExtraAction 缺失");
    const body = fn[0];
    assert.match(body, /if \(id === "autoConnect"\) \{/);
    const autoBlock = body.slice(body.indexOf('if (id === "autoConnect") {'));
    assert.match(autoBlock, /quickToast\(t\("menus\.hubBar\.linkNotLoaded"\)\);\s*\n\s*return;/);
    assert.match(body, /const entry = _extras\(\)\.get\(id\);/);
    // 快捷分支之后不能再出现「与 id 无关」的 __wosaiAutoConnect 直取
    const afterAuto = body.slice(body.indexOf("const entry = _extras().get(id);"));
    assert.doesNotMatch(afterAuto, /__wosaiAutoConnect/);
});

test("入口版本号随内容递增", () => {
    assert.match(ext, /web\/hub-bar\.js\?v=93/);
});

test("每个 mini action 都有图标：否则 skin 静默跳过、图注压在图标上", () => {
    // 真机复现（2026-12-07）：分组按钮 skinned=false、尺寸 28×32，而图注
    // ::after 定位 bottom:7px ⇒ 文字叠在图标上。根因是分组没有登记 mini
    // action、MINI_ICON 也没有对应图标，_skinMiniButton 直接 return。
    const block = hub.match(/const COMMAND_MINI_ACTIONS = Object\.freeze\(\{([\s\S]*?)\n\}\);/);
    assert.ok(block, "COMMAND_MINI_ACTIONS 缺失");
    const actions = [...block[1].matchAll(/:\s*"([A-Za-z]+)"/g)].map((m) => m[1]);
    assert.ok(actions.includes("group"), "分组未登记 mini action");
    const iconKeys = new Set([...hub.matchAll(/^ {4}([A-Za-z]+):\s*'<svg/gm)].map((m) => m[1]));
    for (const key of actions) {
        assert.ok(iconKeys.has(key), `MINI_ICON 缺少 ${key}，skin 会静默跳过`);
    }
});

test("扩展命令通用兜底：自带 svg 也必须 skin，不能只挂图注", () => {
    assert.match(hub, /const _extraSvgs = new Map\(\)/);
    assert.match(hub, /_extraSvgs\.set\(commandId, def\.svg\)/);
    assert.match(hub, /else if \(!_skinExtraMiniButton\(button, commandId, label\)\)/);
    const fn = hub.match(/function _skinExtraMiniButton\(button, commandId, label\) \{[\s\S]*?\n\}/);
    assert.ok(fn, "_skinExtraMiniButton 缺失");
    assert.match(fn[0], /_skinMiniButton\(button, commandId\.slice\(EXTRA_COMMAND_PREFIX\.length\), label, svg\)/);
});
