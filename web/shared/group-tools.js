// ── WOSAI 分组工具 shared/group-tools.js（纯计算，无 ComfyUI / DOM 依赖）──
//   参考 ComfyUI-Majordomo 的快速分组 / 组字号 / 整组静音旁路，但按 WOSAI 约定
//   修正两点：
//     1. 新版前端不再维护 node.boundingRect（恒为 [0,0,0,0]），必须按 pos/size
//        现算边界；组标题条画在组框顶部，节点标题条画在节点 pos.y 上方。
//     2. node.pos / node.size / group.pos / group.size 可能是 Float64Array，
//        Array.isArray 恒 false ⇒ 一律用「类数组」判定（length >= n）。
//
//   本模块只算几何与模式，不直接改图；写回由调用方完成。

const hasLen = (v, n) => v != null && typeof v.length === 'number' && v.length >= n;

/** 读取节点可见矩形（含标题条）：y 是主体顶边，标题在其上方 */
export function nodeBox(n, titleH = 30) {
    if (!n || !hasLen(n.pos, 2)) return null;
    const th = titleH;
    const w = hasLen(n.size, 2) ? n.size[0] : 150;
    const h = hasLen(n.size, 2) ? n.size[1] : 100;
    if (![n.pos[0], n.pos[1], w, h].every(Number.isFinite)) return null;
    return { x: n.pos[0], y: n.pos[1] - th, w, h: h + th };
}

/** 读取组矩形，兼容 _pos/_size/_bounding 三种版本与 Float64Array */
export function groupBox(g) {
    if (!g) return null;
    let x, y, w, h;
    if (hasLen(g._pos, 2)) { x = g._pos[0]; y = g._pos[1]; }
    else if (hasLen(g.pos, 2)) { x = g.pos[0]; y = g.pos[1]; }
    else if (hasLen(g._bounding, 4)) { x = g._bounding[0]; y = g._bounding[1]; }
    else return null;
    if (hasLen(g._size, 2)) { w = g._size[0]; h = g._size[1]; }
    else if (hasLen(g.size, 2)) { w = g.size[0]; h = g.size[1]; }
    else if (hasLen(g._bounding, 4)) { w = g._bounding[2]; h = g._bounding[3]; }
    else return null;
    if (![x, y, w, h].every(Number.isFinite)) return null;
    return { x, y, w, h };
}

/**
 * 计算包围 nodes 的组几何。
 * 与原生 resizeTo 同一约定：组 y = 节点最小 y - pad - titleH，高度额外 +titleH。
 * @returns { {x,y,w,h} | null }
 */
export function groupBoundsForNodes(nodes, opts = {}) {
    if (!Array.isArray(nodes) || !nodes.length) return null;
    const pad = Number.isFinite(opts.pad) && opts.pad >= 0 ? opts.pad : 10;
    const titleH = Number.isFinite(opts.titleH) && opts.titleH >= 0 ? opts.titleH : 30;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
        const b = nodeBox(n, titleH);
        if (!b) continue;
        if (b.x < minX) minX = b.x;
        if (b.y < minY) minY = b.y;
        if (b.x + b.w > maxX) maxX = b.x + b.w;
        if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    if (![minX, minY, maxX, maxY].every(Number.isFinite)) return null;
    const x = minX - pad;
    const y = minY - pad - titleH;
    const w = maxX - minX + pad * 2;
    const h = maxY - minY + pad * 2 + titleH;
    return { x, y, w, h };
}

/**
 * 组标题字号：读 group.font_size，缺省回落到原生默认值（LiteGraph.GROUP_TEXT_SIZE = 20）。
 * 只在 8–200 之间认定有效，避免坏数据把画布画成一片糊。
 */
export const GROUP_FONT_DEFAULT = 20;

export function groupFontSize(g, fallback = GROUP_FONT_DEFAULT) {
    const raw = Number(g?.font_size);
    if (Number.isFinite(raw) && raw >= 8 && raw <= 200) return Math.round(raw);
    return fallback;
}

/**
 * 标题条高度 = 字号 + 10（默认 20 → 30，正好等于原生 NODE_TITLE_HEIGHT）。
 * 原生 draw() 把标题条写死成全局 NODE_TITLE_HEIGHT，字号调大后文字会溢出条带，
 * 所以标题条高度必须跟字号一起走；绘制侧由 node-color 的钩子临时覆盖该常量。
 */
export function groupTitleHeight(fontSize) {
    const fs = Number.isFinite(Number(fontSize)) && Number(fontSize) > 0 ? Number(fontSize) : GROUP_FONT_DEFAULT;
    return Math.round(fs + 10);
}

/**
 * 组字号变化后的几何：标题条向上伸缩，组底边保持不动，组内节点位置不变。
 * 位移量必须等于「标题条高度差」——多乘系数会让标题条与实际文字高度脱钩，
 * 表现就是「改了字号只是上下多出一截空白，字没变大」。
 * @param {object} box 现有组矩形
 * @param {number} oldFont 原字号
 * @param {number} newFont 新字号
 * @returns { {x,y,w,h} } 新矩形
 */
export function resizeGroupTitle(box, oldFont, newFont) {
    if (!box || !Number.isFinite(box.y) || !Number.isFinite(box.h)) return box;
    const delta = groupTitleHeight(newFont) - groupTitleHeight(oldFont);
    if (!delta) return { x: box.x, y: box.y, w: box.w, h: box.h };
    const bottom = box.y + box.h;
    return { x: box.x, y: box.y - delta, w: box.w, h: bottom - (box.y - delta) };
}

/**
 * 整组静音 / 旁路的模式决策。
 * mode: 2 = 静音(NEVER)，4 = 旁路(BYPASS)；全部已是目标模式时再点恢复 0(ALWAYS)。
 * 钉住节点跳过（与 Majordomo 一致）。
 * @returns { number } 实际写入的模式，-1 表示无可操作成员
 */
export function decideGroupMode(members, mode) {
    if (!Array.isArray(members) || !members.length || (mode !== 2 && mode !== 4)) return -1;
    const live = members.filter((n) => n && !(n.flags?.pinned || n.pinned));
    if (!live.length) return -1;
    return live.every((n) => n.mode === mode) ? 0 : mode;
}

/** 点是否落在组矩形内（供右键菜单取组） */
export function pointInBox(box, x, y) {
    return !!box && Number.isFinite(x) && Number.isFinite(y) &&
        x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
}
