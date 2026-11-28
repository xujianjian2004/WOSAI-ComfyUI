import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 契约：忽略编组的「选颜色」已升级为按编组名勾选的「选编组 / 快速筛选」。
// 未勾选的编组必须完全退出本节点的管理范围（列表、旁路/禁用、模式切换），
// 且选择集合要能随工作流持久化；旧颜色筛选不得残留第二套过滤路径。
function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const IG = source("../ignore-groups.js");
const STATE = source("./ignore-groups-state.js");
const CSS = source("../styles/ignore-groups.css");
const VARS = source("../styles/wosai-variables.css");
const ZH = JSON.parse(source("../locales/zh/nodes.json"));
const EN = JSON.parse(source("../locales/en/nodes.json"));

function visibleBody() {
    const match = IG.match(/function visible\(cachedAll\) \{([\s\S]*?)\n {4}\}/);
    assert.ok(match, "找不到 visible() 实现");
    return match[1];
}

test("旧颜色筛选实现与文案已完全移除", () => {
    for (const dead of ["colorFilter", "wosai_ig_color_filter", "__transparent__", "ws-ig-swatch"]) {
        assert.ok(!IG.includes(dead), `ignore-groups.js 仍残留 ${dead}`);
        assert.ok(!STATE.includes(dead), `ignore-groups-state.js 仍残留 ${dead}`);
    }
    for (const lang of [ZH, EN]) {
        const keys = lang.ignoreGroups;
        for (const dead of ["colorFilter", "none", "transparentColor"]) {
            assert.ok(!(dead in keys), `i18n 仍残留 ignoreGroups.${dead}`);
        }
    }
});

test("选择集合以编组 key 持久化，null 与空数组含义不同", () => {
    assert.match(STATE, /wosai_ig_selected_groups/);
    assert.match(STATE, /selectedGroups:\s*Array\.isArray\(/);
    assert.match(STATE, /:\s*null,/);
    const body = visibleBody();
    assert.match(body, /if \(selectedGroups !== null\)/);
    assert.match(body, /selectedGroups\.includes\(g\.key\)/,
        "身份判定必须用 key，不能用同名 title");
});

test("设置弹窗用「选编组」标签打开「快速筛选」勾选列表", () => {
    assert.match(IG, /t\('nodes\.ignoreGroups\.groupPicker'/);
    assert.match(IG, /t\('nodes\.ignoreGroups\.quickFilter'/);
    assert.match(IG, /t\('nodes\.ignoreGroups\.selectedGroups'/);
    assert.match(IG, /t\('nodes\.ignoreGroups\.selectAll'/);
    assert.match(IG, /quickTrigger\.addEventListener\("click"/);
    assert.match(IG, /quickPanel\.className = "wosai-ig-quick-panel"/);
    assert.match(IG, /forwardWheelToCanvas\(pop, \{ respectInnerScroll: true \}\)/,
        "勾选列表可滚动，弹窗的滚轮转发必须让位给内部滚动");
    assert.match(CSS, /\.wosai-ig-quick-panel \{/);
    assert.match(VARS, /--ws-ig-quick-panel-max-h:/);
});

test("全选反映当前勾选数：全选 / 半选 / 禁用三态齐全", () => {
    const panel = IG.match(/const selectAll = document\.createElement\("input"\);([\s\S]*?)\n {12}quickPanel\.appendChild\(selectAllRow\);/);
    assert.ok(panel, "找不到全选框构建代码");
    assert.match(panel[1], /selectAll\.checked = list\.length > 0 && count === list\.length/);
    assert.match(panel[1], /selectAll\.indeterminate = count > 0 && count < list\.length/);
    assert.match(panel[1], /selectAll\.disabled = list\.length === 0/);
    assert.match(IG, /function materializeSelection\(\)/,
        "首次勾选必须先把 null 全部选择具象化为 key 集合");
    assert.match(IG, /selectedGroups = null;/, "重置必须回到未筛选（全选）态");
});

test("弹窗关闭与节点销毁时撤销刷新回调，画布变化后列表同步", () => {
    assert.match(IG, /_updateQuickFilter = updateQuickFilter;/);
    assert.match(IG, /_updateQuickFilter\?\.\(\);/);
    assert.match(IG, /document\.removeEventListener\("mousedown", closeQuickPanel\)/);
    assert.equal((IG.match(/_updateQuickFilter = null;/g) || []).length >= 2, true);
});

test("中英文案与截图一致", () => {
    assert.equal(ZH.ignoreGroups.groupPicker, "选编组");
    assert.equal(ZH.ignoreGroups.quickFilter, "快速筛选");
    assert.equal(ZH.ignoreGroups.selectedGroups, "已选 {count} / {total} 个组");
    assert.equal(ZH.ignoreGroups.selectAll, "全选");
    assert.equal(EN.ignoreGroups.groupPicker, "Select Groups");
    assert.equal(EN.ignoreGroups.quickFilter, "Quick Filter");
    assert.equal(EN.ignoreGroups.selectedGroups, "{count} / {total} groups selected");
    assert.equal(EN.ignoreGroups.selectAll, "Select All");
});
