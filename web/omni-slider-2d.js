import { app } from "../../scripts/app.js";
import { t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { padToAxes, quantizeAxis } from "./shared/p3-core.js";

const NODE_TYPE = "WOSAI_OmniSlider2D";
const HIDDEN = ["Xi", "Xf", "Yi", "Yf", "isfloatX", "isfloatY", "config"];

function findWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function defaultConfig() {
    return {
        minX: 0, maxX: 1024, stepX: 1,
        minY: 0, maxY: 1024, stepY: 1,
        snap: true,
    };
}

function parseConfig(raw) {
    const result = defaultConfig();
    try {
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === "object") {
            for (const key of Object.keys(result)) {
                if (parsed[key] !== undefined) result[key] = parsed[key];
            }
        }
    } catch {
        // Keep defaults on malformed workflow payloads.
    }
    for (const axis of ["X", "Y"]) {
        const min = Number(result[`min${axis}`]);
        const max = Number(result[`max${axis}`]);
        if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
            result[`min${axis}`] = 0;
            result[`max${axis}`] = 1024;
        }
        const step = Number(result[`step${axis}`]);
        result[`step${axis}`] = Number.isFinite(step) && step > 0 ? step : 1;
    }
    return result;
}

function setupSlider2D(node) {
    ensureWosaiStyles([
        ["wosai-p3-css", new URL("./styles/p3-tools.css?v=1", import.meta.url).href],
    ]);
    for (const name of HIDDEN) hideSerializableWidget(findWidget(node, name));

    const configWidget = findWidget(node, "config");
    let config = parseConfig(configWidget?.value);

    const root = document.createElement("div");
    root.className = "wosai-s2d";
    const readout = document.createElement("div");
    readout.className = "wosai-s2d-readout";
    const pad = document.createElement("div");
    pad.className = "wosai-s2d-pad";
    const knob = document.createElement("div");
    knob.className = "wosai-s2d-knob";
    pad.appendChild(knob);

    const configRow = document.createElement("div");
    configRow.className = "wosai-s2d-config";
    const fields = {};
    for (const key of ["minX", "maxX", "stepX", "minY", "maxY", "stepY"]) {
        const label = document.createElement("label");
        label.className = "wosai-s2d-field";
        const input = document.createElement("input");
        input.type = "number";
        input.step = "any";
        input.value = String(config[key]);
        input.addEventListener("change", () => {
            const numeric = Number(input.value);
            if (Number.isFinite(numeric)) {
                config[key] = numeric;
                config = parseConfig(config);
                if (configWidget) configWidget.value = JSON.stringify(config);
                render();
            }
        });
        label.append(input);
        configRow.appendChild(label);
        fields[key] = input;
    }
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "wosai-s2d-toggle";
    toggle.textContent = t("nodes.omniSlider2D.settings", "Settings");
    toggle.addEventListener("click", () => {
        root.classList.toggle("is-expanded");
        app.graph?.setDirtyCanvas?.(true, true);
    });

    const render = () => {
        const xWidget = findWidget(node, "Xi");
        const yWidget = findWidget(node, "Yi");
        const xfWidget = findWidget(node, "Xf");
        const yfWidget = findWidget(node, "Yf");
        const floatX = Boolean(findWidget(node, "isfloatX")?.value);
        const floatY = Boolean(findWidget(node, "isfloatY")?.value);
        const x = quantizeAxis(floatX ? xfWidget?.value : xWidget?.value,
            config.minX, config.maxX, config.stepX, config.snap);
        const y = quantizeAxis(floatY ? yfWidget?.value : yWidget?.value,
            config.minY, config.maxY, config.stepY, config.snap);
        if (xWidget) xWidget.value = Math.round(x);
        if (xfWidget) xfWidget.value = x;
        if (yWidget) yWidget.value = Math.round(y);
        if (yfWidget) yfWidget.value = y;
        if (node.outputs?.[0]) node.outputs[0].type = floatX ? "FLOAT" : "INT";
        if (node.outputs?.[1]) node.outputs[1].type = floatY ? "FLOAT" : "INT";
        const nx = (x - config.minX) / Math.max(config.maxX - config.minX, 1);
        const ny = (y - config.minY) / Math.max(config.maxY - config.minY, 1);
        knob.style.left = `${Math.min(Math.max(nx, 0), 1) * 100}%`;
        knob.style.top = `${Math.min(Math.max(ny, 0), 1) * 100}%`;
        readout.textContent = `${t("nodes.omniSlider2D.x", "X")}: ${x} · ${t("nodes.omniSlider2D.y", "Y")}: ${y}`;
        for (const [key, input] of Object.entries(fields)) {
            if (document.activeElement !== input) input.value = String(config[key]);
        }
    };

    const updateFromPointer = (event) => {
        const rect = pad.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = Math.min(Math.max((event.clientX - rect.left) / rect.width, 0), 1);
        const ny = Math.min(Math.max((event.clientY - rect.top) / rect.height, 0), 1);
        const next = padToAxes(nx, ny, config);
        // Write both INT and FLOAT widgets: render() reads whichever one the
        // current isfloatX/isfloatY widget selects, so a FLOAT axis would
        // otherwise stay pinned to its stale value and snap the knob back.
        const xWidget = findWidget(node, "Xi");
        const xfWidget = findWidget(node, "Xf");
        const yWidget = findWidget(node, "Yi");
        const yfWidget = findWidget(node, "Yf");
        if (xWidget) xWidget.value = Math.round(next.x);
        if (xfWidget) xfWidget.value = next.x;
        if (yWidget) yWidget.value = Math.round(next.y);
        if (yfWidget) yfWidget.value = next.y;
        render();
        app.graph?.setDirtyCanvas?.(true, false);
    };

    pad.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
        pad.setPointerCapture?.(event.pointerId);
        updateFromPointer(event);
    });
    pad.addEventListener("pointermove", (event) => {
        if (!pad.hasPointerCapture?.(event.pointerId)) return;
        event.stopPropagation();
        updateFromPointer(event);
    });

    root.append(readout, pad, toggle, configRow);
    addSizedDOMWidget(node, "wosai_s2d_ui", "div", root, {
        height: 160,
        getMinHeight: () => 96,
        getMaxHeight: () => 260,
        getHeight: () => (root.classList.contains("is-expanded") ? 250 : 160),
    });
    node._wosaiSlider2D = {
        syncFromWidget: () => {
            config = parseConfig(configWidget?.value);
            render();
        },
    };
    render();
}

app.registerExtension({
    name: "WOSAI.OmniSlider2D",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            setupSlider2D(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiSlider2D?.syncFromWidget();
            return result;
        };
    },
});
