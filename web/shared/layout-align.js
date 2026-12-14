// ══ WOSAI 画布整理套件 —— 对齐/分布/尺寸统一 ══════════════════════════════
// 由 layout-toolkit.js 聚合调用；本模块负责对齐计算、面板与融合 HUD 的「对齐」tab。

import { t } from "./i18n.js";
import { app } from "../../../../scripts/app.js";
import { compute, resize, shrink, stretch, ALIGN_COMMANDS } from "./align-engine.js";
import { setAlignPreview, clearAlignPreview, getAlignPreview, syncAlignPreview } from "./align-preview.js";
import { registerForegroundDraw, unregisterForegroundDraw } from "./hud-kit.js";
import { flowLayout, boxesFromNodes } from "./flow-layout.js";
import { createHistory, snapshotGeometry, planRestore } from "./layout-history.js";
import { groupBoundsForNodes, resizeGroupTitle, decideGroupMode, groupBox, groupFontSize } from "./group-tools.js";
import { getGlassTheme } from "./glass-theme.js";
import { bindTip } from "./tooltip.js";
import { quickToast } from "./toast.js";
import { makeDraggable } from "./shared-utils.js";
import { calcSnapToNodeSide, getSelectedNodes, getSelectedGroups } from "./canvas-utils.js";
import { registerSelectionFollower } from "./selection-follow.js";
import { getTopToolbarRect, resolveFloatingPanelPosition } from "./panel-placement.js";
import { WOSAI_COPYRIGHT } from "./constants.js";

const PANEL_ID = "wosai-align-panel";

function getVisualH(node) {
    if (node.type === 'Reroute' || node.type === 'Reroute (rgthree)') return node.size[1];
    const titleH = (window.LiteGraph && window.LiteGraph.NODE_TITLE_HEIGHT) || 24;
    return node.size[1] + titleH;
}

function bodyH(node) {
    if (node.type === 'Reroute' || node.type === 'Reroute (rgthree)') return 0;
    return (window.LiteGraph && window.LiteGraph.NODE_TITLE_HEIGHT) || 24;
}

function getSelectedBoxes() {
    return getSelectedNodes().map(n => ({ node: n, x: n.pos[0], y: n.pos[1], w: n.size[0], h: getVisualH(n) }));
}

// 对齐引擎的盒以「主体顶边」为 y、h 含标题条；幽灵框要按可见矩形画，
// 所以把标题高减回去。Reroute 没有标题条，bodyH 返回 0，天然对得上。
function _visualBoxes(results) {
    return results.map((r) => {
        const th = bodyH(r.node);
        return { x: r.x, y: r.y - th, w: r.w, h: r.h };
    });
}

// 查找无上游连接的节点作为分布锚点（优先选最上游那个，保证分布结果一致）
function findAnchorIdx(boxes) {
    const idMap = new Map(boxes.map((b, i) => [b.node.id, i]));
    const noInput = new Set(idMap.keys());
    for (const b of boxes) {
        const inputs = b.node.inputs || [];
        for (const inp of inputs) {
            if (inp.link == null) continue;
            const graph = b.node.graph || app.canvas?.graph;
            if (!graph) continue;
            const lk = graph.links;
            const l = lk ? (lk instanceof Map ? lk.get(inp.link) : lk[inp.link]) : null;
            if (l && noInput.has(l.origin_id)) noInput.delete(l.origin_id);
        }
    }
    if (noInput.size > 0) return idMap.get([...noInput][0]) ?? 0;
    return 0;
}

// ── 布局专用撤销/重做（独立于 ComfyUI 的 Ctrl+Z）──────────────────────────
const _layoutHistory = createHistory(50);
const _aliveNodes = () => new Set(app.canvas?.graph?._nodes || app.canvas?.graph?.nodes || []);
function _recordGeometry(nodes) {
    if (nodes && nodes.length) _layoutHistory.push(snapshotGeometry(nodes));
}
function _refreshCanvas() {
    app.canvas?.setDirty?.(true, true);
    app.canvas?.draw?.(true, true);
}
function _applyHistory(target, silent) {
    if (!target) {
        if (!silent) quickToast(t('menus.layoutToolkit.noLayoutHistory'));
        return false;
    }
    const graph = app.canvas?.graph;
    graph?.beforeChange?.();
    for (const s of planRestore(target, _aliveNodes())) {
        s.node.pos = [s.pos[0], s.pos[1]];
        if (s.size) s.node.size = [s.size[0], s.size[1]];
    }
    graph?.afterChange?.();
    _refreshCanvas();
    _syncHistoryButtons?.();
    return true;
}
export function undoLayout(silent = false) {
    return _applyHistory(_layoutHistory.undo(snapshotGeometry(_aliveNodesArr())), silent);
}
export function redoLayout(silent = false) {
    return _applyHistory(_layoutHistory.redo(snapshotGeometry(_aliveNodesArr())), silent);
}
function _aliveNodesArr() {
    return app.canvas?.graph?._nodes || app.canvas?.graph?.nodes || [];
}

export function applyAlign(cmd, customGap) {
    const boxes = getSelectedBoxes();
    if (boxes.length < 2) { quickToast(t('menus.layoutToolkit.selectTwoNodes')); return; }
    const graph = app.canvas?.graph;
    graph?.beforeChange?.();
    _recordGeometry(boxes.map(b => b.node));
    const anchorIdx = findAnchorIdx(boxes);
    const res = compute(boxes, cmd, { anchorIdx, gap: customGap });
    for (const r of res) { r.node.pos = [r.x, r.y]; }
    graph?.afterChange?.();
    app.canvas?.setDirty?.(true, true);
    app.canvas?.draw?.(true, true);
}

export function applyResize(cmd, base) {
    const boxes = getSelectedBoxes();
    if (boxes.length < 2) { quickToast(t('menus.layoutToolkit.selectTwoNodes')); return; }
    let anchorIndex = boxes.length - 1;
    if (base === "anchor") {
        const cn = app.canvas?.current_node;
        const i = cn ? boxes.findIndex(b => b.node === cn) : -1;
        if (i >= 0) anchorIndex = i;
    }
    const graph = app.canvas?.graph;
    graph?.beforeChange?.();
    _recordGeometry(boxes.map(b => b.node));
    const res = resize(boxes, cmd, { base: base === "anchor" ? "anchor" : "max", anchorIndex });
    for (const r of res) {
        const n = r.node;
        const th = bodyH(n);
        if (typeof n.setSize === "function") n.setSize([r.w, r.h - th]);
        else n.size = [r.w, r.h - th];
        try { n.onResize?.(n.size); } catch (_) {}
    }
    graph?.afterChange?.();
    app.canvas?.setDirty?.(true, true);
    app.canvas?.draw?.(true, true);
    quickToast(base === "anchor" ? t('menus.layoutToolkit.resizeAnchor') : t('menus.layoutToolkit.resizeMax'));
}

export function applyStretch(cmd) {
    const boxes = getSelectedBoxes();
    if (boxes.length < 2) { quickToast(t('menus.layoutToolkit.selectTwoNodes')); return; }
    const graph = app.canvas?.graph;
    graph?.beforeChange?.();
    _recordGeometry(boxes.map(b => b.node));
    const res = stretch(boxes, cmd);
    for (const r of res) {
        const n = r.node;
        n.pos = [r.x, r.y];
        const th = bodyH(n);
        if (typeof n.setSize === "function") n.setSize([r.w, r.h - th]);
        else n.size = [r.w, r.h - th];
        try { n.onResize?.(n.size); } catch (_) {}
    }
    graph?.afterChange?.();
    app.canvas?.setDirty?.(true, true);
    app.canvas?.draw?.(true, true);
}

// ── 按连线自动排列 ──────────────────────────────────────────────────────────
export function applyFlow(dir) {
    const nodes = getSelectedNodes();
    if (nodes.length < 2) { quickToast(t('menus.layoutToolkit.selectTwoNodes')); return; }
    const titleH = bodyH(nodes[0]);
    const boxes = boxesFromNodes(nodes, app.canvas?.graph);
    const out = flowLayout(boxes, dir, { gap: _spacingGap, titleH });
    if (!out.length) return;
    const graph = app.canvas?.graph;
    graph?.beforeChange?.();
    _recordGeometry(nodes);
    for (let i = 0; i < out.length; i++) {
        const o = out[i];
        if (Number.isFinite(o.x) && Number.isFinite(o.y)) nodes[i].pos = [o.x, o.y];
    }
    graph?.afterChange?.();
    _refreshCanvas();
    quickToast(t(dir === 'vertical' ? 'menus.layoutToolkit.flowVerticalDone' : 'menus.layoutToolkit.flowHorizontalDone'));
}

// ── 悬停预览：只算目标坐标，绝不写节点 ───────────────────────────────────
//   与 apply* 共用同一份选区、同一个 anchor 规则 ⇒ 悬停看到的坐标就是点击后的坐标。
//   预览失败（选区不足 / 计算为空）返回 null，由调用方保持静默，不弹 toast。
function _previewAlign(cmd) {
    const boxes = getSelectedBoxes();
    if (boxes.length < 2) return null;
    const res = compute(boxes, cmd, { anchorIdx: findAnchorIdx(boxes) });
    return res.length ? { boxes: _visualBoxes(res), cmd } : null;
}

function _previewFlow(dir) {
    const nodes = getSelectedNodes();
    if (nodes.length < 2) return null;
    const titleH = bodyH(nodes[0]);
    const out = flowLayout(boxesFromNodes(nodes, app.canvas?.graph), dir, { gap: _spacingGap, titleH });
    if (!out.length) return null;
    return {
        boxes: out.map(o => ({ x: o.x, y: o.y - titleH, w: o.w, h: o.h })),
        // 自动排列没有共享边，不给基准线；命令只用于表达轴，不参与几何
        cmd: dir === "vertical" ? "dist_v" : "dist_h",
    };
}

function _previewResize(cmd) {
    const boxes = getSelectedBoxes();
    if (boxes.length < 2) return null;
    const res = resize(boxes, cmd, { base: "max" });
    return res.length ? { boxes: _visualBoxes(res), cmd } : null;
}

function _previewStretch(cmd) {
    const boxes = getSelectedBoxes();
    if (boxes.length < 2) return null;
    const res = stretch(boxes, cmd);
    return res.length ? { boxes: _visualBoxes(res), cmd } : null;
}

function _previewResetSize() {
    const nodes = getSelectedNodes();
    if (!nodes.length) return null;
    return { boxes: _visualBoxes(shrink(_naturalSizeBoxes(nodes))), cmd: "" };
}

/**
 * 悬停预览的唯一接线：进入 / 键盘聚焦 → 画；移出 / 取消 / 失焦 / 点击 → 撤。
 * 点击时先撤再 apply：避免「已经落地了，旧目标的幽灵框还留在画布上」。
 */
function _bindPreview(button, produce) {
    if (typeof produce !== "function") return;
    const show = () => {
        const preview = produce();
        if (preview) setAlignPreview(preview);
    };
    button.addEventListener("pointerenter", show);
    button.addEventListener("focus", show);
    button.addEventListener("pointerleave", clearAlignPreview);
    button.addEventListener("pointercancel", clearAlignPreview);
    button.addEventListener("blur", clearAlignPreview);
    button.addEventListener("click", clearAlignPreview);
}

// 前景绘制注册：面板构建时挂上，销毁时成对摘掉，避免扩展卸载后每帧空转
let _previewDrawRegistered = false;
function _ensurePreviewDrawer() {
    if (_previewDrawRegistered) return;
    registerForegroundDraw(syncAlignPreview);
    _previewDrawRegistered = true;
}

// ── 重置尺寸：每个节点回到 computeSize() 的自然宽高（单节点也可用）──────────
// 语义就是「重置」：不统一、不撑满，各自贴合自身内容。实现走 align-engine 的
// shrink()，并保留 _wosaiAfterResetSize 钩子（preset-prompt 等模块据此重建内部 DOM）。
function _naturalSizeBoxes(nodes) {
    return nodes.map(n => {
        let naturalW, naturalH;
        if (typeof n.computeSize === 'function') {
            try {
                const sz = n.computeSize();
                if (sz && sz.length >= 2 && Number.isFinite(sz[0]) && Number.isFinite(sz[1])) {
                    naturalW = Math.max(1, sz[0]);
                    naturalH = Math.max(1, sz[1]);
                }
            } catch (_) { /* 第三方 computeSize 抛异常 → 保持原尺寸 */ }
        }
        return { node: n, x: n.pos[0], y: n.pos[1], w: n.size[0], h: n.size[1], naturalW, naturalH };
    });
}

export function applyResetSize() {
    const nodes = getSelectedNodes();
    if (!nodes.length) { quickToast(t('menus.layoutToolkit.selectNode')); return; }
    // 预览与执行共用同一份自然尺寸盒，避免两处算法各自漂移
    const out = shrink(_naturalSizeBoxes(nodes));
    const graph = app.canvas?.graph;
    graph?.beforeChange?.();
    _recordGeometry(nodes);
    for (const r of out) {
        const n = r.node;
        if (typeof n.setSize === 'function') n.setSize([r.w, r.h]);
        else n.size = [r.w, r.h];
        try { n.onResize?.(n.size); } catch (_) {}
        try { n._wosaiAfterResetSize?.(); } catch (_) {}
    }
    graph?.afterChange?.();
    _refreshCanvas();
    quickToast(t('menus.layoutToolkit.resetSizeDone').replace('{count}', nodes.length));
}

// ── 快速分组 / 组标题字号 / 整组静音旁路 ───────────────────────────────────
function _setGroupRect(g, box) {
    const setPair = (arr, a, b) => { if (arr && arr.length >= 2) { arr[0] = a; arr[1] = b; return true; } return false; };
    if (!setPair(g._pos, box.x, box.y) && !setPair(g.pos, box.x, box.y)) {
        g.pos = [box.x, box.y];
    }
    if (!setPair(g._size, box.w, box.h) && !setPair(g.size, box.w, box.h)) {
        g.size = [box.w, box.h];
    }
    if (g._bounding && g._bounding.length >= 4) {
        g._bounding[0] = box.x; g._bounding[1] = box.y;
        g._bounding[2] = box.w; g._bounding[3] = box.h;
    }
}

export function createGroupFromSelection() {
    const nodes = getSelectedNodes();
    if (!nodes.length) { quickToast(t('menus.layoutToolkit.selectNode')); return; }
    const graph = app.canvas?.graph;
    const LG = window.LiteGraph;
    if (!graph || !LG || typeof LG.LGraphGroup !== 'function') return;
    const bounds = groupBoundsForNodes(nodes, { pad: 10, titleH: bodyH(nodes[0]) });
    if (!bounds) return;
    const group = new LG.LGraphGroup();
    group.title = t('menus.layoutToolkit.groupTitle').replace('{n}', (graph._groups || graph.groups || []).length + 1);
    if (typeof group.configure === 'function') {
        group.configure({ title: group.title, bounding: [bounds.x, bounds.y, bounds.w, bounds.h] });
    } else {
        _setGroupRect(group, bounds);
    }
    graph.add?.(group);
    _refreshCanvas();
    quickToast(t('menus.layoutToolkit.groupCreated'));
}

/**
 * 拆开选中的分组：只删组、不动节点，并把原组内成员重新选中。
 * 三个必须显式处理的点：
 *  1. ComfyUI 1.58 没有 ungroup 命令（只有 GroupSelectedNodes / FitGroupToContents），
 *     所以必须自己删；graph.remove 对组会走 _groups splice，缺失时按数组兜底。
 *  2. selectedItems 里留着已删除的组引用 ⇒ 工具栏会继续认为「选中了组」，
 *     必须 deselectAll 后重选成员。
 *  3. 组是图结构变更，要包在 beforeChange/afterChange 里才能进撤销栈。
 */
export function ungroupSelected() {
    const groups = getSelectedGroups();
    if (!groups.length) { quickToast(t('menus.layoutToolkit.selectGroup')); return; }
    const graph = app.canvas?.graph;
    if (!graph) return;
    const canvas = app.canvas;
    const members = [];
    for (const g of groups) {
        if (typeof g.recomputeInsideNodes === 'function') g.recomputeInsideNodes();
        for (const n of (g._nodes || [])) {
            if (n && !members.includes(n)) members.push(n);
        }
    }
    graph.beforeChange?.();
    for (const g of groups) {
        if (typeof graph.remove === 'function') {
            graph.remove(g);
        } else {
            const list = graph._groups || graph.groups || [];
            const i = list.indexOf(g);
            if (i >= 0) list.splice(i, 1);
        }
        g.graph = null;
        try { g.onRemoved?.(); } catch (_) {}
    }
    if (typeof canvas?.deselectAll === 'function') canvas.deselectAll();
    else canvas?.selectedItems?.clear?.();
    members.forEach((n, i) => {
        try { canvas?.selectNode?.(n, i > 0); } catch (_) {}
    });
    graph.afterChange?.();
    _refreshCanvas();
    quickToast(t('menus.layoutToolkit.ungroupDone').replace('{count}', groups.length));
}

export function setGroupFontSize(size) {
    const groups = getSelectedGroups();
    if (!groups.length) { quickToast(t('menus.layoutToolkit.selectGroup')); return; }
    const n = Math.round(size);
    if (!Number.isFinite(n) || n < 8 || n > 100) return;
    for (const g of groups) {
        const box = groupBox(g);
        if (!box) continue;
        const next = resizeGroupTitle(box, groupFontSize(g), n);
        g.font_size = n;
        _setGroupRect(g, next);
    }
    _refreshCanvas();
    _syncGroupFontActive();
    quickToast(t('menus.layoutToolkit.groupFontDone'));
}

export function setGroupMode(mode) {
    const groups = getSelectedGroups();
    if (!groups.length) { quickToast(t('menus.layoutToolkit.selectGroup')); return; }
    const graph = app.canvas?.graph;
    const members = [];
    for (const g of groups) {
        if (typeof g.recomputeInsideNodes === 'function') g.recomputeInsideNodes();
        for (const n of (g._nodes || [])) {
            if (n && !(n.flags?.pinned || n.pinned) && !members.includes(n)) members.push(n);
        }
    }
    const next = decideGroupMode(members, mode);
    if (next < 0) { quickToast(t('menus.layoutToolkit.selectGroup')); return; }
    graph?.beforeChange?.();
    for (const n of members) n.mode = next;
    graph?.afterChange?.();
    _refreshCanvas();
    quickToast(t('menus.layoutToolkit.groupModeDone'));
}

// ── 分组面板（独立入口）────────────────────────────────────────────────────
// 分组操作的是「结构」（成组 / 整组运行态 / 组标题），与逐节点几何对齐不是同一
// 类心智模型。继续挂在对齐面板里，它看起来像对齐的一个子选项，且高级区要同时
// 承载拉伸、尺寸、分组三块内容。因此拆成独立面板 + 工具栏独立按钮。
const GROUP_PANEL_ID = "wosai-group-panel";
let _groupFontRow = null;
let _groupPanel = null;
let _groupPanelDragCleanup = null;
let _groupActionBtn = null;
// 首屏与「节点选区」下的默认态：创建分组。选中分组后切换为拆开分组。
let _groupActionMode = "group";

/**
 * 分组动作由选区决定，而不是固定按钮：
 *   选中节点 → 创建分组；选中分组 → 拆开分组。
 * 同一时刻只呈现一个（分组优先），避免「一个格子里两个互斥动作」。
 */
function _groupActionModeForSelection() {
    return getSelectedGroups().length ? "ungroup" : "group";
}

function _syncGroupAction(mode) {
    if (!_groupActionBtn) return;
    const next = mode || _groupActionModeForSelection();
    if (next === _groupActionMode) return; // 幂等：只有真的换态才重写 DOM
    _groupActionMode = next;
    const ungroup = next === "ungroup";
    // 两个分支各写一次字面量 t()：i18n 静态扫描只认字面量调用，
    // 写成 t(cond ? 'a' : 'b') 会把两个键都判成死键。
    const label = ungroup
        ? t('menus.layoutToolkit.ungroup')
        : t('menus.layoutToolkit.createGroup');
    _groupActionBtn.innerHTML = `<span class="wosai-al-ic">${ungroup ? ICONS.ungroup : ICONS.group}</span>` +
        `<span class="wosai-al-lb">${label}</span>`;
    _groupActionBtn.dataset.groupAction = next;
    _groupActionBtn.onclick = (e) => {
        e.stopPropagation();
        if (_groupActionMode === "ungroup") ungroupSelected();
        else createGroupFromSelection();
        _syncGroupAction();
    };
}

// 面板常驻可拖动，选区会在它打开时变化；用指针/键盘收尾事件刷新，
// 不引入定时器（性能预算里 interval 数量是硬指标）。
// 注意：捕获阶段挂在 document 上，早于 canvas 自己处理 pointerup ⇒ 必须
// 推到下一帧再读选区，否则拿到的是上一轮的 selectedItems。
let _groupPanelRaf = 0;
let _groupPanelSelectionHooked = false;

function _onGroupPanelSelectionSettled() {
    if (!_groupPanel || _groupPanel.style.display === "none") return;
    if (_groupPanelRaf) return;
    _groupPanelRaf = requestAnimationFrame(() => {
        _groupPanelRaf = 0;
        _syncGroupAction();
    });
}

function _hookGroupPanelSelection() {
    if (_groupPanelSelectionHooked) return;
    _groupPanelSelectionHooked = true;
    document.addEventListener("pointerup", _onGroupPanelSelectionSettled, true);
    document.addEventListener("keyup", _onGroupPanelSelectionSettled, true);
}

function _unhookGroupPanelSelection() {
    if (!_groupPanelSelectionHooked) return;
    _groupPanelSelectionHooked = false;
    document.removeEventListener("pointerup", _onGroupPanelSelectionSettled, true);
    document.removeEventListener("keyup", _onGroupPanelSelectionSettled, true);
    if (_groupPanelRaf) cancelAnimationFrame(_groupPanelRaf);
    _groupPanelRaf = 0;
}

function buildGroupPanel() {
    const p = document.createElement("div");
    p.id = GROUP_PANEL_ID;
    p.className = "wosai-al-panel";
    p.setAttribute("data-wosai-panel", "");
    p.setAttribute("data-theme", getGlassTheme());
    p.onpointerdown = (e) => e.stopPropagation();

    const head = document.createElement("div");
    head.className = "wosai-al-head";
    const title = document.createElement("strong");
    title.textContent = t('menus.layoutToolkit.sectionGroup');
    const close = document.createElement("span");
    close.className = "wosai-al-x";
    close.setAttribute("data-no-drag", "");
    bindTip(close, t('menus.layoutToolkit.closePanel'));
    close.innerHTML = _ic(`<path d="M5 5l14 14M19 5L5 19"/>`);
    close.onclick = closeGroupPanel;
    head.append(title, close);
    p.appendChild(head);

    const mkBtn = (icon, label, action) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "wosai-al-btn";
        b.innerHTML = `<span class="wosai-al-ic">${icon}</span><span class="wosai-al-lb">${label}</span>`;
        b.onclick = (e) => { e.stopPropagation(); action(); };
        return b;
    };

    const secAction = document.createElement("div");
    secAction.className = "wosai-al-sec wosai-al-sec--stretch";
    secAction.textContent = t('menus.layoutToolkit.sectionGroupAction');
    p.appendChild(secAction);
    const actions = document.createElement("div");
    actions.className = "wosai-al-grid g2";
    _groupActionBtn = mkBtn(ICONS.group, t('menus.layoutToolkit.createGroup'), createGroupFromSelection);
    _groupActionBtn.dataset.groupAction = "group";
    _groupActionMode = "group";
    actions.appendChild(_groupActionBtn);
    actions.appendChild(mkBtn(ICONS.mute, t('menus.layoutToolkit.groupMute'), () => setGroupMode(2)));
    actions.appendChild(mkBtn(ICONS.bypass, t('menus.layoutToolkit.groupBypass'), () => setGroupMode(4)));
    p.appendChild(actions);

    // 字号行常驻：面板本身就是分组的专属空间，不必再藏一层折叠开关。
    const secFont = document.createElement("div");
    secFont.className = "wosai-al-sec wosai-al-sec--stretch";
    secFont.textContent = t('menus.layoutToolkit.groupFontSize');
    p.appendChild(secFont);
    const fontRow = document.createElement("div");
    fontRow.className = "wosai-al-quick-controls wosai-al-group-font";
    _groupFontRow = fontRow;
    [20, 40, 60, 80, 100].forEach((n) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "wosai-al-quick-control";
        b.dataset.fontSize = String(n);
        b.textContent = String(n);
        b.onclick = (e) => { e.stopPropagation(); setGroupFontSize(n); };
        fontRow.appendChild(b);
    });
    p.appendChild(fontRow);

    const copyright = document.createElement("div");
    copyright.className = "wosai-copyright";
    copyright.textContent = WOSAI_COPYRIGHT;
    p.appendChild(copyright);

    document.body.appendChild(p);
    _groupPanelDragCleanup = makeDraggable(p, { handle: p });
    return p;
}

// 高亮当前字号：字号是「态」不是「动作」，点完不给回显就只能靠肉眼量字高
function _syncGroupFontActive() {
    if (!_groupFontRow) return;
    const groups = getSelectedGroups();
    const cur = groups.length ? groupFontSize(groups[0]) : null;
    _groupFontRow.querySelectorAll("button[data-font-size]").forEach((b) => {
        b.classList.toggle("is-active", cur !== null && Number(b.dataset.fontSize) === cur);
    });
}

export function openGroupPanel() {
    const first = !_groupPanel;
    if (first) _groupPanel = buildGroupPanel();
    _groupPanel.setAttribute("data-theme", getGlassTheme());
    _groupPanel.style.display = "block";
    // 打开即按当前选区定态：选中分组时显示「拆开分组」。
    // 强制重算：面板可能在上次关闭后选区已变，此时 mode 与 DOM 都需同步。
    _groupActionMode = "";
    _syncGroupAction();
    _syncGroupFontActive();
    _hookGroupPanelSelection();
    if (first) {
        const r = _groupPanel.getBoundingClientRect();
        const pos = resolveFloatingPanelPosition({
            x: (window.innerWidth - r.width) / 2,
            y: (window.innerHeight - r.height) / 2,
            width: r.width,
            height: r.height,
            viewport: { width: window.innerWidth, height: window.innerHeight },
            toolbar: getTopToolbarRect(),
        });
        _groupPanel.style.left = Math.round(pos.x) + "px";
        _groupPanel.style.top = Math.round(pos.y) + "px";
    }
}

export function closeGroupPanel() {
    if (_groupPanel) _groupPanel.style.display = "none";
    _unhookGroupPanelSelection();
}

export function disposeGroupPanel() {
    closeGroupPanel();
    _groupPanelDragCleanup?.();
    _groupPanelDragCleanup = null;
    _groupPanel?.remove();
    _groupPanel = null;
    _groupActionBtn = null;
}

// ── 挂载到 window 供 hub-bar.js 桥接调用（避免循环依赖）──
window.__wosaiApplyAlign = applyAlign;
window.__wosaiApplyResize = applyResize;
window.__wosaiOpenGroupPanel = openGroupPanel;

export function selectSameNodes() {
    const c = app.canvas, graph = c?.graph;
    if (!c || !graph) return;
    const sel = getSelectedNodes();
    if (!sel.length) { quickToast(t('menus.layoutToolkit.selectAtLeastOneNode')); return; }
    const types = new Set(sel.map(n => n.type));
    const all = graph._nodes || graph.nodes || [];
    let n = 0;
    for (const node of all) if (types.has(node.type)) { c.selectNode?.(node, true); n++; }
    c.setDirty?.(true, true); c.draw?.(true, true);
    quickToast(t('menus.layoutToolkit.selectedSameType').replace('{count}', n));
}

// ── 对齐图标（单色线性，随主题 currentColor）──
const _ic = (inner) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const _bar = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1" fill="currentColor" stroke="none"/>`;
// 方向键改用「定位线 + 两块圆角矩形」：单个箭头只说明方向，看不出对齐的是边界还是中线，
// 也不体现「多个节点被拉到同一条边」。两块不等长/不等宽的矩形贴住定位线，一眼就是对齐图。
// 比例按参考图量出：定位线贯穿全高，长块约为短块的 1.5 倍；参考图两块几乎贴在一起（缝 ~1.2 单位），
// 缩到 22px 会并成一整块，故留到 2.4 单位——保住「两块分开」这个唯一识别特征。
// 圆角取 1.9（约为块高的 1/4），再大就从矩形变成胶囊。线比同面板其它图标略粗，小尺寸下才不糊。
// 细节比箭头多，17px 会糊成一团，故图标尺寸单独走 --ws-lt-quick-dir-icon-size（22px），
// 不牵连「更多功能 / 拉伸」这些工具行图标。
const _dirIc = (inner) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
const _quad = (x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="1.9"/>`;
const QUICK_LUCIDE_ICONS = {
    left:   _dirIc(`<path d="M2.9 2.6v18.8"/>${_quad(5.6, 3.6, 15.4, 7.2)}${_quad(5.6, 13.2, 10, 7.2)}`),
    right:  _dirIc(`<path d="M21.1 2.6v18.8"/>${_quad(3, 3.6, 15.4, 7.2)}${_quad(8.4, 13.2, 10, 7.2)}`),
    top:    _dirIc(`<path d="M2.6 2.9h18.8"/>${_quad(3.6, 5.6, 7.2, 15.4)}${_quad(13.2, 5.6, 7.2, 10)}`),
    bottom: _dirIc(`<path d="M2.6 21.1h18.8"/>${_quad(3.6, 3, 7.2, 15.4)}${_quad(13.2, 8.4, 7.2, 10)}`),
};
export const ICONS = {
    left:     _ic(`<path d="M3 3v18"/>${_bar(6,6,12,4)}${_bar(6,14,8,4)}`),
    right:    _ic(`<path d="M21 3v18"/>${_bar(6,6,12,4)}${_bar(10,14,8,4)}`),
    h_center: _ic(`<path d="M12 3v18"/>${_bar(5,6,14,4)}${_bar(7,14,10,4)}`),
    top:      _ic(`<path d="M3 3h18"/>${_bar(6,6,4,12)}${_bar(14,6,4,8)}`),
    bottom:   _ic(`<path d="M3 21h18"/>${_bar(6,6,4,12)}${_bar(14,10,4,8)}`),
    v_center: _ic(`<path d="M3 12h18"/>${_bar(6,5,4,14)}${_bar(14,7,4,10)}`),
    dist_h:   _ic(`${_bar(3,8,3,8)}${_bar(10.5,8,3,8)}${_bar(18,8,3,8)}`),
    dist_v:   _ic(`${_bar(8,3,8,3)}${_bar(8,10.5,8,3)}${_bar(8,18,8,3)}`),
    auto:     _ic(`${_bar(2,9.5,5,5)}${_bar(17,3,5,5)}${_bar(17,16,5,5)}<path d="M7 12h4M11 12V5.5h6M11 12v6.5h6"/>`),
    auto_v:   _ic(`${_bar(9.5,2,5,5)}${_bar(3,17,5,5)}${_bar(16,17,5,5)}<path d="M12 7v4M12 11H5.5M12 11h6.5"/>`),
    group:    _ic(`<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/><path d="M8 15h8"/>`),
    ungroup:  _ic(`<rect x="3" y="5" width="11" height="14" rx="2" stroke-dasharray="3 2.4"/><path d="M17 12h4"/><path d="m18 9 3 3-3 3"/>`),
    "dist_h+top":      _ic(`<path d="M3 4.5h18"/>${_bar(4.5,7,3,7)}${_bar(10.5,7,3,11)}${_bar(16.5,7,3,9)}`),
    "dist_h+v_center": _ic(`<path d="M3 12h18"/>${_bar(4.5,8,3,8)}${_bar(10.5,6,3,12)}${_bar(16.5,9,3,6)}`),
    "dist_h+bottom":   _ic(`<path d="M3 19.5h18"/>${_bar(4.5,10,3,7)}${_bar(10.5,6,3,11)}${_bar(16.5,8,3,9)}`),
    "dist_v+left":     _ic(`<path d="M4.5 3v18"/>${_bar(7,4.5,7,3)}${_bar(7,10.5,11,3)}${_bar(7,16.5,9,3)}`),
    "dist_v+h_center": _ic(`<path d="M12 3v18"/>${_bar(8,4.5,8,3)}${_bar(6,10.5,12,3)}${_bar(9,16.5,6,3)}`),
    "dist_v+right":    _ic(`<path d="M19.5 3v18"/>${_bar(10,4.5,7,3)}${_bar(6,10.5,11,3)}${_bar(8,16.5,9,3)}`),
    eq_w:    _ic(`<rect x="4" y="4" width="7" height="16" rx="1.5"/><rect x="13" y="8" width="7" height="12" rx="1.5"/>`),
    eq_h:    _ic(`<rect x="4" y="5" width="6" height="14" rx="1.5"/><rect x="12" y="5" width="9" height="14" rx="1.5"/>`),
    eq_both: _ic(`<rect x="4" y="6" width="7" height="12" rx="1.5"/><rect x="13" y="6" width="7" height="12" rx="1.5"/>`),
    more:    _ic(`<circle cx="5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.7" fill="currentColor" stroke="none"/>`),
    bypass:   _ic(`<path d="M4 12h15"/><path d="M13 7l6 5-6 5"/>`),
    mute:     _ic(`<circle cx="12" cy="12" r="9"/><path d="M6.5 6.5l11 11"/>`),
    collapse: _ic(`<path d="M5 8h14"/><path d="M9 15l3-3 3 3"/>`),
    expand:   _ic(`<path d="M5 8h14"/><path d="M9 12l3 3 3-3"/>`),
    clone:    _ic(`<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M4 16V5a1 1 0 0 1 1-1h11"/>`),
    del:      _ic(`<path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/>`),
    favorite: _ic(`<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>`),
    lock:           _ic(`<rect x="6" y="11" width="12" height="9" rx="1.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>`),
    unlock:         _ic(`<rect x="6" y="11" width="12" height="9" rx="1.5"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/><path d="M16 7V5"/>`),
    resetSize:      _ic(`<path d="M4 4v5h5"/><path d="M4.5 9a8 8 0 1 1-1 4.5"/>`),
    select_same:    _ic(`<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/>`),
    stretch_top:    _ic(`<rect x="6" y="9" width="12" height="11" rx="1.5"/><path d="M9 5l3-3 3 3"/>`),
    stretch_bottom: _ic(`<rect x="6" y="4" width="12" height="11" rx="1.5"/><path d="M9 19l3 3 3-3"/>`),
    stretch_left:   _ic(`<rect x="9" y="6" width="11" height="12" rx="1.5"/><path d="M5 9l-3 3 3 3"/>`),
    stretch_right:  _ic(`<rect x="4" y="6" width="11" height="12" rx="1.5"/><path d="M19 9l3 3-3 3"/>`),
};

const cmdIcon = (cmd) => ICONS[cmd] || ICONS[cmd.split('+')[0]] || ICONS.dist_h;

const LABELS = {
    left: t('menus.layoutToolkit.alignLeft'),
    h_center: t('menus.layoutToolkit.alignCenterHorizontal'),
    right: t('menus.layoutToolkit.alignRight'),
    top: t('menus.layoutToolkit.alignTop'),
    bottom: t('menus.layoutToolkit.alignBottom'),
    v_center: t('menus.layoutToolkit.alignCenterVertical'),
    dist_h: t('menus.layoutToolkit.distHorizontal'),
    dist_v: t('menus.layoutToolkit.distVertical'),
    "dist_h+top": t('menus.layoutToolkit.distHAlignTop'),
    "dist_h+v_center": t('menus.layoutToolkit.distHAlignCenter'),
    "dist_h+bottom": t('menus.layoutToolkit.distHAlignBottom'),
    "dist_v+left": t('menus.layoutToolkit.distVAlignLeft'),
    "dist_v+h_center": t('menus.layoutToolkit.distVAlignCenter'),
    "dist_v+right": t('menus.layoutToolkit.distVAlignRight'),
    eq_w: t('menus.layoutToolkit.equalWidth'),
    eq_h: t('menus.layoutToolkit.equalHeight'),
    eq_both: t('menus.layoutToolkit.equalSize'),
    stretch_top: t('menus.layoutToolkit.stretchTop'),
    stretch_bottom: t('menus.layoutToolkit.stretchBottom'),
    stretch_left: t('menus.layoutToolkit.stretchLeft'),
    stretch_right: t('menus.layoutToolkit.stretchRight'),
    select_same: t('menus.layoutToolkit.selectSameNodes'),
};

// ── 面板 ───────────────────────────────────────────────────────────────
let _panel = null;
let _panelFollowCleanup = null;
let _updateQuickAvailability = null;
let _syncHistoryButtons = null;
// 尺寸统一只保留「对齐到选区最大」这一种基准：等宽/等高/等尺寸三个按钮直接表达轴，
// 不再额外暴露「最大 / 最小」开关（多一个开关就多一次用户决策，而多数场景是撑满对齐）。
// 面板级别的常驻副作用，必须在 disposePanel() 里成对回收：
// 拖拽监听（makeDraggable 返回的清理函数）+ 选中态同步的 document 级监听
let _panelDragCleanup = null;
let _selectionSyncHandler = null;
function _buildQuickAlign() {
    const quick = document.createElement("section");
    quick.className = "wosai-al-quick";

    const grid = document.createElement("div");
    grid.className = "wosai-al-tian";
    // 图标下方常驻动作名：中文标签永久可见，不再只在悬停时用 Tooltip 揭示
    // （四个方向键只有箭头，不标名字就只能靠猜）
    const addCap = (button, className, label) => {
        const cap = document.createElement("span");
        cap.className = className;
        cap.textContent = label;
        button.appendChild(cap);
    };
    const add = (className, label, action, icon, preview) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `wosai-al-tian-btn ${className}`;
        button.setAttribute("aria-label", label);
        button.innerHTML = icon;
        addCap(button, "wosai-al-tian-cap", label);
        button.onclick = (event) => { event.stopPropagation(); clearAlignPreview(); action(); };
        _bindPreview(button, preview);
        grid.appendChild(button);
    };

    add("cell-left", LABELS.left, () => applyAlign("left"), QUICK_LUCIDE_ICONS.left, () => _previewAlign("left"));
    const center = document.createElement("div");
    center.className = "wosai-al-center-stack cell-center";
    const addCenterAction = (label, action, icon, preview) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wosai-al-center-action";
        button.setAttribute("aria-label", label);
        button.innerHTML = icon;
        addCap(button, "wosai-al-center-cap", label);
        button.onclick = (event) => { event.stopPropagation(); clearAlignPreview(); action(); };
        _bindPreview(button, preview);
        center.appendChild(button);
    };
    addCenterAction(LABELS.top, () => applyAlign("top"), QUICK_LUCIDE_ICONS.top, () => _previewAlign("top"));
    addCenterAction(LABELS.bottom, () => applyAlign("bottom"), QUICK_LUCIDE_ICONS.bottom, () => _previewAlign("bottom"));
    grid.appendChild(center);
    add("cell-right", LABELS.right, () => applyAlign("right"), QUICK_LUCIDE_ICONS.right, () => _previewAlign("right"));
    quick.appendChild(grid);

    const distributeControls = document.createElement("div");
    distributeControls.className = "wosai-al-quick-controls wosai-al-quick-controls--pair";
    const equalControls = document.createElement("div");
    equalControls.className = "wosai-al-quick-controls";
    const utilityControls = document.createElement("div");
    utilityControls.className = "wosai-al-quick-controls wosai-al-quick-controls--pair";
    const addControl = (container, cmd, action, withIcon = true, label = LABELS[cmd], preview = null) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wosai-al-quick-control";
        button.innerHTML = `${withIcon ? `<span class="wosai-al-ic">${cmdIcon(cmd)}</span>` : ""}<span>${label}</span>`;
        button.onclick = (event) => { event.stopPropagation(); clearAlignPreview(); action(); };
        _bindPreview(button, preview);
        container.appendChild(button);
        return button;
    };
    // 顶部两栏改为「按连线自动排列」：与旧的「水平等距+顶对齐 / 垂直等距+左对齐」
    // 功能一致（都是把选中节点整理成规整行列），自动排列还多按拓扑定序，故取其一。
    const addFlowControl = (icon, label, action, preview) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wosai-al-quick-control";
        button.innerHTML = `<span class="wosai-al-ic">${icon}</span><span>${label}</span>`;
        button.onclick = (event) => { event.stopPropagation(); clearAlignPreview(); action(); };
        _bindPreview(button, preview);
        distributeControls.appendChild(button);
    };
    addFlowControl(ICONS.auto, t('menus.layoutToolkit.flowHorizontal'), () => applyFlow('horizontal'), () => _previewFlow('horizontal'));
    addFlowControl(ICONS.auto_v, t('menus.layoutToolkit.flowVertical'), () => applyFlow('vertical'), () => _previewFlow('vertical'));

    addControl(equalControls, "eq_w", () => applyResize("eq_w"), false, LABELS.eq_w, () => _previewResize("eq_w"));
    addControl(equalControls, "eq_h", () => applyResize("eq_h"), false, LABELS.eq_h, () => _previewResize("eq_h"));
    addControl(equalControls, "eq_both", () => applyResize("eq_both"), false, LABELS.eq_both, () => _previewResize("eq_both"));
    // 尺寸按钮按「选区内统一（撑满最大）」与「各自贴合内容」两族划分：
    // 后者即重置尺寸——把每个节点放回 computeSize() 的自然宽高。
    const resetSizeButton = addControl(utilityControls, "resetSize", () => applyResetSize(), true, t('menus.layoutToolkit.resetSize'), _previewResetSize);
    resetSizeButton.dataset.wosaiMinSelection = "1";
    // 顺序：分布（两列）最上 → 田字格 → 等宽/等高/等尺寸 → 重置尺寸/更多。
    // 分布是「先拉间距再对齐」的主路径，放到方向键之前；尺寸类属微调，留在其后。
    quick.append(distributeControls, grid, equalControls, utilityControls);
    return { quick, utilityControls };
}

export function buildPanel() {
    _ensurePreviewDrawer();
    const p = document.createElement("div");
    p.id = PANEL_ID;
    p.className = "wosai-al-panel";
    p.setAttribute("data-wosai-panel", "");
    p.setAttribute("data-theme", getGlassTheme());
    p.onpointerdown = (e) => e.stopPropagation();

    const head = document.createElement("div");
    head.className = "wosai-al-head";
    const title = document.createElement("strong");
    title.textContent = t('menus.layoutToolkit.quickAlign');
    const right = document.createElement("div");
    right.style.cssText = "display:flex;align-items:center;gap:var(--ws-gap-lg)";
    const close = document.createElement("span");
    close.className = "wosai-al-x";
    close.setAttribute("data-no-drag", "");
    bindTip(close, t('menus.layoutToolkit.closePanel'));
    close.innerHTML = _ic(`<path d="M5 5l14 14M19 5L5 19"/>`);
    close.onclick = closePanel;
    const mkHist = (glyph, tip, fn) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "wosai-al-x";
        b.setAttribute("data-no-drag", "");
        b.textContent = glyph;
        bindTip(b, tip);
        b.onclick = (e) => { e.stopPropagation(); fn(); };
        return b;
    };
    const undoBtn = mkHist("↶", t('menus.layoutToolkit.undoLayout'), () => undoLayout());
    const redoBtn = mkHist("↷", t('menus.layoutToolkit.redoLayout'), () => redoLayout());
    _syncHistoryButtons = () => {
        undoBtn.disabled = !_layoutHistory.canUndo();
        redoBtn.disabled = !_layoutHistory.canRedo();
        undoBtn.style.opacity = undoBtn.disabled ? "0.35" : "1";
        redoBtn.style.opacity = redoBtn.disabled ? "0.35" : "1";
    };
    _syncHistoryButtons();
    right.append(undoBtn, redoBtn, close);
    head.append(title, right);
    p.appendChild(head);

    const { quick, utilityControls } = _buildQuickAlign();
    p.appendChild(quick);
    const advancedToggle = document.createElement("button");
    advancedToggle.type = "button";
    advancedToggle.className = "wosai-al-advanced-toggle";
    advancedToggle.innerHTML = `<span>${ICONS.more}</span><span>${t('menus.layoutToolkit.quickAdvanced')}</span>`;
    utilityControls.appendChild(advancedToggle);
    const advanced = document.createElement("div");
    advanced.className = "wosai-al-advanced";
    advanced.hidden = true;
    advancedToggle.onclick = (event) => {
        event.stopPropagation();
        advanced.hidden = !advanced.hidden;
        advancedToggle.classList.toggle("is-open", !advanced.hidden);
        advancedToggle.lastElementChild.textContent = t(advanced.hidden
            ? 'menus.layoutToolkit.quickAdvanced'
            : 'menus.layoutToolkit.quickCollapse');
    };

    const updateQuickAvailability = () => {
        // 选区一落定就撤预览：悬停期间换了选区，幽灵框画的还是上一批节点
        clearAlignPreview();
        const count = getSelectedNodes().length;
        const enabled = count >= 2;
        quick.classList.toggle("is-disabled", !enabled);
        // 逐按钮判定：多数动作需要 ≥2 个节点，但「重置尺寸」对单节点同样成立
        // （applyResetSize 不依赖选区极值），所以按 data-wosai-min-selection 区分。
        quick.querySelectorAll("button:not(.wosai-al-advanced-toggle)").forEach(button => {
            const need = Number(button.dataset.wosaiMinSelection || 2);
            button.disabled = count < need;
        });
    };
    _updateQuickAvailability = updateQuickAvailability;
    // 具名保存：面板销毁时要能精确解绑，避免匿名监听随面板一起泄漏
    if (!_selectionSyncHandler) {
        _selectionSyncHandler = () => {
            if (_panel?.style.display !== "none") requestAnimationFrame(updateQuickAvailability);
        };
        document.addEventListener("pointerup", _selectionSyncHandler, true);
    }
    updateQuickAvailability();

    const _pBtn = (icon, label, onclick, preview) => {
        const b = document.createElement("button");
        b.className = "wosai-al-btn";
        b.innerHTML = `<span class="wosai-al-ic">${icon}</span><span class="wosai-al-lb">${label}</span>`;
        b.onclick = (e) => { e.stopPropagation(); clearAlignPreview(); onclick(e); };
        _bindPreview(b, preview);
        return b;
    };
    const secS = document.createElement("div"); secS.className = "wosai-al-sec wosai-al-sec--stretch"; secS.textContent = t('menus.layoutToolkit.sectionStretch');
    advanced.appendChild(secS);
    const gS = document.createElement("div"); gS.className = "wosai-al-grid g2";
    ALIGN_COMMANDS.stretch.forEach(c => gS.appendChild(_pBtn(cmdIcon(c), LABELS[c], () => applyStretch(c), () => _previewStretch(c))));
    advanced.appendChild(gS);

    // 尺寸的 min 档已彻底移除（快捷区只留等宽/等高/等尺寸 + 重置尺寸），此处不重复渲染。
    // 分组已独立成面板（openGroupPanel + 工具栏入口），不再占用对齐面板。

    const copyright = document.createElement("div");
    copyright.className = "wosai-copyright";
    copyright.textContent = WOSAI_COPYRIGHT;
    advanced.appendChild(copyright);

    p.appendChild(advanced);

    document.body.appendChild(p);
    // 对齐面板采用整块拖拽：普通内容区域均可拖动，交互控件仍由拖拽器自动排除。
    _panelDragCleanup = makeDraggable(p, { handle: p });
    return p;
}

export function openPanel({ anchorSelection = false } = {}) {
    if (!_panel) _panel = buildPanel();
    _panelFollowCleanup?.();
    _panelFollowCleanup = null;
    _panel.setAttribute("data-theme", getGlassTheme());
    _panel.style.display = "block";
    _updateQuickAvailability?.();
    const r = _panel.getBoundingClientRect();
    const pos = anchorSelection
        ? calcSnapToNodeSide(r.width, r.height, undefined, getSelectedNodes())
        : resolveFloatingPanelPosition({
            x: (window.innerWidth - r.width) / 2,
            y: (window.innerHeight - r.height) / 2,
            width: r.width,
            height: r.height,
            viewport: { width: window.innerWidth, height: window.innerHeight },
            toolbar: getTopToolbarRect(),
        });
    _panel.style.left = Math.round(pos.x) + "px";
    _panel.style.top = Math.round(pos.y) + "px";
    if (anchorSelection) {
        delete _panel.dataset.wosaiManualPosition;
        _panelFollowCleanup = registerSelectionFollower(_panel, {
            placement: "side",
            gap: 12,
        });
    }
}
export function closePanel() {
    _panelFollowCleanup?.();
    _panelFollowCleanup = null;
    // 面板一收，悬停前提就消失了：幽灵框必须跟着走，否则会留在画布上「假装还能点」
    clearAlignPreview();
    if (_panel) _panel.style.display = "none";
}
if (typeof window !== "undefined") {
    window.__wosaiCloseAlignPanel = closePanel;
    // 只读快照：UI 回归规格与现场诊断用它确认「悬停确实画了预览」
    window.__wosaiAlignPreviewState = getAlignPreview;
}
export function togglePanel() { (_panel && _panel.style.display !== "none") ? closePanel() : openPanel(); }

/**
 * 彻底销毁对齐面板：关闭 → 解绑拖拽 → 解绑选中态同步监听 → 移除 DOM。
 * 扩展卸载（layout-toolkit 的 remove 钩子）或面板重建前调用，避免 document 级
 * 匿名监听与拖拽监听在面板消失后继续常驻。
 */
export function disposePanel() {
    closePanel();
    if (_previewDrawRegistered) {
        unregisterForegroundDraw(syncAlignPreview);
        _previewDrawRegistered = false;
    }
    _panelDragCleanup?.();
    _panelDragCleanup = null;
    if (_selectionSyncHandler) {
        document.removeEventListener("pointerup", _selectionSyncHandler, true);
        _selectionSyncHandler = null;
    }
    _panel?.remove();
    _panel = null;
    _updateQuickAvailability = null;
    _syncHistoryButtons = null;
}
export { _panel };

// ── 自定义间距输入状态 ──
const _spacingGap = 20;
