// ── WOSAI 按连线自动排列 FlowLayout（纯几何，无 ComfyUI / DOM 依赖，可单测）──
//   参考 ComfyUI-Majordomo 的流式排列，但改为「最长路径分层」而非 BFS 最短路，
//   避免跨接节点被排到错误列；保留 WOSAI 既有约定：
//     - 盒的 y 是主体顶边，标题条画在其上方且不计入 h ⇒ 纵向步进必须 + titleH
//     - 节点 id 允许重复（手改工作流 / 坏插件），一律用「数组下标」当拓扑 key
//     - 非有限坐标单节点跳过，不污染整批
//
//   输入 boxes: [{ id?, x, y, w, h, inputs?: [upstreamId...] }, ...]
//   输出：同长度新数组（浅拷贝 + 更新 x/y），入参不被修改；无效输入返回 []
//   opts: { dir:'horizontal'|'vertical', gap:number, titleH:number }

function visitIterative(start, edges, state, level) {
    // 显式栈版最长路径：链式 8k+ 节点不会爆栈（Majordomo 递归版的已知上限）
    const stack = [[start, false]];
    while (stack.length) {
        const [i, expanded] = stack.pop();
        if (expanded) {
            let lv = 0;
            for (const p of edges[i]) {
                // 环 / 自环：忽略回边，只取已完成上游的最长路径
                if (p !== i && state[p] === 2 && level[p] + 1 > lv) lv = level[p] + 1;
            }
            level[i] = lv;
            state[i] = 2;
        } else if (state[i] === 0) {
            state[i] = 1;
            stack.push([i, true]);
            for (const p of edges[i]) {
                if (p !== i && state[p] === 0) stack.push([p, false]);
            }
        }
    }
}

/**
 * 计算按连线分层后的新坐标。
 * @param {Array} boxes 盒数组（含 inputs 上游 id 列表）
 * @param {string} dir 'horizontal'（从左到右，默认）| 'vertical'（从上到下）
 * @param {object} opts { gap, titleH }
 * @returns {Array} 同长度盒副本；不足 2 个有效盒返回 []
 */
export function flowLayout(boxes, dir = 'horizontal', opts = {}) {
    if (!Array.isArray(boxes) || boxes.length < 2) return [];
    const out = boxes.map((b) => ({ ...b }));
    const valid = [];
    boxes.forEach((b, i) => {
        if (b && [b.x, b.y, b.w, b.h].every((v) => Number.isFinite(v))) valid.push(i);
    });
    if (valid.length < 2) return [];

    const gap = Number.isFinite(opts.gap) && opts.gap >= 0 ? opts.gap : 30;
    const titleH = Number.isFinite(opts.titleH) && opts.titleH >= 0 ? opts.titleH : 24;
    const isH = dir !== 'vertical';

    // id → 首个出现的下标；重复 id 只认第一个，绝不写回节点 id
    const idxById = new Map();
    valid.forEach((i) => {
        const id = boxes[i].id;
        if (id != null && !idxById.has(id)) idxById.set(id, i);
    });
    const edges = valid.map((i) => {
        const src = Array.isArray(boxes[i].inputs) ? boxes[i].inputs : [];
        const res = [];
        for (const id of src) {
            const p = idxById.get(id);
            if (p != null && p !== i) res.push(p);
        }
        return res;
    });

    // 最长路径分层：level(n) = 1 + max(level(上游))
    const level = new Array(valid.length).fill(0);
    const state = new Array(valid.length).fill(0);
    valid.forEach((_, k) => { if (state[k] === 0) visitIterative(k, edges, state, level); });

    const layers = new Map();
    valid.forEach((_, k) => {
        if (!layers.has(level[k])) layers.set(level[k], []);
        layers.get(level[k]).push(k);
    });
    const keys = [...layers.keys()].sort((a, b) => a - b);

    const minX = Math.min(...valid.map((i) => boxes[i].x));
    const minY = Math.min(...valid.map((i) => boxes[i].y));
    // main = 主轴（横向排列的 x / 纵向排列的 y）；ortho = 副轴
    let main = isH ? minX : minY;
    const orthoStart = isH ? minY : minX;

    for (const lv of keys) {
        const group = layers.get(lv).slice().sort((a, b) => {
            const ia = valid[a], ib = valid[b];
            return isH ? boxes[ia].y - boxes[ib].y : boxes[ia].x - boxes[ib].x;
        });
        let ortho = orthoStart;
        let maxMain = 0;
        for (const k of group) {
            const i = valid[k];
            const b = boxes[i];
            if (isH) {
                out[i].x = main;
                out[i].y = ortho;
                ortho += b.h + titleH + gap;
                if (b.w > maxMain) maxMain = b.w;
            } else {
                out[i].x = ortho;
                out[i].y = main;
                ortho += b.w + gap;
                const need = b.h + titleH;
                if (need > maxMain) maxMain = need;
            }
        }
        main += maxMain + gap;
    }
    return out;
}

/**
 * 从 ComfyUI 节点与连线图构建 flowLayout 所需的盒描述。
 * 只读取，不修改任何节点；连线 id 支持 Map / 普通对象两种图结构。
 * 盒的 h 是节点主体高度（不含标题），与 flowLayout 的 titleH 参数配套。
 * @param {Array} nodes 选中的节点数组
 * @param {object} graph 当前图（app.canvas.graph）
 */
export function boxesFromNodes(nodes, graph) {
    const ids = new Set(nodes.map((n) => n.id));
    const linkOf = (id) => {
        const links = graph && graph.links;
        if (!links) return null;
        return links instanceof Map ? links.get(id) : links[id];
    };
    return nodes.map((n) => {
        const inputs = [];
        for (const inp of n.inputs || []) {
            if (inp.link == null) continue;
            const l = linkOf(inp.link);
            if (l && ids.has(l.origin_id)) inputs.push(l.origin_id);
        }
        return {
            node: n,
            id: n.id,
            x: n.pos[0],
            y: n.pos[1],
            w: n.size[0],
            h: n.size[1],
            inputs,
        };
    });
}
