// 尺寸选择节点：纯几何策略，供前端与契约测试共用。
// 高度分档来自实测：ComfyUI 固定占用 198px（标题/端口/3 个原生选择控件行，含
// 插值算法 upscale_method，每行 24px；原 174 为 2 行时的占用）；
// 内容自然高新增一行「缩放方式」下拉（胶囊 24px + 8px 间距 = 32px）：原预设
// 239/271 → 271/303，原自定义 163/195 → 195/227，另留 4px 余量；档差 32px = 第二行高度。
const FIXED_WIDGET_OVERHEAD = 198;
const CONTENT_HEIGHT = {
    preset: { hidden: 271, shown: 303 },
    manual: { hidden: 195, shown: 227 },
};
const SAFETY_MARGIN = 4;

// 第二行（缩放滑条 / 目标边长输入框）只在「用得上它」的模式下展开。
//   Crop / Fit 不需要第二行控件（Fit 的长/短边由「缩放方式」下拉的
//   适配·完整装入 / 适配·短边贴齐决定，不再单出按钮）；Scale 用缩放滑条；
//   LongestSide/ShortestSide/FixedWidth/FixedHeight 用「目标边长」输入框。
const _EDGE_METHODS = new Set(["LongestSide", "ShortestSide", "FixedWidth", "FixedHeight"]);

export function secondRowShown(method) {
    return method === "Scale" || _EDGE_METHODS.has(method);
}

export function isEdgeMethod(method) {
    return _EDGE_METHODS.has(method);
}

export function fixedHeight(manual, secondRow) {
    const content = manual ? CONTENT_HEIGHT.manual : CONTENT_HEIGHT.preset;
    return FIXED_WIDGET_OVERHEAD + (secondRow ? content.shown : content.hidden) + SAFETY_MARGIN;
}
