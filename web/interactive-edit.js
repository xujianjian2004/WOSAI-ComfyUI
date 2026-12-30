import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import {
    boxFromPoints, clampBox, decodeStrokes, encodeStrokes, pointToNormalized,
} from "./shared/interactive-edit-core.js";

ensureWosaiStyles([
    ["wosai-interactive-edit-css", new URL("./styles/interactive-edit.css?v=1", import.meta.url).href],
]);

const MARGIN = 0.25;
let activeCrop = null;

function widgetOf(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function imageUrlFor(node) {
    const img = node?.imgs?.[0];
    if (img?.src) return img.src;
    const output = app?.nodeOutputs?.[node?.id];
    const first = output?.images?.[0] || output?.gifs?.[0];
    if (!first?.filename) return null;
    const params = new URLSearchParams({
        filename: first.filename,
        subfolder: first.subfolder || "",
        type: first.type || "output",
        channel: "rgb",
    });
    return `/view?${params.toString()}`;
}

function previewUrlFor(payload) {
    const filename = payload?.preview;
    if (!filename) return null;
    const params = new URLSearchParams({
        filename,
        subfolder: "",
        type: "temp",
        channel: "rgb",
    });
    return `/view?${params.toString()}`;
}

function sessionPost(payload) {
    return api.fetchApi("/wosai/interactive_session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
    }).catch((error) => console.warn("[WOSAI] interactive session failed", error));
}

function closeCropDialog() {
    if (!activeCrop) return;
    clearTimeout(activeCrop.heartbeat);
    activeCrop.dialog.remove();
    activeCrop = null;
}

function openCropDialog(event) {
    // ComfyUI 的 api 事件回调既可能是 CustomEvent（detail 里带载荷），
    // 也可能直接传入 detail 对象，两种形态都要兼容。
    const payload = event?.detail ?? event ?? {};
    const { node_id: nodeId, width: sourceW, height: sourceH } = payload;
    if (!nodeId || !sourceW || !sourceH) return;
    closeCropDialog();
    const node = app.graph?.getNodeById?.(Number(nodeId));
    const cropWidget = widgetOf(node, "crop_json");

    const dialog = document.createElement("div");
    dialog.className = "wosai-ie-backdrop";
    const panel = document.createElement("div");
    panel.className = "wosai-ie-panel";
    const header = document.createElement("div");
    header.className = "wosai-ie-header";
    const title = document.createElement("strong");
    title.textContent = `${t("nodes.interactiveEdit.cropTitle", "Crop / Expand")} ${sourceW}×${sourceH}`;
    const cancel = () => {
        sessionPost({ node_id: nodeId, action: "cancel" });
        closeCropDialog();
    };
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", t("nodes.interactiveEdit.cancel", "Cancel"));
    closeBtn.addEventListener("click", cancel);
    header.append(title, closeBtn);

    const canvas = document.createElement("canvas");
    canvas.className = "wosai-ie-canvas";
    const scale = Math.min(1, 480 / Math.max(sourceW, sourceH));
    canvas.width = Math.max(1, Math.round(sourceW * (1 + 2 * MARGIN) * scale));
    canvas.height = Math.max(1, Math.round(sourceH * (1 + 2 * MARGIN) * scale));
    const ctx = canvas.getContext("2d");
    const marginX = canvas.width * MARGIN / (1 + 2 * MARGIN);
    const marginY = canvas.height * MARGIN / (1 + 2 * MARGIN);
    const srcW = canvas.width - 2 * marginX;
    const srcH = canvas.height - 2 * marginY;
    const hint = document.createElement("div");
    hint.className = "wosai-ie-hint";
    hint.textContent = t("nodes.interactiveEdit.cropHint", "Drag to draw a box; outside the frame expands the canvas");

    const actions = document.createElement("div");
    actions.className = "wosai-ie-actions";
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.textContent = t("nodes.interactiveEdit.confirm", "Confirm");
    const actionCancel = document.createElement("button");
    actionCancel.type = "button";
    actionCancel.textContent = t("nodes.interactiveEdit.cancel", "Cancel");
    actionCancel.addEventListener("click", cancel);
    actions.append(confirm, actionCancel);
    panel.append(header, canvas, hint, actions);
    dialog.appendChild(panel);
    document.body.appendChild(dialog);

    let baseImage = null;
    const srcUrl = previewUrlFor(payload) || imageUrlFor(node);
    if (srcUrl) {
        baseImage = new Image();
        baseImage.onload = () => draw();
        baseImage.src = srcUrl;
    }
    let start = null;
    let end = null;
    let box = null;

    const toSource = (e) => {
        const rect = canvas.getBoundingClientRect();
        const px = (e.clientX - rect.left) * canvas.width / Math.max(1, rect.width);
        const py = (e.clientY - rect.top) * canvas.height / Math.max(1, rect.height);
        return {
            x: Math.round((px - marginX) * sourceW / srcW),
            y: Math.round((py - marginY) * sourceH / srcH),
        };
    };

    const draw = () => {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (baseImage?.complete && baseImage.naturalWidth > 0) {
            ctx.drawImage(baseImage, marginX, marginY, srcW, srcH);
        }
        ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--ws-accent").trim() || "";
        ctx.lineWidth = 2;
        ctx.strokeRect(marginX, marginY, srcW, srcH);
        if (box) {
            const bx = marginX + box.x * srcW / sourceW;
            const by = marginY + box.y * srcH / sourceH;
            const bw = box.width * srcW / sourceW;
            const bh = box.height * srcH / sourceH;
            ctx.fillRect(bx, by, bw, bh);
            ctx.strokeRect(bx, by, bw, bh);
        }
    };
    draw();

    canvas.addEventListener("pointerdown", (e) => {
        canvas.setPointerCapture?.(e.pointerId);
        start = toSource(e);
        end = start;
        box = null;
    });
    canvas.addEventListener("pointermove", (e) => {
        if (!start) return;
        end = toSource(e);
        box = clampBox(boxFromPoints(start, end, sourceW, sourceH), sourceW, sourceH);
        draw();
    });
    canvas.addEventListener("pointerup", () => {
        if (start && end) box = clampBox(boxFromPoints(start, end, sourceW, sourceH), sourceW, sourceH);
        start = null;
        draw();
    });

    confirm.addEventListener("click", () => {
        const payload = box || { x: 0, y: 0, width: sourceW, height: sourceH, source_width: sourceW, source_height: sourceH };
        if (cropWidget) cropWidget.value = JSON.stringify(payload);
        sessionPost({ node_id: nodeId, action: "confirm", result: payload });
        closeCropDialog();
    });
    dialog.addEventListener("click", (e) => {
        if (e.target !== dialog) return;
        cancel();
    });

    const pulse = () => {
        if (activeCrop?.dialog !== dialog) return;
        sessionPost({ node_id: nodeId, action: "heartbeat" });
        activeCrop.heartbeat = setTimeout(pulse, 15000);
    };
    activeCrop = { dialog, heartbeat: setTimeout(pulse, 15000) };
}

function setupBrushWidget(node) {
    const strokesWidget = widgetOf(node, "strokes_json");
    const sizeWidget = widgetOf(node, "brush_size");
    hideSerializableWidget(strokesWidget);

    const root = document.createElement("div");
    root.className = "wosai-ie-brush";
    const toolbar = document.createElement("div");
    toolbar.className = "wosai-ie-toolbar";
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.textContent = t("nodes.interactiveEdit.clear", "Clear");
    const sizeLabel = document.createElement("label");
    const sizeInput = document.createElement("input");
    sizeInput.type = "range";
    sizeInput.min = "1";
    sizeInput.max = "256";
    sizeInput.value = String(sizeWidget?.value || 24);
    sizeInput.addEventListener("input", () => {
        if (sizeWidget) sizeWidget.value = Number(sizeInput.value);
    });
    sizeLabel.append(sizeInput);
    toolbar.append(clearBtn, sizeLabel);

    const canvas = document.createElement("canvas");
    canvas.className = "wosai-ie-canvas";
    canvas.width = 512;
    canvas.height = 512;
    const ctx = canvas.getContext("2d");
    const MAX_STROKES = 256;
    const MAX_POINTS = 4096;
    let strokes = decodeStrokes(strokesWidget?.value || []);
    let drawing = false;
    let baseImage = null;
    let baseSrc = "";

    const drawStrokes = () => {
        ctx.strokeStyle = getComputedStyle(canvas).getPropertyValue("--ws-accent").trim() || "";
        ctx.lineWidth = Math.max(1, Number(sizeInput.value));
        ctx.lineCap = "round";
        for (const stroke of strokes) {
            if (stroke.length === 1) {
                ctx.beginPath();
                ctx.arc(stroke[0][0] * canvas.width, stroke[0][1] * canvas.height, ctx.lineWidth / 2, 0, Math.PI * 2);
                ctx.fillStyle = ctx.strokeStyle;
                ctx.fill();
                continue;
            }
            ctx.beginPath();
            stroke.forEach(([nx, ny], index) => {
                const x = nx * canvas.width;
                const y = ny * canvas.height;
                if (index === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            });
            ctx.stroke();
        }
    };

    const redraw = () => {
        // Cache the base image and always paint it *before* the strokes; an
        // asynchronous onload that paints after drawStrokes would cover them.
        const base = imageUrlFor(node);
        if (base !== baseSrc) {
            baseSrc = base || "";
            baseImage = null;
            if (base) {
                const img = new Image();
                img.onload = () => {
                    if (baseSrc !== base) return;
                    baseImage = img;
                    redraw();
                };
                img.onerror = () => {
                    if (baseSrc === base) baseSrc = "";
                };
                img.src = base;
            }
        }
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (baseImage) ctx.drawImage(baseImage, 0, 0, canvas.width, canvas.height);
        drawStrokes();
    };
    const sync = () => {
        if (strokesWidget) strokesWidget.value = encodeStrokes(strokes);
        redraw();
    };
    const toNorm = (e) => {
        const rect = canvas.getBoundingClientRect();
        return pointToNormalized(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
    };
    canvas.addEventListener("pointerdown", (e) => {
        canvas.setPointerCapture?.(e.pointerId);
        if (strokes.length >= MAX_STROKES) return;
        drawing = true;
        strokes.push([toNorm(e)]);
        sync();
    });
    canvas.addEventListener("pointermove", (e) => {
        if (!drawing) return;
        const current = strokes[strokes.length - 1];
        if (current && current.length < MAX_POINTS) current.push(toNorm(e));
        redraw();
    });
    canvas.addEventListener("pointerup", () => {
        drawing = false;
        sync();
    });
    clearBtn.addEventListener("click", () => {
        strokes = [];
        sync();
    });
    root.append(toolbar, canvas);
    addSizedDOMWidget(node, "wosai_brush_ui", "div", root, {
        height: 240,
        getMinHeight: () => 160,
        getMaxHeight: () => 420,
    });
    sync();
    node._wosaiBrush = {
        reload: () => {
            strokes = decodeStrokes(strokesWidget?.value || []);
            redraw();
        },
    };
}

api.addEventListener("wosai_interactive_init", openCropDialog);

app.registerExtension({
    name: "WOSAI.InteractiveEdit",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === "WOSAI_InteractiveCrop") {
            const origCreated = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function () {
                const result = origCreated?.apply(this, arguments);
                hideSerializableWidget(widgetOf(this, "crop_json"));
                return result;
            };
            return;
        }
        if (nodeData.name === "WOSAI_BrushMask") {
            const origCreated = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function () {
                const result = origCreated?.apply(this, arguments);
                setupBrushWidget(this);
                return result;
            };
            const origConfigure = nodeType.prototype.onConfigure;
            nodeType.prototype.onConfigure = function () {
                const result = origConfigure?.apply(this, arguments);
                this._wosaiBrush?.reload();
                return result;
            };
        }
    },
});
