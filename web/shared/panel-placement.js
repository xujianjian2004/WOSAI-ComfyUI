// WOSAI 浮层避让 —— 让固定定位面板躲开顶部浮动工具栏。
//
// 背景：快捷对齐 / 分组面板是 position:fixed 浮层，z-index 远高于画布
// （--ws-z-panel = 100000），打开时只按「选区侧边」或「视口居中」摆放。
// 而 ComfyUI 的选区块工具栏（data-testid="selection-toolbox"）正好悬浮在
// 画布上方：面板贴顶时就与工具栏叠在一起——工具栏按钮压在面板标题栏上，
// 面板的半透明玻璃又把按钮透出来，两边都看不清、点不准。
//
// 摆放拆成纯函数：先按期望位置落位，若与工具栏相交再试三个候选
// （下移 / 左让 / 右让），取重叠面积最小者。DOM 探测单独放在
// getTopToolbarRect()，纯函数部分因此可在 node 里直接单测。

/** 面板与视口边缘的最小留白。 */
export const PANEL_INSET = 8;
/** 面板与工具栏之间的最小间距。 */
export const TOOLBAR_GAP = 8;

/** 视为「顶部工具栏」的宿主元素选择器，按可靠性排序。 */
const TOP_TOOLBAR_SELECTORS = [
    '[data-testid="selection-toolbox"]',
    '.comfyui-menu',
];

function _rectOf(el) {
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
}

/**
 * 读取顶部工具栏的屏幕矩形；不可见 / 不存在时返回 null。
 * 多个选择器同时命中时取并集，避免只躲开其中一条。
 * @param {Document|null} doc
 * @returns {{left:number,top:number,right:number,bottom:number}|null}
 */
export function getTopToolbarRect(doc = typeof document !== "undefined" ? document : null) {
    if (!doc || typeof doc.querySelectorAll !== "function") return null;
    let box = null;
    for (const selector of TOP_TOOLBAR_SELECTORS) {
        for (const el of doc.querySelectorAll(selector)) {
            const r = _rectOf(el);
            if (!r) continue;
            if (!box) {
                box = { ...r };
            } else {
                box.left = Math.min(box.left, r.left);
                box.top = Math.min(box.top, r.top);
                box.right = Math.max(box.right, r.right);
                box.bottom = Math.max(box.bottom, r.bottom);
            }
        }
    }
    return box;
}

function _overlapArea(pos, width, height, toolbar) {
    const ox = Math.min(pos.x + width, toolbar.right) - Math.max(pos.x, toolbar.left);
    const oy = Math.min(pos.y + height, toolbar.bottom) - Math.max(pos.y, toolbar.top);
    return ox > 0 && oy > 0 ? ox * oy : 0;
}

/**
 * 计算浮层左上角坐标：先夹进视口，再把与顶部工具栏的重叠压到最小。
 *
 * 候选顺序即优先级：下移到工具栏下方 > 向左让 > 向右让。只有重叠面积
 * 严格变小才采纳候选，因此工具栏横跨整屏、且面板高于剩余空间时会退回
 * 夹取后的原位（保持旧行为，不会把面板推出视口）。
 *
 * @param {object} input
 * @param {number} input.x 期望左边
 * @param {number} input.y 期望顶边
 * @param {number} input.width 面板宽
 * @param {number} input.height 面板高
 * @param {{width:number,height:number}} input.viewport 视口尺寸
 * @param {number} [input.inset] 视口留白
 * @param {{left:number,top:number,right:number,bottom:number}|null} [input.toolbar] 障碍矩形
 * @param {number} [input.gap] 与障碍的最小间距
 * @returns {{x:number,y:number}}
 */
export function resolveFloatingPanelPosition({
    x,
    y,
    width,
    height,
    viewport,
    inset = PANEL_INSET,
    toolbar = null,
    gap = TOOLBAR_GAP,
}) {
    const clamp = (value, lo, hi) => Math.max(lo, Math.min(value, hi));
    const maxX = Math.max(inset, viewport.width - width - inset);
    const maxY = Math.max(inset, viewport.height - height - inset);
    const base = { x: Math.round(clamp(x, inset, maxX)), y: Math.round(clamp(y, inset, maxY)) };
    if (!toolbar) return base;
    if (!(toolbar.right > toolbar.left) || !(toolbar.bottom > toolbar.top)) return base;
    const baseArea = _overlapArea(base, width, height, toolbar);
    if (baseArea === 0) return base;

    const candidates = [
        { x: base.x, y: toolbar.bottom + gap },
        { x: toolbar.left - gap - width, y: base.y },
        { x: toolbar.right + gap, y: base.y },
    ];
    let best = base;
    let bestArea = baseArea;
    for (const candidate of candidates) {
        const pos = {
            x: Math.round(clamp(candidate.x, inset, maxX)),
            y: Math.round(clamp(candidate.y, inset, maxY)),
        };
        const area = _overlapArea(pos, width, height, toolbar);
        if (area < bestArea) {
            best = pos;
            bestArea = area;
        }
    }
    return best;
}
