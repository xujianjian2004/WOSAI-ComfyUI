// ── WOSAI 布局专用撤销/重做栈（纯逻辑，无 ComfyUI / DOM 依赖，可单测）──
//   ComfyUI 自带 Ctrl+Z 会被节点自身操作占用；对齐/尺寸/排列属于「批量几何」，
//   单独维护一条栈，避免吞掉用户的工作流撤销。参考 Majordomo 的 50 步独立栈，
//   但 redo 基准取「本次操作实际改动的节点」而非当前选区（选区可能在操作后清空）。
//
//   snapshot: [{ node, pos:[x,y], size:[w,h]|null }, ...]
//   写回由调用方负责（必须整组赋值 node.pos / node.size，逐元素写会被 Vue 前端打回）。

export function createHistory(limit = 50) {
    const max = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50;
    const undoStack = [];
    const redoStack = [];

    const push = (before) => {
        if (!Array.isArray(before) || !before.length) return;
        undoStack.push(before.slice());
        if (undoStack.length > max) undoStack.shift();
        redoStack.length = 0;
    };

    // 返回「应恢复到的快照」，同时把当前状态压入对侧栈
    const undo = (current) => {
        if (!undoStack.length) return null;
        const target = undoStack.pop();
        if (Array.isArray(current) && current.length) {
            redoStack.push(current.slice());
            if (redoStack.length > max) redoStack.shift();
        }
        return target;
    };

    const redo = (current) => {
        if (!redoStack.length) return null;
        const target = redoStack.pop();
        if (Array.isArray(current) && current.length) {
            undoStack.push(current.slice());
            if (undoStack.length > max) undoStack.shift();
        }
        return target;
    };

    return {
        push,
        undo,
        redo,
        canUndo: () => undoStack.length > 0,
        canRedo: () => redoStack.length > 0,
        clear: () => { undoStack.length = 0; redoStack.length = 0; },
        get undoDepth() { return undoStack.length; },
        get redoDepth() { return redoStack.length; },
    };
}

/**
 * 拍摄几何快照。逐元素做有限性检查：pos=[] / NaN 的畸形节点不能把
 * [undefined, undefined] 写回真实节点（渲染 NaN、序列化成 null）。
 */
export function snapshotGeometry(nodes) {
    if (!Array.isArray(nodes)) return [];
    const fin = (v) => (Number.isFinite(v) ? v : 0);
    return nodes.filter((n) => n && n.pos && n.pos.length >= 2).map((n) => ({
        node: n,
        pos: [fin(n.pos[0]), fin(n.pos[1])],
        size: n.size && n.size.length >= 2 ? [fin(n.size[0]), fin(n.size[1])] : null,
    }));
}

/**
 * 生成写回计划：只保留仍在当前图中的节点（撤销栈可跨工作流加载 / 节点删除存活）。
 * @param {Array} snapshot 目标快照
 * @param {Set|Array} alive 当前存活节点集合
 */
export function planRestore(snapshot, alive) {
    if (!Array.isArray(snapshot)) return [];
    const has = (n) => !alive || (typeof alive.has === 'function' ? alive.has(n) : alive.includes(n));
    return snapshot.filter((s) => s && s.node && has(s.node)).map((s) => ({
        node: s.node,
        pos: s.pos,
        size: s.size,
    }));
}
