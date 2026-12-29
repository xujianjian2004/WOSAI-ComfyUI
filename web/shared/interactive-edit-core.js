/** Pure geometry and serialization helpers for WOSAI interactive editing. */

const MAX_DIM = 16384;
const MAX_OVERFLOW = 4096;

export function clampBox(box, sourceW, sourceH) {
    const w = Math.max(1, Math.min(MAX_DIM, Math.round(Number(box.width) || sourceW)));
    const h = Math.max(1, Math.min(MAX_DIM, Math.round(Number(box.height) || sourceH)));
    const x = Math.max(-MAX_OVERFLOW, Math.min(sourceW + MAX_OVERFLOW, Math.round(Number(box.x) || 0)));
    const y = Math.max(-MAX_OVERFLOW, Math.min(sourceH + MAX_OVERFLOW, Math.round(Number(box.y) || 0)));
    return { x, y, width: w, height: h, source_width: sourceW, source_height: sourceH };
}

export function boxFromPoints(start, end, sourceW, sourceH) {
    const x0 = Math.min(start.x, end.x);
    const y0 = Math.min(start.y, end.y);
    const x1 = Math.max(start.x, end.x);
    const y1 = Math.max(start.y, end.y);
    return clampBox({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, sourceW, sourceH);
}

export function pointToNormalized(x, y, width, height) {
    return [Math.min(1, Math.max(0, x / Math.max(1, width))), Math.min(1, Math.max(0, y / Math.max(1, height)))];
}

export function encodeStrokes(strokes) {
    return JSON.stringify(strokes.map((stroke) => stroke.map(([x, y]) => [Number(x.toFixed(5)), Number(y.toFixed(5))])));
}

export function decodeStrokes(raw) {
    let parsed = raw;
    if (typeof raw === "string") {
        try {
            parsed = JSON.parse(raw || "[]");
        } catch {
            return [];
        }
    }
    if (!Array.isArray(parsed)) return [];
    return parsed
        .filter((stroke) => Array.isArray(stroke))
        .slice(0, 256)
        .map((stroke) => stroke
            .filter((point) => Array.isArray(point) && point.length >= 2)
            .slice(0, 4096)
            .map((point) => [Math.min(1, Math.max(0, Number(point[0]) || 0)), Math.min(1, Math.max(0, Number(point[1]) || 0))]))
        .filter((stroke) => stroke.length > 0);
}
