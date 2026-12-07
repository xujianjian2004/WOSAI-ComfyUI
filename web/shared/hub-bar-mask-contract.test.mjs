import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

test("MaskEditor button is skinned with icon class and caption label", () => {
    const hubBar = source("../hub-bar.js");

    const actionsMatch = hubBar.match(/const NATIVE_MINI_ACTIONS = Object\.freeze\(\[[\s\S]*?\]\);/);
    assert.ok(actionsMatch, "NATIVE_MINI_ACTIONS not found");
    const actions = actionsMatch[0];

    assert.match(actions, /key:\s*"mask"/);
    assert.match(actions, /iconClass:\s*"icon-\[comfy--mask\]"/);
    assert.match(actions, /labelKey:\s*"nativeMask"/);

    // 查找逻辑已抽成 _findNativeToolboxButton：testId 优先 + iconClass 兜底，
    // 两条路径都能反查到按钮（新版 testid 落在包装层时靠图标兜底）。
    const helperMatch = hubBar.match(/function _findNativeToolboxButton\(toolbox, action\) \{[\s\S]*?\n\}/);
    assert.ok(helperMatch, "_findNativeToolboxButton not found");
    const helper = helperMatch[0];
    assert.match(helper, /if \(action\.testId\)/);
    assert.match(helper, /_buttonAnchor\(marked\)/);
    assert.match(helper, /if \(action\.iconClass\)/);
    assert.match(helper, /_buttonAnchor\(icon\)/);
    assert.match(hubBar, /const button = _findNativeToolboxButton\(toolbox, action\)/);

    assert.match(hubBar, /mask:\s*'<svg[\s\S]*?<\/svg>'/);
});

test("MaskEditor caption label exists in both i18n locales", () => {
    const zh = JSON.parse(source("../locales/zh/menus.json"));
    const en = JSON.parse(source("../locales/en/menus.json"));

    assert.equal(zh.layoutToolkit.nativeMask, "遮罩");
    assert.equal(en.layoutToolkit.nativeMask, "Mask");
});
