// ══ WOSAI 对齐悬停预览 —— 蓝色实线幽灵框 ══════════════════════════════════
// 交互契约：指针移入对齐按钮 → 先把「点下去会变成什么」画在画布上；
//   移出 / 点击 / 关闭面板 / 选区落定 → 立刻撤掉。
// 边界：只算坐标、只画预览线，绝不改模型。真正的写入仍由 layout-align 的
//   apply* 负责（那里有 undo 快照与 beforeChange/afterChange），预览不许绕过。
//
// 为什么用 DOM 覆盖层而不是画在 canvas 前景：
//   双前端兼容。Classic 的节点画在 canvas 上，前景钩子天然盖得住；
//   但 Nodes 2.0 的节点是 DOM 卡片，canvas 在其下层 ⇒ 画在 canvas 上的幽灵框
//   会被节点卡片整块遮住，只剩缝隙里露一点边。覆盖层挂在 body 上、指针穿透、
//   z-index 低于菜单与 WOSAI 面板，两种前端都能完整看到。
//   位置在「前景绘制钩子」里按 ds.scale / ds.offset 每帧同步 ⇒ 平移缩放不脱节。
//
// 传入盒的坐标系：x / y = 可见矩形左上角（含标题条），w / h = 可见宽高。
//   对齐引擎的盒是 y = 主体顶边、h = size + 标题高，调用方负责先减掉标题高。
// 颜色：--ws-align-preview（信息蓝），与实时吸附参考线的 --ws-accent 区分 ——
//   一个说明「正在吸」，一个说明「将要变成」。颜色与线型样式全部留在 CSS 里，
//   这样悬停预览也能跟随面板级 data-theme，不需要在 JS 里解析计算样式。

const GUIDE_OVERHANG = 16;

let _preview = null;
let _host = null;
let _ghostEls = [];
let _guideEls = [];

function _finiteBox(box) {
    return !!box
        && [box.x, box.y, box.w, box.h].every(Number.isFinite)
        && box.w >= 0 && box.h >= 0;
}

function _readOffsetPair(value) {
    // LiteGraph 新版把 ds.offset 换成 Float64Array：Array.isArray 恒 false，
    // 只认 length 才是可靠判据（与 node.pos / node.size 的陷阱同源）。
    if (value != null && typeof value.length === "number" && value.length >= 2) return value;
    if (value && Number.isFinite(value.x) && Number.isFinite(value.y)) return [value.x, value.y];
    return null;
}

function _requestRedraw() {
    const canvas = globalThis.app?.canvas;
    if (!canvas) return;
    canvas.setDirty?.(true, true);
}

/**
 * 对齐基准线：对齐命令拉的是同一条边 / 中线，画一条贯穿选框的细实线，
 * 才能一眼看出「往哪贴」。尺寸类命令没有共享边，不需要基准线。
 * @returns {Array<{axis:"x"|"y", value:number, from:number, to:number}>}
 *   axis="x" 表示「x 固定的竖线」，axis="y" 表示「y 固定的横线」。
 */
export function previewGuides(cmd, boxes) {
    if (!cmd || !Array.isArray(boxes) || boxes.length < 2) return [];
    const key = cmd.includes("+") ? cmd.split("+")[1] : cmd;
    const edge = {
        left: "minX",
        right: "maxX",
        h_center: "centerX",
        top: "minY",
        bottom: "maxY",
        v_center: "centerY",
        stretch_left: "minX",
        stretch_right: "maxX",
        stretch_top: "minY",
        stretch_bottom: "maxY",
    }[key];
    if (!edge) return [];

    const minX = Math.min(...boxes.map(b => b.x));
    const maxX = Math.max(...boxes.map(b => b.x + b.w));
    const minY = Math.min(...boxes.map(b => b.y));
    const maxY = Math.max(...boxes.map(b => b.y + b.h));

    if (edge === "minX" || edge === "maxX" || edge === "centerX") {
        const value = edge === "minX" ? minX : edge === "maxX" ? maxX : (minX + maxX) / 2;
        return [{ axis: "x", value, from: minY - GUIDE_OVERHANG, to: maxY + GUIDE_OVERHANG }];
    }
    const value = edge === "minY" ? minY : edge === "maxY" ? maxY : (minY + maxY) / 2;
    return [{ axis: "y", value, from: minX - GUIDE_OVERHANG, to: maxX + GUIDE_OVERHANG }];
}

/**
 * 图坐标 → 视口坐标的投影。screen = canvasRect + (graph + offset) × scale。
 * 单独抽出来是为了可单测：平移 / 缩放的换算错一格，幽灵框就会整体漂移。
 */
export function resolveProjection(canvas) {
    const ds = canvas?.ds || {};
    const scale = Number.isFinite(ds.scale) && ds.scale > 0 ? ds.scale : 1;
    const offset = _readOffsetPair(ds.offset) || [0, 0];
    const element = canvas?.canvas;
    const rect = element && typeof element.getBoundingClientRect === "function"
        ? element.getBoundingClientRect()
        : null;
    const left = Number.isFinite(rect?.left) ? rect.left : 0;
    const top = Number.isFinite(rect?.top) ? rect.top : 0;
    return {
        scale,
        originX: left + offset[0] * scale,
        originY: top + offset[1] * scale,
    };
}

/** 把一组图空间盒投影成视口矩形（left / top / width / height）。 */
export function projectBoxes(boxes, projection) {
    const { scale, originX, originY } = projection;
    return boxes.map(box => ({
        left: originX + box.x * scale,
        top: originY + box.y * scale,
        width: box.w * scale,
        height: box.h * scale,
    }));
}

function _ensureHost() {
    if (typeof document === "undefined" || !document.body) return null;
    if (_host && _host.isConnected) return _host;
    _host = document.createElement("div");
    _host.className = "wosai-align-preview";
    _host.setAttribute("data-wosai-align-preview", "");
    _host.setAttribute("aria-hidden", "true");
    document.body.appendChild(_host);
    return _host;
}

function _buildElements() {
    const host = _ensureHost();
    if (!host) return;
    host.textContent = "";
    _ghostEls = _preview.boxes.map(() => {
        const el = document.createElement("div");
        el.className = "wosai-align-ghost";
        host.appendChild(el);
        return el;
    });
    _guideEls = _preview.guides.map((guide) => {
        const el = document.createElement("div");
        el.className = `wosai-align-guide is-${guide.axis}`;
        host.appendChild(el);
        return el;
    });
}

function _applyStyle(el, left, top, width, height) {
    el.style.transform = `translate(${left}px, ${top}px)`;
    el.style.width = `${width}px`;
    el.style.height = `${height}px`;
}

/**
 * 按当前画布变换把幽灵框同步到视口。注册在前景绘制钩子上，每帧调用一次：
 * 只在真的有预览时做几何换算，平时是零成本短路。
 * 注意钩子签名是 (ctx, canvas)：第一个参数是 2D 上下文，画布实例在第二个。
 * 面板内直接调用时（setAlignPreview）只传画布实例，两种入口都要兼容。
 */
export function syncAlignPreview(ctxOrCanvas, maybeCanvas) {
    if (!_preview) return;
    if (!_host || !_host.isConnected) return;
    const canvas = maybeCanvas
        || (ctxOrCanvas?.ds ? ctxOrCanvas : globalThis.app?.canvas);
    const projection = resolveProjection(canvas);
    const rects = projectBoxes(_preview.boxes, projection);
    rects.forEach((rect, index) => {
        const el = _ghostEls[index];
        if (el) _applyStyle(el, rect.left, rect.top, rect.width, rect.height);
    });
    _preview.guides.forEach((guide, index) => {
        const el = _guideEls[index];
        if (!el) return;
        if (guide.axis === "x") {
            const left = projection.originX + guide.value * projection.scale;
            const top = projection.originY + guide.from * projection.scale;
            _applyStyle(el, left, top, 1, (guide.to - guide.from) * projection.scale);
        } else {
            const left = projection.originX + guide.from * projection.scale;
            const top = projection.originY + guide.value * projection.scale;
            _applyStyle(el, left, top, (guide.to - guide.from) * projection.scale, 1);
        }
    });
}

/**
 * 显示预览。非法的盒直接丢掉；一个都不剩就等价于清除。
 * @param {{boxes:Array, cmd?:string}} next
 */
export function setAlignPreview(next) {
    const boxes = Array.isArray(next?.boxes) ? next.boxes.filter(_finiteBox) : [];
    if (!boxes.length) {
        clearAlignPreview();
        return null;
    }
    _preview = {
        boxes: boxes.map(b => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
        guides: previewGuides(next.cmd, boxes),
    };
    _buildElements();
    syncAlignPreview();
    _requestRedraw();
    return _preview;
}

/** 撤掉预览；返回是否真的清掉了东西（避免无谓重绘）。 */
export function clearAlignPreview() {
    if (!_preview) return false;
    _preview = null;
    _ghostEls = [];
    _guideEls = [];
    _host?.remove();
    _host = null;
    _requestRedraw();
    return true;
}

/** 只读快照：面板与诊断探针共用，按只读约定使用，不要再往里写。 */
export function getAlignPreview() {
    return _preview;
}
