export function groupBounds(group) {
    if (group?._bounding) return [...group._bounding];
    if (group?.bounding) return [...group.bounding];
    const position = group?.pos || [0, 0];
    const size = group?.size || [0, 0];
    return [position[0], position[1], size[0], size[1]];
}

export function groupColor(group) {
    const color = group?.color;
    if (typeof color === "number") return `#${color.toString(16).padStart(6, "0")}`;
    if (typeof color !== "string" || !/^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color)) return "";
    if (color.length === 7) return color;
    return `#${color[1]}${color[1]}${color[2]}${color[2]}${color[3]}${color[3]}`;
}

export function nodeBounds(node, { titleHeight = 30 } = {}) {
    const position = node?.pos || [0, 0];
    const size = node?.size || [100, 60];
    if (!node?.collapsed && !node?._collapsed) {
        return [position[0], position[1], size[0], size[1]];
    }

    const title = (typeof node.getTitle === "function" ? node.getTitle() : node.title) || "";
    const width = node._collapsed_width > 0
        ? node._collapsed_width
        : Math.max(80, title.length * 7 + 50);
    return [position[0], position[1], width, titleHeight];
}

export function rectanglesOverlap(first, second) {
    return !(first[0] + first[2] <= second[0]
        || first[0] >= second[0] + second[2]
        || first[1] + first[3] <= second[1]
        || first[1] >= second[1] + second[3]);
}

export function rectangleInside(inner, outer) {
    return inner[0] >= outer[0]
        && inner[1] >= outer[1]
        && inner[0] + inner[2] <= outer[0] + outer[2]
        && inner[1] + inner[3] <= outer[1] + outer[3];
}

// ── 节点尺寸策略（供 ignore-groups.js 与契约测试共用） ──

/** 两代前端 DOM widget 宿主内缩不同，取较大常量避免创建期模式探测恒假。
 *  实测（前端 1.58.5，node.size[0]=395）：经典宿主 375（内缩 20）、
 *  Nodes 2.0 宿主 371（内缩 24）⇒ 只按 20 补偿时 Nodes 2.0 下固定宽度内容
 *  两侧各溢出 2px。取两者最大值，经典模式多出的 4px 由 flex 居中吸收。 */
export const IG_WIDGET_HOST_INSET = 24;

export function scaledDimensions(contentWidth, contentHeight, scale, inset, padY = 0) {
    const s = scale > 0 ? scale : 1;
    return [
        Math.round((contentWidth + inset) * s),
        Math.round((contentHeight + padY) * s),
    ];
}

/** 只抬升、不收缩：拖拽 / 工作流恢复不得把节点压到内容宽度以下。 */
export function liftToMinimum(current, [minWidth, minHeight]) {
    return [
        Math.max(Number(current?.[0]) || 0, minWidth),
        Math.max(Number(current?.[1]) || 0, minHeight),
    ];
}
