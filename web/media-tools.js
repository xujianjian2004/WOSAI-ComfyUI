import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import {
    applyNodeDefTranslation,
    applyNodeInstanceTranslation,
    onLangChange,
    t,
} from "./shared/i18n.js";
import {
    addSizedDOMWidget,
    compactNodeToContent,
    ensureNodeMinSize,
    ensureWosaiStyles,
    hideSerializableWidget,
    mountNode2HiddenWidgets,
} from "./shared/dom-widget.js";
import {
    COMPARE_VIEW_DEFAULT,
    COMPARE_VIEW_MODES,
    COMPARE_ZOOM_MAX,
    collectDownstreamTargets,
    compareDisplayPair,
    containRect,
    hasCompareMedia,
    mediaFromNodeOutput,
    mediaSourceRatio,
    nodeOutputLocatorKeys,
    normalizeSplitPercent,
    normalizeViewMode,
    stageAspectRatio,
    zoomCenterBounds,
    zoomImageOffset,
    zoomNextCenter,
    zoomScaleStep,
} from "./shared/media-preview.js";
import { getWOSAIVarNum } from "./shared/shared-utils.js";
import {
    rememberComparePayload,
    storedComparePayload,
} from "./shared/compare-payload-store.js";

const PATCH_KEY = "__wosaiMediaToolsPatch";
const POINTS_TYPE = "WOSAI_PointsEditor";
const COMPARE_TYPE = "WOSAI_ImageCompare";
const cleanups = new WeakMap();
const patchedNodeTypes = new Set();
let offLanguage = null;
const MEDIA_STYLES = [
    ["wosai-media-tools-style", new URL("./styles/media-tools.css?v=24", import.meta.url).href],
];

// 视图切换按钮图标（内联 SVG，仅描述几何形状，颜色全部交给 currentColor）。
// 三个图标都基于矩形：滑动 = 一条竖缝，左右 = 两块竖版，上下 = 两块横版。
// 尺寸统一由 CSS 令牌控制。
const VIEW_ICONS = {
    slide: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M12 4v16"/>',
    side: [
        '<rect x="3" y="4" width="7.6" height="16" rx="2"/>',
        '<rect x="13.4" y="4" width="7.6" height="16" rx="2"/>',
    ].join(""),
    stack: [
        '<rect x="4" y="3" width="16" height="7.6" rx="2"/>',
        '<rect x="4" y="13.4" width="16" height="7.6" rx="2"/>',
    ].join(""),
};

// 视图文案走静态字面量 key：i18n 覆盖率测试靠正则扫描 t("...")，动态拼接的 key
// 既查不出缺失也查不出拼写错误
function viewText(mode) {
    switch (mode) {
        case "side":
            return t("nodes.imageCompare.viewSide", "Side by side");
        case "stack":
            return t("nodes.imageCompare.viewStack", "Stacked");
        default:
            return t("nodes.imageCompare.viewSlide", "Slide");
    }
}

/**
 * 预览一律按 RGB 取图，与执行侧 `LoadImage` 的 `convert("RGB")` 对齐。
 *
 * 源文件带 alpha 时 `/view` 默认按 rgba 返回，透明区会透出舞台底色。Clipspace 的
 * 涂抹产物正是这种文件：涂抹区被挖成 alpha=0，底下的 RGB 却仍是原图内容——于是
 * 预览看着像「节点把原图换成了遮罩」，而节点真正拿到的张量（已丢 alpha）其实是
 * 完整原图。补上 `channel=rgb` 让服务端只丢 alpha、保留 RGB，预览即与张量同源。
 * 不认这个取值的旧服务端会原样返回文件，行为不劣化。
 */
function opaqueImageUrl(url) {
    if (!url || /^(?:blob:|data:)/.test(url)) return url;
    try {
        const parsed = new URL(url, window.location.href);
        if (!/(?:^|\/)view$/.test(parsed.pathname)) return url;
        parsed.searchParams.set("channel", "rgb");
        return parsed.toString();
    } catch (_) {
        return url;
    }
}

function imageUrl(data) {
    if (!data) return "";
    // 直读上游时 URL 已经算好：探针与渲染必须复用同一个字符串，否则浏览器会为了
    // 同一份文件发两次请求（imageUrl 每次都加时间戳，拼接出来的 URL 不相等）
    if (data.url) return opaqueImageUrl(data.url);
    if (!data.filename) return "";
    const query = new URLSearchParams({
        filename: data.filename,
        type: data.type || "temp",
        subfolder: data.subfolder || "",
        rand: String(Date.now()),
    });
    return opaqueImageUrl(api.apiURL(`/view?${query.toString()}`));
}

function findWidget(node, name) {
    return node.widgets?.find((widget) => (widget._wosaiOrigName || widget.name) === name);
}

function hideWidget(widget) {
    if (!widget || widget.__wosaiMediaHidden) return;
    widget.__wosaiMediaHidden = true;
    hideSerializableWidget(widget);
}

function parseState(raw) {
    const fallback = { version: 1, frame_index: 0, positive: [], negative: [], boxes: [] };
    try {
        const value = JSON.parse(String(raw || "{}"));
        if (!value || typeof value !== "object") return fallback;
        return {
            version: 1,
            frame_index: Math.max(0, Number(value.frame_index) || 0),
            positive: Array.isArray(value.positive) ? value.positive : [],
            negative: Array.isArray(value.negative) ? value.negative : [],
            boxes: Array.isArray(value.boxes) ? value.boxes : [],
        };
    } catch (_) {
        return fallback;
    }
}

function markChanged(node) {
    node.graph?.change?.();
    node.graph?.setDirtyCanvas?.(true, true);
    node.setDirtyCanvas?.(true, true);
}

function clearNativeImagePreview(node) {
    const hadPreview = Boolean(node?.imgs?.length);
    if (!node) return hadPreview;
    node.imgs = null;
    node.imageIndex = null;
    node.animatedImages = null;
    return hadPreview;
}

function pointsExecutionPayload(message) {
    const customPayload = message?.wosai_points;
    const previews = Array.isArray(customPayload?.[0]?.images)
        ? customPayload[0].images
        : (
            Array.isArray(customPayload)
                ? customPayload
                : (Array.isArray(message?.images) ? message.images : [])
        );
    if (!message || !Object.hasOwn(message, "images")) {
        return { previews, forwardedMessage: message };
    }
    const forwardedMessage = { ...message };
    delete forwardedMessage.images;
    return { previews, forwardedMessage };
}

function createPointsEditor(node) {
    if (node.__wosaiPointsRoot) return;
    const stateWidget = findWidget(node, "annotation_json");
    const previewScaleWidget = findWidget(node, "preview_scale");
    if (!stateWidget) return;
    hideWidget(stateWidget);
    hideWidget(previewScaleWidget);

    const controller = new AbortController();
    const { signal } = controller;
    const root = document.createElement("div");
    root.className = "wosai-points-editor";
    const toolbar = document.createElement("div");
    toolbar.className = "wosai-points-toolbar";
    const stage = document.createElement("div");
    stage.className = "wosai-points-stage";
    const image = document.createElement("img");
    image.alt = "";
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const empty = document.createElement("div");
    empty.className = "wosai-media-empty";
    empty.textContent = t("nodes.pointsEditor.empty", "Execute the node to load a preview");
    stage.append(image, canvas, empty);
    const frames = document.createElement("div");
    frames.className = "wosai-points-frames";
    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "wosai-media-range";
    slider.min = "0";
    slider.max = "0";
    slider.step = "1";
    const frameText = document.createElement("span");
    frames.append(slider, frameText);
    root.append(toolbar, stage, frames);

    const state = {
        mode: "positive",
        data: parseState(stateWidget.value),
        previews: [],
        history: [],
        draggingBox: null,
        aspectRatio: 16 / 9,
        normalizeSizeOnLoad: false,
    };

    const getWidgetHeight = () => {
        const gap = getWOSAIVarNum("--ws-gap-sm", 8);
        const toolbar = getWOSAIVarNum("--ws-media-toolbar-height", 34);
        const frameRow = state.previews.length > 1
            ? getWOSAIVarNum("--ws-media-frame-row-height", 30) + gap
            : 0;
        const contentWidth = Math.max(
            getWOSAIVarNum("--ws-media-preview-min-width", 240),
            (Number(node.size?.[0]) || 420) - gap * 2,
        );
        const stageHeight = contentWidth / Math.max(0.1, state.aspectRatio);
        return toolbar + stageHeight + frameRow + gap * 3;
    };

    const saveState = (remember = true, notify = true) => {
        if (remember) {
            state.history.push(JSON.stringify(state.data));
            if (state.history.length > 30) state.history.shift();
        }
        stateWidget.value = JSON.stringify(state.data);
        stateWidget.callback?.(stateWidget.value);
        if (notify) markChanged(node);
    };

    const resizeCanvas = () => {
        const width = Math.max(1, image.naturalWidth || 640);
        const height = Math.max(1, image.naturalHeight || 360);
        const scale = Math.min(1, 720 / width, 520 / height);
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        state.aspectRatio = canvas.width / canvas.height;
        stage.style.setProperty("--wosai-points-ratio", String(state.aspectRatio));
        draw();
        const minWidth = getWOSAIVarNum("--ws-media-node-min-width", 420);
        const minHeight = getWOSAIVarNum("--ws-points-node-min-height", 320);
        if (state.normalizeSizeOnLoad) {
            state.normalizeSizeOnLoad = false;
            const computed = node.computeSize?.();
            node.setSize?.([
                Math.max(minWidth, Number(node.size?.[0]) || 0),
                Math.max(minHeight, Number(computed?.[1]) || 0),
            ]);
            node.setDirtyCanvas?.(true, true);
        } else {
            ensureNodeMinSize(node, minWidth, minHeight);
        }
    };

    const draw = () => {
        const context = canvas.getContext("2d");
        if (!context) return;
        const styles = getComputedStyle(document.documentElement);
        const positiveColor = styles.getPropertyValue("--ws-hud-icon-green").trim();
        const negativeColor = styles.getPropertyValue("--ws-danger").trim();
        const boxColor = styles.getPropertyValue("--ws-accent-hover").trim();
        context.clearRect(0, 0, canvas.width, canvas.height);
        const point = (item, color) => {
            context.beginPath();
            context.arc(item.x * canvas.width, item.y * canvas.height, 6, 0, Math.PI * 2);
            context.fillStyle = color;
            context.fill();
            context.lineWidth = 2;
            context.strokeStyle = "white";
            context.stroke();
        };
        state.data.positive.forEach((item) => point(item, positiveColor));
        state.data.negative.forEach((item) => point(item, negativeColor));
        context.lineWidth = 2;
        context.strokeStyle = boxColor;
        for (const box of state.data.boxes) {
            context.strokeRect(
                box.x * canvas.width,
                box.y * canvas.height,
                box.w * canvas.width,
                box.h * canvas.height,
            );
        }
        if (state.draggingBox) {
            const box = state.draggingBox;
            context.setLineDash([6, 4]);
            context.strokeRect(
                box.x * canvas.width,
                box.y * canvas.height,
                box.w * canvas.width,
                box.h * canvas.height,
            );
            context.setLineDash([]);
        }
    };

    const updateFrame = (notify = false) => {
        const count = state.previews.length;
        const index = Math.max(0, Math.min(count - 1, Number(state.data.frame_index) || 0));
        state.data.frame_index = index;
        slider.max = String(Math.max(0, count - 1));
        slider.value = String(index);
        frameText.textContent = count ? `${index + 1}/${count}` : "0/0";
        frames.hidden = count <= 1;
        if (count) image.src = imageUrl(state.previews[index]);
        else image.removeAttribute("src");
        empty.hidden = count > 0;
        stage.classList.toggle("is-empty", count === 0);
        saveState(false, notify);
    };

    const modeButton = (mode, key, fallback) => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.mode = mode;
        button.textContent = t(key, fallback);
        button.addEventListener("click", () => {
            state.mode = mode;
            toolbar.querySelectorAll("[data-mode]").forEach((item) => {
                item.classList.toggle("is-active", item.dataset.mode === mode);
            });
        }, { signal });
        return button;
    };
    const positive = modeButton("positive", "nodes.pointsEditor.positive", "Positive");
    const negative = modeButton("negative", "nodes.pointsEditor.negative", "Negative");
    const box = modeButton("box", "nodes.pointsEditor.box", "Box");
    positive.classList.add("is-active");
    const undo = document.createElement("button");
    undo.type = "button";
    undo.textContent = t("nodes.pointsEditor.undo", "Undo");
    undo.addEventListener("click", () => {
        const previous = state.history.pop();
        if (!previous) return;
        state.data = parseState(previous);
        saveState(false);
        draw();
    }, { signal });
    const clear = document.createElement("button");
    clear.type = "button";
    clear.textContent = t("nodes.pointsEditor.clear", "Clear");
    clear.addEventListener("click", () => {
        saveState(true);
        state.data.positive = [];
        state.data.negative = [];
        state.data.boxes = [];
        saveState(false);
        draw();
    }, { signal });
    toolbar.append(positive, negative, box, undo, clear);

    const normalizedPoint = (event) => {
        const rect = canvas.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
            y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
        };
    };
    canvas.addEventListener("pointerdown", (event) => {
        canvas.setPointerCapture?.(event.pointerId);
        const point = normalizedPoint(event);
        saveState(true);
        if (state.mode === "box") {
            state.draggingBox = { ...point, w: 0, h: 0, startX: point.x, startY: point.y };
        } else {
            state.data[state.mode].push(point);
            saveState(false);
            draw();
        }
    }, { signal });
    canvas.addEventListener("pointermove", (event) => {
        if (!state.draggingBox) return;
        const point = normalizedPoint(event);
        const startX = state.draggingBox.startX;
        const startY = state.draggingBox.startY;
        state.draggingBox.x = Math.min(startX, point.x);
        state.draggingBox.y = Math.min(startY, point.y);
        state.draggingBox.w = Math.abs(point.x - startX);
        state.draggingBox.h = Math.abs(point.y - startY);
        draw();
    }, { signal });
    canvas.addEventListener("pointerup", () => {
        if (!state.draggingBox) return;
        const { x, y, w, h } = state.draggingBox;
        if (w > 0.005 && h > 0.005) state.data.boxes.push({ x, y, w, h });
        state.draggingBox = null;
        saveState(false);
        draw();
    }, { signal });
    slider.addEventListener("input", () => {
        state.data.frame_index = Number(slider.value) || 0;
        updateFrame(true);
    }, { signal });
    image.addEventListener("load", resizeCanvas, { signal });

    addSizedDOMWidget(node, "wosai_points_ui", "wosai_points", root, {
        serialize: false,
        hideOnZoom: false,
        getMinHeight: getWidgetHeight,
        getMaxHeight: getWidgetHeight,
        getHeight: getWidgetHeight,
    });
    const hiddenWidgets = { annotation_json: stateWidget };
    if (previewScaleWidget) hiddenWidgets.preview_scale = previewScaleWidget;
    const unmountHidden = mountNode2HiddenWidgets(node, root, hiddenWidgets);
    node.__wosaiPointsRoot = root;
    node.__wosaiPointsSetPreviews = (items, normalizeSize = false) => {
        state.previews = Array.isArray(items) ? items : [];
        state.normalizeSizeOnLoad ||= normalizeSize;
        updateFrame();
    };
    node.__wosaiPointsSync = () => {
        state.data = parseState(stateWidget.value);
        draw();
    };
    node.__wosaiPointsRefreshText = () => {
        positive.textContent = t("nodes.pointsEditor.positive", "Positive");
        negative.textContent = t("nodes.pointsEditor.negative", "Negative");
        box.textContent = t("nodes.pointsEditor.box", "Box");
        undo.textContent = t("nodes.pointsEditor.undo", "Undo");
        clear.textContent = t("nodes.pointsEditor.clear", "Clear");
        empty.textContent = t("nodes.pointsEditor.empty", "Execute the node to load a preview");
    };
    updateFrame();
    ensureNodeMinSize(
        node,
        getWOSAIVarNum("--ws-media-node-min-width", 420),
        getWOSAIVarNum("--ws-points-node-min-height", 320),
    );
    compactNodeToContent(
        node,
        getWOSAIVarNum("--ws-media-node-min-width", 420),
        getWOSAIVarNum("--ws-points-node-min-height", 320),
    );
    cleanups.set(node, () => {
        unmountHidden();
        controller.abort();
        root.remove();
        delete node.__wosaiPointsRoot;
        delete node.__wosaiPointsSetPreviews;
        delete node.__wosaiPointsSync;
        delete node.__wosaiPointsRefreshText;
    });
}

// 预览载荷要能跨「节点对象重建」存活：切换工作流标签、刷新页面都会重新 configure
// 节点，内存里的 payload 归零，而图片文件仍在 temp 目录里。读写规则见
// shared/compare-payload-store.js（只存文件名类字段，URL 重新拼）。
function createImageCompare(node) {
    if (node.__wosaiCompareRoot) return;
    const controller = new AbortController();
    const { signal } = controller;
    const root = document.createElement("div");
    root.className = "wosai-image-compare";
    const stage = document.createElement("div");
    stage.className = "wosai-image-compare-stage";
    // 底层图层（滑动视图左侧可见 / 双拼右半·下半）放进自己的裁剪窗：side 视图
    // 放大时由静态外层裁切，缩放不会溢到相邻面板，裁剪路径也不会跟着 transform 跑。
    const basePane = document.createElement("div");
    basePane.className = "wosai-image-compare-base";
    const first = document.createElement("img");
    first.draggable = false;
    basePane.append(first);
    const secondWrap = document.createElement("div");
    secondWrap.className = "wosai-image-compare-top";
    const second = document.createElement("img");
    second.draggable = false;
    secondWrap.append(second);
    // 双拼视图的面板分隔缝：滑动视图不需要（那里由分割线承担）
    const divider = document.createElement("div");
    divider.className = "wosai-image-compare-divider";
    divider.setAttribute("aria-hidden", "true");
    const line = document.createElement("div");
    line.className = "wosai-image-compare-line";
    // 分割线悬停热区：把 2px 细线的可命中范围加宽，便于抓住分割线拖动
    const grab = document.createElement("div");
    grab.className = "wosai-image-compare-grab";
    grab.setAttribute("aria-hidden", "true");
    // 只在「单边有图」时出现：两侧皆空时整个舞台收起来了，没有位置可提示，
    // 也无需提示——紧凑形态本身就读作「还没接图」，与 ② 的初始形态一致
    const empty = document.createElement("div");
    empty.className = "wosai-media-empty";
    empty.textContent = t("nodes.imageCompare.incomplete", "Connect an image to the other side");
    secondWrap.append(second);
    // 底部工具栏：视图切换 + 交换按钮合并为一行，交换按钮在最右侧。
    // 仍是浮层（绝对定位），不进入 getWidgetHeight() 的高度计算。
    const bottomBar = document.createElement("div");
    bottomBar.className = "wosai-image-compare-bottom";
    const viewBar = document.createElement("div");
    viewBar.className = "wosai-image-compare-views";
    const viewButtons = new Map();
    for (const mode of COMPARE_VIEW_MODES) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "wosai-image-compare-view";
        button.dataset.view = mode;
        button.innerHTML = [
            '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">',
            VIEW_ICONS[mode],
            "</svg>",
        ].join("");
        viewButtons.set(mode, button);
        viewBar.append(button);
    }
    // 滑动标签层：拖动 / 悬停滑动分割线时，在两侧短暂标出此刻显示的是哪张图
    // （A / B，随「交换 A/B」对调）。纯装饰，读屏由交换按钮承担语义
    const labelLayer = document.createElement("div");
    labelLayer.className = "wosai-image-compare-labels";
    labelLayer.setAttribute("aria-hidden", "true");
    const labelLeft = document.createElement("span");
    labelLeft.className = "wosai-image-compare-label is-left";
    const labelRight = document.createElement("span");
    labelRight.className = "wosai-image-compare-label is-right";
    labelLayer.append(labelLeft, labelRight);
    // 放大倍率徽标：仅 side 视图放大后出现，点击复位（Esc / 双击画面同样复位）
    const zoomBadge = document.createElement("button");
    zoomBadge.type = "button";
    zoomBadge.className = "wosai-image-compare-zoom";
    // 图像区按顺序挂：图层 → 面板分隔缝 → 分割线交互层 → 标签层 → 底部工具栏
    // → 缩放徽标 → 隐藏的原生滑块
    stage.append(basePane, secondWrap, divider, line, grab, labelLayer);
    // 原生滑块不再单独占一行（视觉隐藏，1px）：只承担键盘操作与无障碍语义，
    // 分割位置由图像区内的悬停（rgthree 式，无需点击）或拖拽控制
    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "wosai-image-compare-range";
    slider.min = "0";
    slider.max = "100";
    slider.value = "50";
    slider.setAttribute("aria-label", t("nodes.imageCompare.position", "Comparison position"));
    const swap = document.createElement("button");
    swap.type = "button";
    swap.className = "wosai-image-compare-swap";
    swap.innerHTML = [
        '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">',
        '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/>',
        '<path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
        "</svg>",
    ].join("");
    bottomBar.append(viewBar, swap);
    stage.append(bottomBar, zoomBadge, slider, empty);
    root.append(stage);

    // ── 闲置自动淡出 ──────────────────────────────────────────────
    // 底部工具栏（视图切换 + 交换按钮）压在图片下边缘居中，常驻会打断观看。
    // 这里让它在「指针离开」或「在图内静止」后整体隐去，回到纯净画面；任何操作
    // 意图都会立刻唤回。契约：只切 stage 上的类名，完全不碰高度——getWidgetHeight()
    // 与既有的高度断言不受影响，控件的新增 / 删除也不会改变节点尺寸。
    const IDLE_STILL_DELAY = 1800;  // 图内无动作多久算闲置
    const IDLE_LEAVE_DELAY = 400;   // 离开 / 解锁后多久收起（容错掠过节点）
    const IDLE_REVEAL_HOLD = 1500;  // 动作触发后的强制可见期
    const IDLE_MOVE_THROTTLE = 200; // pointermove 节流窗口
    let idleTimer = 0;
    let holdUntil = 0;              // 强制可见期的截止时间戳
    let idleLocked = false;         // 指针停在控件上 / 拖拽分割线期间不收起
    let lastRevealStamp = 0;

    const cancelIdle = () => {
        if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = 0;
        }
        stage.classList.remove("is-idle");
    };
    // 排闲置时把延迟推到强制可见期之后：否则「点完视图按钮 → 指针移开控件」
    // 这条路径会用 400ms 的离开延迟把刚触发的 1.5s 强制可见期直接吞掉
    const scheduleIdle = (delay) => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
            idleTimer = 0;
            if (!idleLocked) stage.classList.add("is-idle");
        }, Math.max(delay, holdUntil - Date.now()));
    };
    /** 唤回控件；hold > 0 时开启强制可见期（用于刚刚发生的动作）。 */
    const revealControls = (hold = 0) => {
        if (hold > 0) holdUntil = Date.now() + hold;
        cancelIdle();
        scheduleIdle(IDLE_STILL_DELAY);
    };
    /** 锁定 / 解锁闲置：悬停在控件上或拖拽期间收起会把按钮从指针下抽走。 */
    const lockIdle = (locked) => {
        idleLocked = locked;
        if (locked) cancelIdle();
        else scheduleIdle(IDLE_LEAVE_DELAY);
    };
    stage.addEventListener("pointerenter", () => revealControls(), { signal });
    // 闲置期控件是 pointer-events:none，指针移进它原来的矩形不会补发 pointerenter，
    // 会陷入「唤回 → 1.8s 后又被收起 → 按钮点不到」的循环（重复点同一个视图按钮、
    // 指针几乎不动时最容易踩到）。唤回是同步移掉 is-idle 的，所以这里 elementFromPoint
    // 拿到的是恢复命中后的结果，可以据此补一次锁定。
    const isOverControl = (x, y) => {
        const el = document.elementFromPoint(x, y);
        return Boolean(el && bottomBar.contains(el));
    };
    stage.addEventListener("pointermove", (event) => {
        if (idleLocked) return;
        // pointermove 可达 60Hz，不节流会持续重建定时器
        if (event.timeStamp - lastRevealStamp < IDLE_MOVE_THROTTLE) return;
        lastRevealStamp = event.timeStamp;
        revealControls();
        if (isOverControl(event.clientX, event.clientY)) lockIdle(true);
    }, { signal });
    stage.addEventListener("pointerleave", () => {
        if (!idleLocked) scheduleIdle(IDLE_LEAVE_DELAY);
        // 指针离开图像区，滑动标签立即淡出（不必等计时器）
        hideLabels();
    }, { signal });
    // 指针停在控件上时收起会同时抽掉命中区（idle 会关 pointer-events），必须先锁住
    bottomBar.addEventListener("pointerenter", () => lockIdle(true), { signal });
    bottomBar.addEventListener("pointerleave", () => lockIdle(false), { signal });

    node.properties ??= {};
    // 重建节点时先用上次落盘的载荷垫底，图片文件夹还在 temp 里就直接显示
    let payload = storedComparePayload(node) ?? { a: null, b: null };
    let swapped = Boolean(node.properties.wosai_compare_swapped);
    const state = {
        aspectRatio: 16 / 9,
        normalizeSizeOnLoad: false,
        // 单幅视图下的节点宽度基准：左右并排在此基础上翻倍
        baseWidth: 0,
        // 最近一次由本控件落到 node.size 上的宽度，用来区分「我们改的」和
        // 「用户拖出来的」——后者要按当前视图折回基准，否则来回切换会逐级翻倍
        appliedWidth: 0,
        // 视图模式即实际布局：三种模式各自对应一套 CSS 切分，不存在「运行时解析」
        viewMode: normalizeViewMode(node.properties.wosai_compare_view),
    };

    const applyLayout = () => {
        // 视图类名挂在 stage 上（与 is-dragging / is-swapping / is-switching 一致），
        // CSS 里的面板切分、分隔缝全部以 .wosai-image-compare-stage.is-view-* 选择
        stage.classList.toggle("is-view-slide", state.viewMode === "slide");
        stage.classList.toggle("is-view-side", state.viewMode === "side");
        stage.classList.toggle("is-view-stack", state.viewMode === "stack");
        for (const [mode, button] of viewButtons) {
            const active = mode === state.viewMode;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        }
        // 只有滑动视图存在分割线；其余视图把隐藏滑块移出 tab 序列，避免键盘
        // 焦点落到一个已失效、而且看不见的控件上
        const splittable = state.viewMode === COMPARE_VIEW_DEFAULT;
        slider.disabled = !splittable;
        slider.tabIndex = splittable ? 0 : -1;
        // 切换视图后旧视图的瞬时交互态失效：标签只属于滑动视图、缩放只属于左右并排
        if (state.viewMode !== COMPARE_VIEW_DEFAULT) hideLabels();
        if (state.viewMode !== "side") resetZoom();
    };

    const applyStageRatio = () => {
        // 双拼视图下舞台比例随视图变化（半幅还原原图比例），滑动视图保持原图比例
        stage.style.setProperty(
            "--wosai-compare-ratio",
            `${stageAspectRatio(state.viewMode, state.aspectRatio)} / 1`,
        );
    };

    // 把「当前节点宽度」按当前视图折回单幅基准宽度。左右视图的宽度是基准的
    // 两倍，不折回就改视图，来回切换会逐级翻倍（slide → side → slide → …）。
    const syncBaseWidth = () => {
        const currentWidth = Number(node.size?.[0]) || 0;
        if (currentWidth > 0) {
            state.baseWidth = state.viewMode === "side" ? currentWidth / 2 : currentWidth;
        }
        state.appliedWidth = currentWidth;
    };

    // 把节点尺寸重算到「当前视图 + 当前比例」所需的大小。
    // node.size 是持久化值，ComfyUI 不会因为 DOM widget 的高度契约变了就自动
    // 调整节点：切换视图改变的是舞台宽高比（左右 ×2 → 变矮、上下 ÷2 → 变高），
    // 不重算就会出现「图像区被压扁」或「节点下方留一大块空白」。
    // 宽度：单幅视图沿用基准宽度，左右并排把它翻倍（用户拖出来的宽度是有意的，
    // 只在切换视图时按基准重新展开，不覆盖手动调整的结果）。
    // clampMinHeight：只有「首次载入」才夹到 --ws-compare-node-min-height。
    // 切换视图时不夹——左右并排的舞台本来就矮，夹到初始最小高度会在图像区
    // 下方留出一块空白，看起来就像「没跟着模式调整」。
    const fitNodeToStage = ({ clampMinHeight = false } = {}) => {
        const currentWidth = Number(node.size?.[0]) || 0;
        // 基准宽度 = 单幅视图下的节点宽度。用户手动拖过宽度（与我们上次落下去
        // 的值不一致）时要按**当前**视图折回单幅基准：左右视图的宽度是基准的
        // 两倍，不折回就切，来回切换会逐级翻倍（slide → side → slide → side …）。
        if (!state.baseWidth
            || (state.appliedWidth && Math.abs(currentWidth - state.appliedWidth) > 1)) {
            syncBaseWidth();
        }
        const nodeMinWidth = getWOSAIVarNum("--ws-media-node-min-width", 420);
        const base = state.baseWidth || currentWidth;
        // 左右并排时每半幅只占节点宽的一半：沿用单幅宽度会把两张图都挤成缩略
        // 图，故该模式下节点宽度翻倍，让每半幅的显示尺寸与滑动视图一致；下限
        // 仍是「两幅最小预览宽」，避免基准本身过窄时半幅小于最小预览宽
        const targetWidth = state.viewMode === "side"
            ? Math.max(
                nodeMinWidth,
                getWOSAIVarNum("--ws-media-preview-min-width", 240) * 2,
                base * 2,
            )
            : Math.max(nodeMinWidth, base);
        state.appliedWidth = targetWidth;
        // 宽度变了必须先落下去：DOM widget 的高度契约读的是 stage 实测宽度，
        // 同一帧里取到的还是旧宽度，据此算出的高度会差一截。故分两步。
        if (targetWidth !== currentWidth) {
            node.setSize?.([targetWidth, Number(node.size?.[1]) || 0]);
        }
        const applyHeight = () => {
            // 节点可能在这一帧之间被删除，回调里必须再确认一次
            if (!root.isConnected) return;
            const computed = node.computeSize?.();
            // 算不出内容高度时保持原高度，绝不把节点压成 0
            const next = Number(computed?.[1]) || Number(node.size?.[1]) || 0;
            const minHeight = clampMinHeight
                ? getWOSAIVarNum("--ws-compare-node-min-height", 280)
                : 0;
            node.setSize?.([targetWidth, Math.max(minHeight, next)]);
            node.setDirtyCanvas?.(true, true);
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(applyHeight);
        else applyHeight();
    };

    const commitLayout = (ratio) => {
        const numeric = Number(ratio);
        const next = Number.isFinite(numeric) && numeric > 0 ? numeric : state.aspectRatio;
        const changed = Math.abs(state.aspectRatio - next) > 0.001;
        state.aspectRatio = next;
        applyLayout();
        applyStageRatio();
        if (state.normalizeSizeOnLoad) {
            state.normalizeSizeOnLoad = false;
            fitNodeToStage({ clampMinHeight: true });
        } else if (changed) {
            markChanged(node);
        }
    };

    const updateAspectRatio = () => {
        const baseRatio = first.naturalWidth && first.naturalHeight
            ? first.naturalWidth / first.naturalHeight
            : 0;
        const topRatio = second.naturalWidth && second.naturalHeight
            ? second.naturalWidth / second.naturalHeight
            : 0;
        commitLayout(baseRatio || topRatio || state.aspectRatio);
    };

    const updateSplit = () => {
        const value = normalizeSplitPercent(slider.value);
        // 上层从分割线起向右侧裁剪出来，底层铺满、留在左侧：
        // 分割线越靠左 → 上层（A）露出越多，画面偏 A；越靠右 → 底层（B）露出越多，
        // 画面偏 B。拖动方向与画面呈现的图一致（拖到左端整张 A、右端整张 B）。
        // 双拼视图不裁剪图层：底层直接占左/上半幅，分割位置只对滑动视图有意义
        secondWrap.style.clipPath = state.viewMode === COMPARE_VIEW_DEFAULT
            ? `inset(0 0 0 ${value}%)`
            : "none";
        line.style.left = `${value}%`;
        // 写在 root 上：分割线与拖拽热区读同一个百分比，保证严格共线
        root.style.setProperty("--wosai-compare-split", `${value}%`);
        syncLabelEdges(value);
    };
    const renderImages = () => {
        const display = compareDisplayPair(payload, swapped);
        // 底层铺满 ⇒ 它占据分割线左侧；上层只保留分割线右侧。要让「拖到左端是 A、
        // 拖到右端是 B」，底层必须放 B、上层放 A（与字面直觉相反，勿照字面调换）
        const firstUrl = imageUrl(display.b);
        const secondUrl = imageUrl(display.a);
        if (firstUrl) first.src = firstUrl;
        else first.removeAttribute("src");
        if (secondUrl) second.src = secondUrl;
        else second.removeAttribute("src");
        root.classList.toggle("has-first", Boolean(display.b));
        root.classList.toggle("has-second", Boolean(display.a));
        swap.disabled = !(payload.a && payload.b);
        swap.classList.toggle("is-active", swapped);
        swap.setAttribute("aria-pressed", String(swapped));
        // 两侧都在 ⇒ 无提示；两侧都缺 ⇒ 舞台整体收起（紧凑态），提示也无处可放
        empty.hidden = !hasCompareMedia(payload) || Boolean(payload.a && payload.b);
        // 载荷尺寸可以先于图片解码给出宽高比，避免首帧先按 16:9 兜底再跳一次
        const sourceRatio = mediaSourceRatio(display.a) || mediaSourceRatio(display.b);
        if (sourceRatio > 0) commitLayout(sourceRatio);
        // 换图 / 交换都会改变画面构图：复位缩放，重算标签文案与身份
        resetZoom();
        refreshLabelText();
        if (!labelsEligible()) hideLabels();
        // 换图是「刚发生的动作」：控件先露出来，让新图的尺寸与当前视图状态可见
        revealControls(IDLE_REVEAL_HOLD);
    };

    // ── 滑动标签（A / B）────────────────────────────────────────
    // 只在滑动视图、两侧都有图、且这次移动真的改变了分割位置时出现；停下 /
    // 离开 / 切视图即淡出。标签按「当前显示的是哪张图」命名，交换 A/B 后跟随
    // 对调（不是固定左 A 右 B 的位置名），避免标签与画面内容错位。
    const LABEL_HOLD_MS = 700;
    const LABEL_KEY_HOLD_MS = 900;
    const LABEL_DRAG_TAIL_MS = 400;
    let labelTimer = 0;
    let labelWidths = { left: 0, right: 0 };

    const labelsEligible = () => state.viewMode === COMPARE_VIEW_DEFAULT
        && Boolean(payload.a && payload.b);
    const stopLabelTimer = () => {
        if (labelTimer) clearTimeout(labelTimer);
        labelTimer = 0;
    };
    const hideLabels = () => {
        stopLabelTimer();
        stage.classList.remove("is-labeling");
    };
    /** 按当前 split 与舞台宽度隐藏会被边缘裁掉的标签（0% / 100% 端点） */
    const syncLabelEdges = (value) => {
        const width = stage.clientWidth || 0;
        const gap = getWOSAIVarNum("--ws-compare-label-gap", 6);
        const x = (value / 100) * width;
        const leftOut = width > 0 && labelWidths.left > 0 && x < labelWidths.left + gap;
        const rightOut = width > 0 && labelWidths.right > 0 && width - x < labelWidths.right + gap;
        labelLeft.classList.toggle("is-out", leftOut);
        labelRight.classList.toggle("is-out", rightOut);
    };
    const showLabels = (hold = LABEL_HOLD_MS) => {
        if (!labelsEligible()) return;
        // 标签用 opacity 隐藏、始终保有布局：宽度只在文本/图层变化后重测一次
        if ((labelWidths.left <= 0 || labelWidths.right <= 0) && stage.clientWidth > 0) {
            labelWidths = {
                left: labelLeft.offsetWidth || 0,
                right: labelRight.offsetWidth || 0,
            };
        }
        stage.classList.add("is-labeling");
        syncLabelEdges(normalizeSplitPercent(slider.value));
        stopLabelTimer();
        labelTimer = setTimeout(() => {
            labelTimer = 0;
            // 拖拽期间保持常显，等松手由 endSplitDrag 再排尾段淡出
            if (stage.classList.contains("is-dragging")) return;
            stage.classList.remove("is-labeling");
        }, hold);
    };
    const refreshLabelText = () => {
        const aText = t("nodes.imageCompare.sideA", "A");
        const bText = t("nodes.imageCompare.sideB", "B");
        // 未交换：底层（分割线左侧）是图片 B、上层（右侧）是图片 A —— 由现有图层
        // 分配推导（见 renderImages），勿照「左 A 右 B」字面直觉写；交换后两标签对调
        labelLeft.textContent = swapped ? aText : bText;
        labelRight.textContent = swapped ? bText : aText;
        labelWidths = { left: 0, right: 0 };
        const resetText = t("nodes.imageCompare.resetZoom", "Reset zoom");
        zoomBadge.title = resetText;
        zoomBadge.setAttribute("aria-label", resetText);
        if (zoomScale > 1) zoomBadge.textContent = `${zoomScale.toFixed(1)}×`;
    };

    // ── 双栏同步滚轮缩放（side 视图）─────────────────────────────
    // 两栏共用倍率 + 归一化视图中心（换算见 media-preview.js 的 zoom* 纯函数）：
    // 同一内容点永远落在各自面板中心，所以左右始终看到同一处细节（比例不同的
    // 两图按各自内容坐标对齐，而不是按面板像素对齐）。
    // 拦截边界：仅 side 视图且双图齐备、无修饰键时才接管滚轮；k = 1 继续下滚
    // 以及 Ctrl/Meta/Shift + 滚轮一律放行，交回画布的滚轮转发（画布缩放不被锁死）。
    let zoomScale = 1;
    let zoomCenterX = 0.5;
    let zoomCenterY = 0.5;
    let panDrag = null;

    const zoomEligible = () => state.viewMode === "side"
        && Boolean(payload.a && payload.b);
    const paneAspect = (img, media) => {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            return img.naturalWidth / img.naturalHeight;
        }
        return mediaSourceRatio(media) || 1;
    };
    const paneRects = () => {
        const width = secondWrap.clientWidth || 0;
        const height = secondWrap.clientHeight || 0;
        const display = compareDisplayPair(payload, swapped);
        return {
            width,
            height,
            // 上层 second = 当前显示的 a（左右并排在左半）；底层 first = 当前显示的 b
            top: containRect(paneAspect(second, display.a), width, height),
            base: containRect(paneAspect(first, display.b), width, height),
        };
    };
    const zoomMaxScale = (geo) => {
        // 上限还受原图 1:1 像素约束：继续放大只会变糊，两栏取更小的那个
        let cap = COMPARE_ZOOM_MAX;
        for (const [img, rect] of [[second, geo.top], [first, geo.base]]) {
            const natural = img.naturalWidth || 0;
            if (natural > 0 && rect.w > 0) cap = Math.min(cap, natural / rect.w);
        }
        return Math.max(1, cap);
    };
    const clearZoomStyles = () => {
        second.style.removeProperty("transform");
        first.style.removeProperty("transform");
        stage.classList.remove("is-zoomed", "is-panning");
        zoomBadge.textContent = "";
    };
    const resetZoom = () => {
        zoomScale = 1;
        zoomCenterX = 0.5;
        zoomCenterY = 0.5;
        panDrag = null;
        clearZoomStyles();
    };
    const applyZoom = () => {
        if (!zoomEligible() || zoomScale <= 1) {
            resetZoom();
            return;
        }
        const geo = paneRects();
        if (geo.width <= 0 || geo.height <= 0) return;
        const k = zoomScale;
        const bx = zoomCenterBounds([
            { span: geo.top.w * k, view: geo.width },
            { span: geo.base.w * k, view: geo.width },
        ]);
        const by = zoomCenterBounds([
            { span: geo.top.h * k, view: geo.height },
            { span: geo.base.h * k, view: geo.height },
        ]);
        zoomCenterX = Math.min(bx[1], Math.max(bx[0], zoomCenterX));
        zoomCenterY = Math.min(by[1], Math.max(by[0], zoomCenterY));
        const round = (value) => Math.round(value * 100) / 100;
        for (const [img, rect] of [[second, geo.top], [first, geo.base]]) {
            const offset = zoomImageOffset({
                scale: k,
                centerX: zoomCenterX,
                centerY: zoomCenterY,
                rect,
                viewWidth: geo.width,
                viewHeight: geo.height,
            });
            img.style.transform = `translate(${round(offset.x)}px, ${round(offset.y)}px) scale(${round(k)})`;
        }
        stage.classList.add("is-zoomed");
        zoomBadge.textContent = `${k.toFixed(1)}×`;
    };
    const paneUnderPointer = (event) => {
        const display = compareDisplayPair(payload, swapped);
        const candidates = [
            { pane: secondWrap, img: second, media: display.a },
            { pane: basePane, img: first, media: display.b },
        ];
        let hit = candidates[0];
        for (const candidate of candidates) {
            const box = candidate.pane.getBoundingClientRect();
            if (event.clientX >= box.left && event.clientX <= box.right
                && event.clientY >= box.top && event.clientY <= box.bottom) {
                hit = candidate;
                break;
            }
        }
        const box = hit.pane.getBoundingClientRect();
        return {
            localX: event.clientX - box.left,
            localY: event.clientY - box.top,
            width: box.width,
            height: box.height,
            rect: containRect(paneAspect(hit.img, hit.media), box.width, box.height),
        };
    };
    const onStageWheel = (event) => {
        if (!zoomEligible()) return;
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (bottomBar.contains(event.target) || zoomBadge.contains(event.target)) return;
        // 未放大且继续向下滚 = 想拉远画布：放行给画布的滚轮转发
        if (zoomScale <= 1 && event.deltaY >= 0) return;
        event.preventDefault();
        event.stopPropagation();
        const geo = paneRects();
        if (geo.width <= 0 || geo.height <= 0) return;
        const next = zoomScaleStep(zoomScale, event.deltaY, zoomMaxScale(geo));
        // 已到上限 / 已到 1× 的临界：仍然吞掉这次滚轮，避免「图片到顶后画布突然开始缩放」
        if (next === zoomScale) return;
        const hit = paneUnderPointer(event);
        const ratio = next / zoomScale;
        // 光标下的内容点保持不动：按光标所在栏的内容坐标系更新共享中心
        zoomCenterX = zoomNextCenter(
            zoomCenterX,
            hit.localX - hit.width / 2,
            hit.rect.w * zoomScale,
            ratio,
        );
        zoomCenterY = zoomNextCenter(
            zoomCenterY,
            hit.localY - hit.height / 2,
            hit.rect.h * zoomScale,
            ratio,
        );
        zoomScale = next;
        if (zoomScale <= 1) {
            resetZoom();
            return;
        }
        applyZoom();
    };
    const startPan = (event) => {
        const hit = paneUnderPointer(event);
        panDrag = {
            lastX: event.clientX,
            lastY: event.clientY,
            // 屏幕位移 → 归一化中心的换算率：取起始栏当前显示的内容尺寸
            spanX: Math.max(1, hit.rect.w * zoomScale),
            spanY: Math.max(1, hit.rect.h * zoomScale),
        };
        try {
            stage.setPointerCapture?.(event.pointerId);
        } catch (_) {
            // 合成事件没有真实活动指针：捕获失败不影响平移状态机
        }
        stage.classList.add("is-panning");
        event.preventDefault();
    };
    const endPan = () => {
        if (!panDrag) return;
        panDrag = null;
        stage.classList.remove("is-panning");
    };
    stage.addEventListener("wheel", onStageWheel, { passive: false, signal });
    zoomBadge.addEventListener("pointerdown", (event) => event.stopPropagation(), { signal });
    zoomBadge.addEventListener("click", () => resetZoom(), { signal });
    stage.addEventListener("dblclick", (event) => {
        if (!zoomEligible() || zoomScale <= 1) return;
        if (bottomBar.contains(event.target) || zoomBadge.contains(event.target)) return;
        event.preventDefault();
        resetZoom();
    }, { signal });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape" && zoomScale > 1) resetZoom();
    }, { signal });
    const zoomObserver = typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            if (zoomScale > 1) applyZoom();
        })
        : null;
    zoomObserver?.observe(stage);

    // ── 上游直读：不执行也能出图 ────────────────────────────────────
    // ComfyUI 前端把「每个节点最近一次产出」缓存在 app.nodeOutputs 上，LoadImage
    // 换图、预览节点跑完都会写入。连线接入图像 A / B 时直接读这份缓存，用户就不必
    // 为了看一眼对比再跑一遍工作流；缓存里没有（上游是纯计算节点、或本次会话还没
    // 跑过）时才回落到「执行后由后端载荷提供」的既有路径。
    const INPUT_SLOTS = ["image_a", "image_b"];

    const inputSlotIndex = (name) => node.inputs?.findIndex(
        (slot) => (slot?._wosaiOrigName || slot?.name) === name,
    ) ?? -1;

    const upstreamNodeOf = (name) => {
        const index = inputSlotIndex(name);
        if (index < 0) return null;
        try {
            const resolved = node.getInputNode?.(index);
            if (resolved) return resolved;
        } catch (_) {
            // 链接刚被删除、或指向已不存在的节点：继续走下面的手工解析
        }
        // getInputNode 在部分前端版本上不认「input.link 存的是链接对象」这种新形态，
        // 这里补一条：对象索引与 Map 两种链接容器都试
        const linkRef = node.inputs?.[index]?.link;
        if (linkRef == null) return null;
        const links = node.graph?.links;
        const link = typeof linkRef === "object"
            ? linkRef
            : (links?.get?.(linkRef) ?? links?.[linkRef]);
        const originId = link?.origin_id ?? link?.originId;
        if (originId == null) return null;
        return node.graph?.getNodeById?.(originId) ?? null;
    };

    const mediaFromOutputCache = (nodeId) => {
        const outputs = app.nodeOutputs;
        if (!outputs) return null;
        for (const key of nodeOutputLocatorKeys(nodeId, app.graph?.rootGraph?.id)) {
            const media = mediaFromNodeOutput(outputs[key]);
            if (media) return media;
        }
        return null;
    };

    const upstreamMedia = (upstream) => {
        const cached = mediaFromOutputCache(upstream.id);
        if (cached) return cached;
        // 缓存键改名、或上游只画了预览而没写缓存时的兜底：节点自己的预览元素。
        // 两种渲染模式都会把最近一次产出挂到 imgs 上，src 就是可直接引用的 URL。
        const preview = upstream.imgs?.[0];
        const url = typeof preview === "string" ? preview : preview?.src;
        if (url) return { kind: "image", url };
        return mediaFromNodeOutput(upstream);
    };

    /** 本节点某输入链接的 origin 输出（节点 id + 输出槽）。 */
    const inputOriginOf = (name) => {
        const index = inputSlotIndex(name);
        if (index < 0) return null;
        const linkRef = node.inputs?.[index]?.link;
        if (linkRef == null) return null;
        const links = node.graph?.links;
        const link = typeof linkRef === "object"
            ? linkRef
            : (links?.get?.(linkRef) ?? links?.[linkRef]);
        if (!link) return null;
        return { id: String(link.origin_id ?? ""), slot: Number(link.origin_slot ?? 0) };
    };

    // 纯计算上游（VAE 解码、缩放等）不写前端缓存，直读必然落空；但同源下游的
    // 保存 / 预览节点往往已把同一份图像落盘。沿链接向下找第一个带缓存的兄弟
    // 节点借用它——这是张量上游在不执行本节点的前提下唯一的现成图源。
    const siblingMedia = (name) => {
        const origin = inputOriginOf(name);
        if (!origin || origin.id === "") return null;
        const links = node.graph?.links;
        // 本节点不是「同源兄弟」：它新增的 images(IMAGE) 输出接到 SaveImage 后，
        // 不过滤就会从输入 origin 穿过本节点借到 SaveImage 的缓存——那份图只是
        // A 的透传，却会同时落到 A/B 两侧，表现为接上线画面立刻「破图」。
        for (const targetId of collectDownstreamTargets(
            links, origin.id, origin.slot, 4, [node.id],
        )) {
            const media = mediaFromOutputCache(targetId);
            if (media) return media;
        }
        return null;
    };

    // 本节点自己最近一次执行的载荷（ui.wosai_compare）：undo/redo、工作流切换、
    // 任务恢复都会把 nodeOutputs 原样回填，但 onExecuted 不会重放——两侧直读都
    // 落空时拿它兜底，避免这些场景下张量上游的预览凭空消失。
    const ownComparePayload = () => {
        const outputs = app.nodeOutputs;
        if (!outputs) return null;
        for (const key of nodeOutputLocatorKeys(node.id, app.graph?.rootGraph?.id)) {
            const entry = outputs[key];
            const payload = Array.isArray(entry?.wosai_compare) ? entry.wosai_compare[0] : null;
            if (payload && (payload.a || payload.b)) {
                return { a: payload.a ?? null, b: payload.b ?? null };
            }
        }
        return null;
    };

    // 探针只为拿像素尺寸：节点高度要靠「舞台宽高比」换算，而前端缓存里只有文件名。
    // URL 与随后的渲染完全一致（载荷自带 url），浏览器因此只请求一次。
    const probeSize = (url) => new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve({ width: probe.naturalWidth, height: probe.naturalHeight });
        probe.onerror = () => resolve(null);
        probe.src = url;
    });

    const resolveSide = async (name) => {
        const upstream = upstreamNodeOf(name);
        // 先读上游自身缓存，落空再找同源兄弟（张量上游没有自己的缓存可读）
        const media = (upstream ? upstreamMedia(upstream) : null) ?? siblingMedia(name);
        if (!media) return null;
        const url = imageUrl(media);
        const size = await probeSize(url);
        return size ? { ...media, url, ...size } : { ...media, url };
    };

    // 每次解析都带一张号牌：连线可能被连续改动，只有最后一次的结果可以落地
    let upstreamToken = 0;

    // 刚打开工作流时上游的预览图（LoadImage 的 imgs）要等一帧才挂上，此刻直读必然
    // 落空。按固定间隔重试几次，避免「打开工作流得手动点一下才出图」；次数有限，
    // 上游是纯计算节点且从未执行时不会无限重试。
    const UPSTREAM_RETRY_DELAYS = [160, 400];
    const hasLinkedInput = () => INPUT_SLOTS.some((name) => {
        const index = inputSlotIndex(name);
        const link = index < 0 ? null : node.inputs?.[index]?.link;
        return link != null;
    });

    const refreshFromUpstream = async () => {
        const token = ++upstreamToken;
        for (let attempt = 0; ; attempt += 1) {
            const resolved = await Promise.all(INPUT_SLOTS.map(resolveSide));
            // 解析期间节点可能已被删除（清理回调会摘掉 root 引用），或者工作流又跑了一轮。
            // 这里只判「本节点仍然活着」：切标签时 DOM 可能还没挂回文档，此时把图写进
            // root 仍然有效——重新挂载后就能看到，不能因为 isConnected 丢掉这次刷新。
            if (token !== upstreamToken || node.__wosaiCompareRoot !== root) return;
            let next = { a: resolved[0] ?? payload.a, b: resolved[1] ?? payload.b };
            // 自身载荷逐侧补空位：直读/兄弟已命中的侧不动（那是更新的数据），
            // 空位才从本节点上次执行的载荷里补
            const own = ownComparePayload();
            if (own) next = { a: next.a ?? own.a, b: next.b ?? own.b };
            if (hasCompareMedia(next)) {
                // 只认「换了一张图」这一个变化：同一张图重复解析（拖线抖动、重复触发的
                // 执行事件）不该反复重排尺寸
                const unchanged = (next.a?.url ?? "") === (payload.a?.url ?? "")
                    && (next.b?.url ?? "") === (payload.b?.url ?? "");
                if (unchanged) return;
                payload = next;
                rememberComparePayload(node, payload);
                // 与执行路径同源：图换了就把节点尺寸归一（含紧凑态第一次展开）
                state.normalizeSizeOnLoad = true;
                renderImages();
                return;
            }
            if (attempt >= UPSTREAM_RETRY_DELAYS.length || !hasLinkedInput()) return;
            await new Promise((resolve) => setTimeout(resolve, UPSTREAM_RETRY_DELAYS[attempt]));
            if (token !== upstreamToken) return;
        }
    };

    /** 执行事件里的节点标识可能是定位符（`~root:4`），统一取最后一段再比对。 */
    const plainNodeId = (value) => {
        const text = String(value ?? "");
        const cut = text.lastIndexOf(":");
        return cut === -1 ? text : text.slice(cut + 1);
    };
    // 只跑了上游那一支（局部执行）时本节点不会被执行，后端载荷也就不会更新；
    // 订阅执行事件就能让预览跟着上游一起刷新，这才叫「实时预览」。
    // 直上游与同源兄弟（保存 / 预览节点）执行都会更新同一份缓存，都要跟进。
    const onUpstreamExecuted = (message) => {
        const executed = plainNodeId(message?.display_node ?? message?.node);
        if (!executed || executed === String(node.id)) return;
        const hit = INPUT_SLOTS.some((name) => {
            if (String(upstreamNodeOf(name)?.id ?? "") === executed) return true;
            const origin = inputOriginOf(name);
            if (!origin || origin.id === "") return false;
            const links = node.graph?.links;
            return collectDownstreamTargets(links, origin.id, origin.slot).includes(executed);
        });
        if (hit) refreshFromUpstream();
    };
    api.addEventListener("executed", onUpstreamExecuted);
    // 键盘方向键改分割位置时也要亮出标签（指针不在图上的路径）
    slider.addEventListener("input", () => {
        updateSplit();
        showLabels(LABEL_KEY_HOLD_MS);
    }, { signal });
    // 交换按钮与视图按钮都浮在图像区上，需拦住 pointerdown，
    // 否则会被 stage 当成分割线拖拽的起点
    swap.addEventListener("pointerdown", (event) => event.stopPropagation(), { signal });
    swap.addEventListener("click", () => {
        if (swap.disabled) return;
        stage.classList.add("is-swapping");
        swapped = !swapped;
        node.properties.wosai_compare_swapped = swapped;
        renderImages();
        requestAnimationFrame(() => stage.classList.remove("is-swapping"));
        markChanged(node);
    }, { signal });
    const setView = (mode) => {
        const next = normalizeViewMode(mode);
        if (next === state.viewMode) return;
        // 先按**旧**视图把当前宽度折回单幅基准，再改视图：左右视图的宽度是
        // 基准的两倍，顺序反了就会拿双幅宽度当单幅基准，切回去节点不会收窄
        syncBaseWidth();
        state.viewMode = next;
        node.properties.wosai_compare_view = next;
        stage.classList.add("is-switching");
        commitLayout(state.aspectRatio);
        updateSplit();
        // 视图换了 ⇒ 舞台宽高比换了 ⇒ 节点高度必须跟着重算，否则节点尺寸
        // 还停在上一个视图的大小上（左右视图会留出空白、上下视图会被压扁）
        fitNodeToStage();
        markChanged(node);
        // 键盘触发时指针不在控件上，这里补上强制可见期，保证切换结果可被确认
        revealControls(IDLE_REVEAL_HOLD);
        requestAnimationFrame(() => stage.classList.remove("is-switching"));
    };
    for (const [mode, button] of viewButtons) {
        button.addEventListener("pointerdown", (event) => event.stopPropagation(), { signal });
        button.addEventListener("click", () => setView(mode), { signal });
    }
    first.addEventListener("load", updateAspectRatio, { signal });
    second.addEventListener("load", updateAspectRatio, { signal });
    const setSplitFromPointer = (event) => {
        const rect = stage.getBoundingClientRect();
        const value = Math.max(0, Math.min(100, ((event.clientX - rect.left) / rect.width) * 100));
        const changed = Math.abs(value - (Number(slider.value) || 0)) > 0.5;
        slider.value = String(value);
        updateSplit();
        // 只有真的滑动了才弹标签：指针在图上随便划过不该反复打断画面
        if (changed) showLabels();
    };
    // 分割拖拽只在滑动视图生效：双拼视图没有分割线，任意拖动都会变成「误触滑块」
    const isSplittable = () => state.viewMode === COMPARE_VIEW_DEFAULT;
    // rgthree 式悬停对比：指针在图像区左右移动即实时移动分割线，无需按下鼠标。
    // 悬停在底部控件（视图 / 交换按钮）上时浮标不跟手，避免误移分割线；触摸设备
    // 没有悬停，按下拖拽路径照常工作（pointerdown 仍会捕获指针并设定初值）。
    stage.addEventListener("pointerdown", (event) => {
        // 放大后的左右并排：按住拖动平移两栏（图像区没有分割线可拖）
        if (state.viewMode === "side" && zoomScale > 1
            && !bottomBar.contains(event.target) && !zoomBadge.contains(event.target)) {
            startPan(event);
            return;
        }
        if (!isSplittable()) return;
        // 拖拽期间锁住闲置：分辨率低时拖到一半控件消失会让人以为操作中断了
        lockIdle(true);
        stage.setPointerCapture?.(event.pointerId);
        stage.classList.add("is-dragging");
        event.preventDefault();
        setSplitFromPointer(event);
    }, { signal });
    stage.addEventListener("pointermove", (event) => {
        if (panDrag) {
            const dx = event.clientX - panDrag.lastX;
            const dy = event.clientY - panDrag.lastY;
            panDrag.lastX = event.clientX;
            panDrag.lastY = event.clientY;
            zoomCenterX -= dx / panDrag.spanX;
            zoomCenterY -= dy / panDrag.spanY;
            applyZoom();
            return;
        }
        if (!isSplittable()) return;
        if (isOverControl(event.clientX, event.clientY)) return;
        setSplitFromPointer(event);
    }, { signal });
    const endSplitDrag = () => {
        stage.classList.remove("is-dragging");
        lockIdle(false);
        // 平移与分割拖拽共用同一组 pointerup 出口
        endPan();
        // 松手后标签再停留一小段，让人看清此刻左右各是哪张图
        if (stage.classList.contains("is-labeling")) showLabels(LABEL_DRAG_TAIL_MS);
    };
    stage.addEventListener("pointerup", endSplitDrag, { signal });
    stage.addEventListener("pointercancel", endSplitDrag, { signal });
    stage.addEventListener("lostpointercapture", endSplitDrag, { signal });
    updateSplit();

    const getWidgetHeight = () => {
        // 紧凑初始态：两侧都没有素材时控件不占高度，节点只剩标题与两行输入端口
        // （对照 rgthree 图像对比节点的初始形态），不再垫一块永远填不满的空白舞台。
        // 一旦有任一侧素材就整块展开，尺寸由下面的宽高比换算接管。
        if (!hasCompareMedia(payload)) return 0;
        const gap = getWOSAIVarNum("--ws-gap-sm", 6);
        // 控件高度 = 上下内边距 + 图像区高度；图像区高度严格等于 宽度 / 舞台宽高比，
        // 所以宽度优先取舞台实测值（首帧未挂载时按节点宽度扣除左右内边距估算）
        // 这里必须与 CSS 的 padding-inline 完全同源（max(gap-sm, 手柄半径)），
        // 否则首帧的估算宽度与实测宽度对不上，高度契约会差出几像素
        const padInline = Math.max(
            gap,
            getWOSAIVarNum("--ws-compare-handle-size", 28) / 2,
        );
        const contentWidth = Math.max(
            getWOSAIVarNum("--ws-media-preview-min-width", 240),
            stage.clientWidth || (Number(node.size?.[0]) || 420) - padInline * 2,
        );
        const ratio = stageAspectRatio(state.viewMode, state.aspectRatio);
        return contentWidth / Math.max(0.1, ratio) + gap * 2;
    };
    addSizedDOMWidget(node, "wosai_compare_ui", "wosai_compare", root, {
        serialize: false,
        hideOnZoom: false,
        getMinHeight: getWidgetHeight,
        getMaxHeight: getWidgetHeight,
        getHeight: getWidgetHeight,
    });
    node.__wosaiCompareRoot = root;
    node.__wosaiCompareSetImages = (nextPayload, normalizeSize = false) => {
        payload = {
            a: nextPayload?.a ?? null,
            b: nextPayload?.b ?? null,
        };
        rememberComparePayload(node, payload);
        state.normalizeSizeOnLoad ||= normalizeSize;
        renderImages();
    };
    node.__wosaiCompareSyncState = () => {
        swapped = Boolean(node.properties?.wosai_compare_swapped);
        state.viewMode = normalizeViewMode(node.properties?.wosai_compare_view);
        // 重建节点时内存载荷是空的：用落盘载荷补回来，否则切标签就是一片空白
        if (!hasCompareMedia(payload)) payload = storedComparePayload(node) ?? payload;
        commitLayout(state.aspectRatio);
        updateSplit();
        renderImages();
    };
    const refreshViewText = () => {
        viewBar.setAttribute("aria-label", t("nodes.imageCompare.views", "Comparison view"));
        for (const [mode, button] of viewButtons) {
            const text = viewText(mode);
            button.title = text;
            button.setAttribute("aria-label", text);
        }
    };
    node.__wosaiCompareRefreshText = () => {
        slider.setAttribute("aria-label", t(
            "nodes.imageCompare.position",
            "Comparison position",
        ));
        const swapText = t("nodes.imageCompare.swap", "Swap A/B");
        swap.title = swapText;
        swap.setAttribute("aria-label", swapText);
        refreshViewText();
        empty.textContent = t(
            "nodes.imageCompare.incomplete",
            "Connect an image to the other side",
        );
        refreshLabelText();
    };
    node.__wosaiCompareRefreshUpstream = () => {
        void refreshFromUpstream();
    };
    node.__wosaiCompareRefreshText();
    applyLayout();
    applyStageRatio();
    renderImages();
    // 紧凑态不能沿用 --ws-compare-node-min-height：那是「有图时」的下限，无图时夹到
    // 280 会在收起的舞台下方撑出一大块空白。有图后由 fitNodeToStage({clampMinHeight})
    // 夹回，两条路径都不会漏。
    const nodeMinHeight = () => (hasCompareMedia(payload)
        ? getWOSAIVarNum("--ws-compare-node-min-height", 280)
        : 0);
    ensureNodeMinSize(
        node,
        getWOSAIVarNum("--ws-media-node-min-width", 420),
        nodeMinHeight,
    );
    compactNodeToContent(
        node,
        getWOSAIVarNum("--ws-media-node-min-width", 420),
        nodeMinHeight,
    );
    cleanups.set(node, () => {
        controller.abort();
        // 定时器不受 AbortController 管辖，节点销毁时必须手动清：
        // 订阅闭包持有 stage / root，不清会阻止整棵子树被回收
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = 0;
        stopLabelTimer();
        zoomObserver?.disconnect();
        // 执行事件监听同理：闭包持有 root，漏摘会让被删掉的节点一直留着
        api.removeEventListener("executed", onUpstreamExecuted);
        root.remove();
        delete node.__wosaiCompareRoot;
        delete node.__wosaiCompareSetImages;
        delete node.__wosaiCompareSyncState;
        delete node.__wosaiCompareRefreshText;
        delete node.__wosaiCompareRefreshUpstream;
    });
}

function patchNodeType(nodeType, nodeData) {
    if (nodeType.prototype[PATCH_KEY]) return;
    const originalCreated = nodeType.prototype.onNodeCreated;
    const originalConfigure = nodeType.prototype.onConfigure;
    const originalExecuted = nodeType.prototype.onExecuted;
    const originalRemoved = nodeType.prototype.onRemoved;
    const originalConnectionsChange = nodeType.prototype.onConnectionsChange;
    const originalAfterGraphConfigured = nodeType.prototype.onAfterGraphConfigured;
    const attach = function () {
        queueMicrotask(() => {
            if (this.__wosaiMediaRemoved) return;
            if (nodeData.name === POINTS_TYPE) createPointsEditor(this);
            if (nodeData.name === COMPARE_TYPE) createImageCompare(this);
            applyNodeInstanceTranslation(this);
        });
    };
    const created = function () {
        const result = originalCreated?.apply(this, arguments);
        attach.call(this);
        return result;
    };
    const configured = function () {
        const result = originalConfigure?.apply(this, arguments);
        attach.call(this);
        if (nodeData.name === POINTS_TYPE) {
            queueMicrotask(() => this.__wosaiPointsSync?.());
        }
        if (nodeData.name === COMPARE_TYPE) {
            queueMicrotask(() => this.__wosaiCompareSyncState?.());
        }
        return result;
    };
    // onConfigure 早于链接建立（LiteGraph 先建节点再连线），此时反查上游必然落空，
    // 所以「打开工作流后自动出图」挂在 onAfterGraphConfigured 上：它在整张图
    // （含全部 link）配置完成后才逐个节点回调。粘贴节点走的也是同一个钩子。
    // ⚠️ DOM 控件在 onConfigure 的 microtask 里才创建，此处同步调用会拿到 undefined
    // 的刷新函数（切标签回来图片就是空的），必须也顺延一拍。
    const afterGraphConfigured = function () {
        const result = originalAfterGraphConfigured?.apply(this, arguments);
        if (nodeData.name === COMPARE_TYPE) {
            queueMicrotask(() => this.__wosaiCompareRefreshUpstream?.());
        }
        return result;
    };
    // 连线变动是「自动加载」的主入口：上游本来就有图时，接上线即出图，无需执行。
    // 只认输入侧：images(IMAGE) 输出接 SaveImage / 从输出端口拔线都与「预览该读哪
    // 一路上游」无关，跟着刷新只会把刚执行好的 A/B 载荷换成下游缓存里的透传图。
    const connectionsChanged = function (type) {
        const result = originalConnectionsChange?.apply(this, arguments);
        const inputType = globalThis.LiteGraph?.INPUT ?? 1;
        if (nodeData.name === COMPARE_TYPE && type === inputType) {
            this.__wosaiCompareRefreshUpstream?.();
        }
        return result;
    };
    const executed = function (message) {
        if (nodeData.name === POINTS_TYPE) {
            const hadNativePreview = clearNativeImagePreview(this);
            const { previews, forwardedMessage } = pointsExecutionPayload(message);
            const result = originalExecuted?.call(this, forwardedMessage);
            clearNativeImagePreview(this);
            this.__wosaiPointsSetPreviews?.(previews, hadNativePreview);
            return result;
        }
        const result = originalExecuted?.apply(this, arguments);
        if (nodeData.name === COMPARE_TYPE) this.__wosaiCompareSetImages?.(message?.wosai_compare?.[0], true);
        return result;
    };
    const removed = function () {
        this.__wosaiMediaRemoved = true;
        cleanups.get(this)?.();
        cleanups.delete(this);
        return originalRemoved?.apply(this, arguments);
    };
    nodeType.prototype.onNodeCreated = created;
    nodeType.prototype.onConfigure = configured;
    nodeType.prototype.onAfterGraphConfigured = afterGraphConfigured;
    nodeType.prototype.onConnectionsChange = connectionsChanged;
    nodeType.prototype.onExecuted = executed;
    nodeType.prototype.onRemoved = removed;
    nodeType.prototype[PATCH_KEY] = {
        originalCreated, originalConfigure, originalExecuted, originalRemoved,
        originalConnectionsChange, originalAfterGraphConfigured,
        created, configured, connectionsChanged, afterGraphConfigured, executed, removed,
    };
    patchedNodeTypes.add(nodeType);
}

app.registerExtension({
    name: "wosai.MediaTools",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== POINTS_TYPE && nodeData.name !== COMPARE_TYPE) return;
        ensureWosaiStyles(MEDIA_STYLES);
        applyNodeDefTranslation(nodeData);
        patchNodeType(nodeType, nodeData);
    },
    setup() {
        ensureWosaiStyles(MEDIA_STYLES);
        offLanguage ??= onLangChange(() => {
            app.graph?._nodes?.forEach((node) => {
                node.__wosaiPointsRefreshText?.();
                node.__wosaiCompareRefreshText?.();
            });
        });
    },
    remove() {
        offLanguage?.();
        offLanguage = null;
        app.graph?._nodes?.forEach((node) => {
            cleanups.get(node)?.();
            cleanups.delete(node);
        });
        for (const nodeType of patchedNodeTypes) {
            const proto = nodeType.prototype;
            const patch = proto[PATCH_KEY];
            if (!patch) continue;
            if (proto.onNodeCreated === patch.created) proto.onNodeCreated = patch.originalCreated;
            if (proto.onConfigure === patch.configured) proto.onConfigure = patch.originalConfigure;
            if (proto.onExecuted === patch.executed) proto.onExecuted = patch.originalExecuted;
            if (proto.onRemoved === patch.removed) proto.onRemoved = patch.originalRemoved;
            delete proto[PATCH_KEY];
        }
        patchedNodeTypes.clear();
    },
});
