// 节点整理升级接线契约：防止「纯函数写了但面板没接」「快捷键注册却没注销」。
// 纯逻辑正确性由各模块单测覆盖，这里只守 UI / 生命周期的接线不回退。
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const align = source("../shared/layout-align.js");
const nodeColor = source("../node-color.js");
const titleRender = source("../shared/group-title-render.js");
const toolkit = source("../layout-toolkit.js");
const ext = source("../../extension.json");

test("自动排列接线：引擎调用、两种方向、间距同源", () => {
    assert.match(align, /import \{ flowLayout, boxesFromNodes \} from "\.\/flow-layout\.js";/);
    assert.match(align, /flowLayout\(boxes, dir, \{ gap: _spacingGap, titleH \}\)/);
    assert.match(align, /applyFlow\('horizontal'\)/);
    assert.match(align, /applyFlow\('vertical'\)/);
});

test("布局撤销栈接线：五种几何操作都先记录快照", () => {
    const recordCalls = align.match(/_recordGeometry\(/g) || [];
    // 定义 1 次 + applyAlign / applyResize / applyStretch / applyFlow / applyResetSize 各 1 次
    assert.ok(recordCalls.length >= 6, `快照记录点只有 ${recordCalls.length} 处`);
    assert.match(align, /export function applyResetSize\(/);
    assert.match(align, /_wosaiAfterResetSize\?\.\(\)/);
    assert.match(toolkit, /undoLayout, redoLayout,/);
    assert.match(toolkit, /if \(e\.shiftKey\) redoLayout\(\);\s*\n\s*else undoLayout\(\);/);
});

test("吸附走 pointermove 驱动，绘制期不写模型", () => {
    assert.match(toolkit, /document\.addEventListener\("pointermove", _ltPtrMoveHandler, false\)/);
    assert.match(toolkit, /computeGuides\(desired, targets\.map\(\(t\) => t\.box\), CH_SNAP_PX \/ scale/);
    // 旧实现在 onDrawForeground 里直接改 pos，逐帧叠加会漂移
    const drawSection = toolkit.slice(toolkit.indexOf("_wrappedOnDrawForeground = function"));
    assert.doesNotMatch(drawSection.slice(0, 4000), /dn\.pos\[0\] \+= g\.snapDX/);
});

test("吸附基线按节点引用而非 id 记录", () => {
    assert.match(toolkit, /baseline\.set\(t\.ref, t\.box\)/);
    assert.doesNotMatch(toolkit, /_dragBaseline\.set\(n\.id/);
});

test("网格吸附守卫只在会话内生效", () => {
    assert.match(toolkit, /g\.snapToGrid = function \(\.\.\.args\) \{ return _chSession \? false : orig\(\.\.\.args\); \};/);
});

test("尺寸统一只表达轴：3 个按钮，基准固定为选区最大", () => {
    // 等宽/等高/等尺寸 只表达轴，不再暴露「最大 / 最小」开关：
    // 多一个开关就多一次用户决策，而「最小」基准在面板里没有独立价值。
    assert.match(align, /applyResize\("eq_w"\)/);
    assert.match(align, /applyResize\("eq_h"\)/);
    assert.match(align, /applyResize\("eq_both"\)/);
    assert.doesNotMatch(align, /_sizeBase/);
    assert.doesNotMatch(align, /wosai-al-sizebase/);
    assert.doesNotMatch(align, /sizeBaseMax|sizeBaseMin/);
    // 旧的 6 按钮平铺与独立「最小尺寸」分区必须彻底消失
    assert.doesNotMatch(align, /applyResize\(cmd, 'min'\)/);
    assert.doesNotMatch(align, /sectionMinSize/);
    assert.doesNotMatch(align, /equalWidthMin/);
});

test("重置尺寸 = 回到自然尺寸，且单节点可点", () => {
    assert.match(align, /export function applyResetSize\(\)/);
    assert.match(align, /addControl\(utilityControls, "resetSize", \(\) => applyResetSize\(\), true, t\('menus\.layoutToolkit\.resetSize'\), _previewResetSize\)/);
    // 面板在 <2 个节点时整体禁用，但重置尺寸按节点各自生效，需要单独放行
    assert.match(align, /resetSizeButton\.dataset\.wosaiMinSelection = "1"/);
    assert.match(align, /Number\(button\.dataset\.wosaiMinSelection \|\| 2\)/);
});

test("组标题字号真的缩放：绘制侧按 font_size 覆盖全局常量，并随工作流持久化", () => {
    // 原生 LGraphGroup.draw() 把字号/标题条高写死成全局常量，不读 group.font_size；
    // 只改组框几何就会出现「只是上下多一截空白、字没变大」。
    assert.match(titleRender, /liteGraph\.GROUP_TEXT_SIZE = fontSize;/);
    assert.match(titleRender, /liteGraph\.NODE_TITLE_HEIGHT = titleH;/);
    // 必须成对还原，否则一次绘制就污染后续所有组的度量
    assert.match(titleRender, /liteGraph\.GROUP_TEXT_SIZE = nativeSize;/);
    assert.match(titleRender, /liteGraph\.NODE_TITLE_HEIGHT = nativeTitleH;/);
    // 字号不是原生字段：serialize / configure 都要补，否则存盘即丢
    assert.match(titleRender, /data\.font_size = fs;/);
    assert.match(titleRender, /this\.font_size = Math\.round\(fs\)/);
    // 装配点在 node-color（白字职责所在），且必须可卸装
    assert.match(nodeColor, /installGroupTitleRenderer\(\{/);
    assert.match(nodeColor, /_disposeGroupTitleRender\?\.\(\)/);
    // 组几何位移量必须来自同一套标题高度公式
    assert.match(align, /resizeGroupTitle\(box, groupFontSize\(g\), n\)/);
});

test("分组独立成面板 + 工具栏入口，不再占用对齐面板", () => {
    assert.match(align, /export function openGroupPanel\(\)/);
    assert.match(align, /export function disposeGroupPanel\(\)/);
    assert.match(align, /id = GROUP_PANEL_ID/);
    // 对齐面板里不再渲染分组分区
    assert.doesNotMatch(align, /secG\.textContent = t\('menus\.layoutToolkit\.sectionGroup'\)/);
    assert.doesNotMatch(align, /fontRow\.style\.display = "none"/);
    // 工具栏独立按钮通过 hub 注册表落地，并随扩展卸载注销
    assert.match(toolkit, /registerHubBarButton\(\{[\s\S]*?id: "group"/);
    assert.match(toolkit, /unregisterHubBarButton\("group"\)/);
    assert.match(toolkit, /onClick: \(\) => openGroupPanel\(\)/);
});

test("分组工具接线：建组 / 字号 / 静音 / 旁路", () => {
    for (const fn of ["createGroupFromSelection", "setGroupFontSize", "setGroupMode"]) {
        assert.match(align, new RegExp(`export function ${fn}\\(`), `缺少 ${fn}`);
    }
    assert.match(align, /setGroupMode\(2\)/);
    assert.match(align, /setGroupMode\(4\)/);
});

test("分组动作随选区切换：创建分组 ⇄ 拆开分组", () => {
    assert.match(align, /export function ungroupSelected\(\)/);
    assert.match(align, /function _groupActionModeForSelection\(\)/);
    assert.match(align, /return getSelectedGroups\(\)\.length \? "ungroup" : "group";/);
    assert.match(align, /_syncGroupAction\(\)/);
    // 面板打开必须按当前选区重算（面板常驻，上次关闭后选区可能已变）
    const open = align.match(/export function openGroupPanel\(\) \{[\s\S]*?\n\}/);
    assert.ok(open, "openGroupPanel 缺失");
    assert.match(open[0], /_groupActionMode = "";\s*\n\s*_syncGroupAction\(\);/);
    // 拆组只删组不删节点；选中的组被删除后必须清掉 selectedItems 里的死引用
    const ungroup = align.match(/export function ungroupSelected\(\) \{[\s\S]*?\n\}/);
    assert.ok(ungroup, "ungroupSelected 缺失");
    assert.match(ungroup[0], /graph\.beforeChange\?\.\(\)/);
    assert.match(ungroup[0], /graph\.remove\(g\)/);
    assert.match(ungroup[0], /deselectAll/);
    assert.match(ungroup[0], /canvas\?\.selectNode\?\.\(n, i > 0\)/);
    assert.match(ungroup[0], /graph\.afterChange\?\.\(\)/);
    // 选区在面板打开期间变化时要刷新，且不能用定时器（性能预算里 interval 是硬指标）
    assert.match(align, /document\.addEventListener\("pointerup", _onGroupPanelSelectionSettled, true\)/);
    assert.match(align, /document\.removeEventListener\("pointerup", _onGroupPanelSelectionSettled, true\)/);
    assert.doesNotMatch(align, /setInterval/);
});

test("生命周期：新增监听成对注销，面板销毁清历史按钮引用", () => {
    assert.match(toolkit, /document\.removeEventListener\("pointermove", _ltPtrMoveHandler, false\)/);
    assert.match(toolkit, /document\.removeEventListener\("keydown", _ltKeyUndoHandler\)/);
    assert.match(align, /_syncHistoryButtons = null;/);
});

test("自动排列置顶替换旧复合分布按钮：顶部即横向/纵向排列且仅一份", () => {
    // 真机验收：面板首行 = 横向排列 / 纵向排列；旧「水平等距+顶对齐」消失。
    const buildQuick = align.match(/function _buildQuickAlign\(\) \{[\s\S]*?\n\}/);
    assert.ok(buildQuick, "_buildQuickAlign 缺失");
    const quick = buildQuick[0];
    assert.match(quick, /addFlowControl\(ICONS\.auto, t\('menus\.layoutToolkit\.flowHorizontal'\)/);
    assert.match(quick, /addFlowControl\(ICONS\.auto_v, t\('menus\.layoutToolkit\.flowVertical'\)/);
    // 旧的两个复合分布按钮必须从 quick 区移除
    assert.doesNotMatch(quick, /quickDistHorizontalTop/);
    assert.doesNotMatch(quick, /quickDistVerticalLeft/);
    assert.doesNotMatch(quick, /applyAlign\("dist_h\+top"/);
    assert.doesNotMatch(quick, /applyAlign\("dist_v\+left"/);
    // advanced 区不再重复渲染自动排列分区
    assert.doesNotMatch(align, /secF\.textContent = t\('menus\.layoutToolkit\.sectionAutoFlow'\)/);
});

test("入口版本号随内容递增", () => {
    // 本轮：对齐面板接入悬停预览（layout-align.js 走布局入口）、幽灵框样式进 layout-toolkit.css、
    // 新增 --ws-align-preview / --ws-z-align-preview 令牌 ⇒ 三处一起递增。
    assert.match(ext, /web\/layout-toolkit\.js\?v=17/);
    // 面板布局（删掉尺寸基准开关那一行）改的是 CSS，两处版本必须成对递增
    assert.match(ext, /web\/styles\/layout-toolkit\.css\?v=30/);
    // 方向键图标尺寸走 --ws-lt-quick-dir-icon-size：令牌文件改动必须同步 dom-widget.js 的预加载版本
    assert.match(ext, /web\/styles\/wosai-variables\.css\?v=37/);
});
