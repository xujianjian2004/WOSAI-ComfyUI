/**
 * 图像对比预览载荷的持久化读写。
 *
 * 为什么需要它：切换工作流标签、刷新页面、重开工作流都会重建节点对象，控件内存里的
 * `payload` 归零；而预览文件仍在 temp 目录里。把载荷写进 `node.properties`（随工作流
 * 序列化）之后，重建时能先把图垫回去，不必等一次执行。
 *
 * 为什么不整体存：载荷里带 `url`（含时间戳 `rand`）与像素尺寸等运行时字段，原样落盘
 * 会让属性每次刷新都变脏。这里只保留能重建 URL 的文件名类字段。
 */

export const STORED_PAYLOAD_KEY = "wosai_compare_payload";

const STORED_SIDE_KEYS = [
    "kind",
    "filename",
    "subfolder",
    "type",
    "width",
    "height",
    "batch_size",
    "batch_index",
    "batch",
];

/** 只保留可重建的字段；没有文件名的侧视为空。 */
export function storedCompareSide(value) {
    if (!value || typeof value !== "object" || !value.filename) return null;
    const side = {};
    for (const key of STORED_SIDE_KEYS) {
        if (value[key] === undefined) continue;
        side[key] = value[key];
    }
    return side;
}

/** 从节点属性读回载荷；两侧都空时返回 null（而不是空壳对象）。 */
export function storedComparePayload(node) {
    const raw = node?.properties?.[STORED_PAYLOAD_KEY];
    if (!raw || typeof raw !== "object") return null;
    const a = storedCompareSide(raw.a);
    const b = storedCompareSide(raw.b);
    return a || b ? { a, b } : null;
}

/** 写回节点属性；内容没变就不写，避免每帧刷新都把工作流标脏。 */
export function rememberComparePayload(node, payload) {
    const properties = node?.properties;
    if (!properties) return;
    const next = (payload?.a || payload?.b)
        ? { a: storedCompareSide(payload.a), b: storedCompareSide(payload.b) }
        : null;
    const current = properties[STORED_PAYLOAD_KEY] ?? null;
    if (JSON.stringify(current) === JSON.stringify(next)) return;
    if (next) properties[STORED_PAYLOAD_KEY] = next;
    else delete properties[STORED_PAYLOAD_KEY];
}
