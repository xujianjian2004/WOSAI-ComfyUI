// 尺寸选择节点：纯几何策略，供前端与契约测试共用。
// 高度分档来自实测：ComfyUI 固定占用 174px，内容自然高分别为
// 预设 239/271、自定义 163/195，另留 4px 余量；档差 32px = 第二行高度。
const FIXED_WIDGET_OVERHEAD = 174;
const CONTENT_HEIGHT = {
    preset: { hidden: 239, shown: 271 },
    manual: { hidden: 163, shown: 195 },
};
const SAFETY_MARGIN = 4;

export function secondRowShown(method) {
    return method === "Scale" || method === "Fit";
}

export function fixedHeight(manual, secondRow) {
    const content = manual ? CONTENT_HEIGHT.manual : CONTENT_HEIGHT.preset;
    return FIXED_WIDGET_OVERHEAD + (secondRow ? content.shown : content.hidden) + SAFETY_MARGIN;
}
