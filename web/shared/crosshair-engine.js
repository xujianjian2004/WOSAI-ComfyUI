// ── WOSAI 实时对齐参考线引擎 CrosshairEngine（纯函数，无 ComfyUI/DOM，可单测）──
//   拖动某节点/多选包围盒/分组框时，将其 左/中/右 与其它元素的 左/中/右 比对
//   （垂直线），上/中/下 同理（水平线）；在阈值内即生成参考线，并给出最近吸附位移。
//   computeGuides(drag, others, threshold, opts) →
//     { vLines:[x...], hLines:[y...], snapDX, snapDY,
//       vSegments:[{pos,min,max}], hSegments:[...], anchorX, anchorY }
//   - vLines/hLines：参考线图坐标（保持旧 API，始终为数字数组）
//   - vSegments/hSegments：带垂直/水平范围的参考线段，绘制时只画相关范围
//   - snapDX/DY：把 drag 平移该量即吸附到最近参考线（无则 0）
//   - anchorX/Y：本次实际吸附的锚点，作为下一帧的 sticky 目标（抑制抖动）
//   opts: { stickyX, stickyY } —— 对 sticky 目标放宽 1.5 倍阈值，避免边缘反复跳线
//   盒：{ x, y, w, h }（左上角 + 宽高；调用方负责把标题条计入 h）

function mergeSegments(segs) {
    const map = new Map();
    for (const s of segs) {
        const prev = map.get(s.pos);
        if (prev) {
            if (s.min < prev.min) prev.min = s.min;
            if (s.max > prev.max) prev.max = s.max;
        } else {
            map.set(s.pos, { pos: s.pos, min: s.min, max: s.max });
        }
    }
    return [...map.values()];
}

export function computeGuides(drag, others, threshold = 5, opts = {}) {
    const empty = { vLines: [], hLines: [], snapDX: 0, snapDY: 0, vSegments: [], hSegments: [], anchorX: null, anchorY: null };
    if (!drag || !Array.isArray(others) || !others.length) return empty;
    const th = Number.isFinite(threshold) && threshold >= 0 ? threshold : 5;

    // drag 的三锚点
    const dX = [drag.x, drag.x + drag.w / 2, drag.x + drag.w];   // 左/中/右
    const dY = [drag.y, drag.y + drag.h / 2, drag.y + drag.h];   // 上/中/下

    const vSet = new Set(), hSet = new Set();
    const vSegs = [], hSegs = [];
    let bestX = null, bestY = null;   // { pos, delta }

    for (const o of others) {
        if (!o) continue;
        const oX = [o.x, o.x + o.w / 2, o.x + o.w];
        const oY = [o.y, o.y + o.h / 2, o.y + o.h];
        for (const d of dX) for (const a of oX) {
            const diff = a - d;
            const sticky = opts.stickyX != null && Math.abs(a - opts.stickyX) < 0.01;
            const allowed = sticky ? th * 1.5 : th;
            if (Math.abs(diff) <= allowed) {
                vSet.add(a);
                vSegs.push({ pos: a, min: o.y, max: o.y + o.h });
                if (!bestX || Math.abs(diff) < Math.abs(bestX.delta)) bestX = { pos: a, delta: diff };
            }
        }
        for (const d of dY) for (const a of oY) {
            const diff = a - d;
            const sticky = opts.stickyY != null && Math.abs(a - opts.stickyY) < 0.01;
            const allowed = sticky ? th * 1.5 : th;
            if (Math.abs(diff) <= allowed) {
                hSet.add(a);
                hSegs.push({ pos: a, min: o.x, max: o.x + o.w });
                if (!bestY || Math.abs(diff) < Math.abs(bestY.delta)) bestY = { pos: a, delta: diff };
            }
        }
    }
    return {
        vLines: [...vSet],
        hLines: [...hSet],
        snapDX: bestX ? bestX.delta : 0,
        snapDY: bestY ? bestY.delta : 0,
        vSegments: mergeSegments(vSegs),
        hSegments: mergeSegments(hSegs),
        anchorX: bestX ? bestX.pos : null,
        anchorY: bestY ? bestY.pos : null,
    };
}
