import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, onLangChange, t } from "./shared/i18n.js";
import {
    addSizedDOMWidget,
    ensureWosaiStyles,
    hideSerializableWidget,
    mountNode2HiddenWidgets,
} from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";

const NODE_TYPE = "WOSAI_BatchSaveImages";
// 这些控件改由面板内的本地化下拉呈现：原生控件隐藏但保留序列化，工作流仍存英文内部值。
const HIDDEN_WIDGETS = [
    "naming_mode",
    "save_format",
    "folder_policy",
    "conflict_policy",
];
const NAMING_OPTIONS = [
    { value: "keep", key: "nodes.batchSave.namingKeep", fallback: "Keep original name" },
    { value: "prefix", key: "nodes.batchSave.namingPrefix", fallback: "Add prefix" },
    { value: "suffix", key: "nodes.batchSave.namingSuffix", fallback: "Add suffix" },
    { value: "seq", key: "nodes.batchSave.namingSeq", fallback: "Original name + number" },
    { value: "stamp", key: "nodes.batchSave.namingStamp", fallback: "Original name + timestamp" },
    { value: "template", key: "nodes.batchSave.namingTemplate", fallback: "Custom template" },
];
const FORMAT_OPTIONS = [
    { value: "keep", key: "nodes.batchSave.formatKeep", fallback: "Keep original format" },
    { value: "PNG" },
    { value: "JPG" },
    { value: "WebP" },
    { value: "BMP" },
    { value: "TIFF" },
    { value: "GIF" },
];
const FOLDER_POLICY_OPTIONS = [
    { value: "fixed", key: "nodes.batchSave.folderFixed", fallback: "Fixed subfolder" },
    { value: "new_seq", key: "nodes.batchSave.folderNewSeq", fallback: "New folder per run (append number)" },
    { value: "timestamp", key: "nodes.batchSave.folderTimestamp", fallback: "New folder per run (timestamp)" },
];
const CONFLICT_POLICY_OPTIONS = [
    { value: "increment", key: "nodes.batchSave.conflictIncrement", fallback: "Add number to duplicates" },
    { value: "overwrite", key: "nodes.batchSave.conflictOverwrite", fallback: "Overwrite existing files" },
];
// 控制控件 -> { 被控控件: 显示条件 }，依据隐藏的原生控件值判断。
const VISIBILITY = {
    naming_mode: {
        filename_prefix: ["prefix"],
        filename_suffix: ["suffix"],
        filename_template: ["template"],
        seq_start: ["seq", "template"],
        seq_digits: ["seq", "template"],
    },
    save_format: { quality: ["JPG", "WebP"] },
};
// 面板固定 4 行本地化下拉；行高与间距跟随 WOSAI 令牌。
const PANEL_HEIGHT = 122;
const PANEL_MIN_HEIGHT = 116;
const PANEL_MAX_HEIGHT = 160;
// 弹出菜单与锚点之间的间距（视口钳制也复用它）。
const MENU_GAP = 8;

const nodes = new Set();
let offLangChange = null;

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setWidgetValue(node, name, value) {
    const widget = getWidget(node, name);
    if (!widget) return;
    widget.value = value;
    widget.callback?.(value);
    app.graph?.setDirtyCanvas?.(true, false);
}

function normalizeSubfolder(value) {
    return String(value ?? "").trim().replace(/\\/g, "/");
}

function setWidgetVisible(widget, visible) {
    if (!widget) return;
    widget.hidden = !visible;
    for (const element of [widget.element, widget.inputEl, widget.labelEl]) {
        if (element?.style) element.style.display = visible ? "" : "none";
    }
}

function syncHiddenStyle(node, hiddenNames) {
    if (typeof document === "undefined" || node?.id == null) return;
    const styleId = `wosai-batch-save-hidden-${node.id}`;
    let style = document.getElementById(styleId);
    if (!hiddenNames.length) {
        style?.remove();
        return;
    }
    if (!style) {
        style = document.createElement("style");
        style.id = styleId;
        document.head.appendChild(style);
    }
    const scope = `[data-node-id="${node.id}"]`;
    const selectors = hiddenNames.flatMap((name) => {
        const escaped = String(name).replace(/(["\\])/g, "\\$1");
        return [
            `${scope} [data-testid="node-widget"]:has([aria-label="${escaped}"])`,
            `${scope} .lg-node-widget:has([aria-label="${escaped}"])`,
            `${scope} .lg-node-widget:has([data-path*="${escaped}"])`,
            `${scope} .lg-node-widget:has(input[name="${escaped}"])`,
        ];
    });
    style.textContent = `${selectors.join(",")} { display:none!important; visibility:hidden!important; height:0!important; min-height:0!important; max-height:0!important; overflow:hidden!important; opacity:0!important; pointer-events:none!important; padding:0!important; margin:0!important; border:none!important; }`;
}

function applyVisibility(node) {
    const hiddenNames = [];
    for (const [controlName, targets] of Object.entries(VISIBILITY)) {
        const control = getWidget(node, controlName);
        if (!control) continue;
        for (const [targetName, allowed] of Object.entries(targets)) {
            const target = getWidget(node, targetName);
            if (!target) continue;
            const visible = allowed.includes(control.value);
            setWidgetVisible(target, visible);
            if (!visible) hiddenNames.push(targetName);
        }
    }
    syncHiddenStyle(node, hiddenNames);
    node.setDirtyCanvas?.(true, false);
}

function normalizeFolderWidget(node) {
    const widget = getWidget(node, "output_subfolder");
    if (!widget || typeof widget.value !== "string") return;
    const normalized = normalizeSubfolder(widget.value);
    if (normalized !== widget.value) widget.value = normalized;
}

function optionLabel(option) {
    return option.key ? t(option.key, option.fallback) : option.value;
}

/**
 * 仿 ComfyUI 原生下拉（◀ 标签 值 ▶）的本地化下拉：
 * 内部值写入隐藏的原生控件，选项文案随语言实时刷新。
 */
function createCombo(node, { widgetName, labelKey, labelFallback, options }) {
    const row = document.createElement("div");
    row.className = "wosai-bs-combo";
    row.setAttribute("role", "combobox");
    row.setAttribute("aria-haspopup", "listbox");

    const createArrow = (key, fallback, glyph, delta) => {
        const arrow = document.createElement("button");
        arrow.type = "button";
        arrow.className = "wosai-bs-arrow";
        arrow.textContent = glyph;
        arrow.dataset.wosaiArrowKey = key;
        arrow.dataset.wosaiArrowFallback = fallback;
        arrow.addEventListener("click", (event) => {
            event.stopPropagation();
            step(delta);
        });
        return arrow;
    };
    const previous = createArrow("nodes.batchSave.previousOption", "Previous option", "◀", -1);
    const next = createArrow("nodes.batchSave.nextOption", "Next option", "▶", 1);

    const label = document.createElement("span");
    label.className = "wosai-bs-label";
    const value = document.createElement("span");
    value.className = "wosai-bs-value";
    row.append(previous, label, value, next);

    let menu = null;
    let abort = null;

    const currentValue = () => String(getWidget(node, widgetName)?.value ?? options[0].value);
    const labelFor = (candidate) => {
        const option = options.find((item) => item.value === candidate);
        return option ? optionLabel(option) : String(candidate);
    };

    function closeMenu() {
        abort?.abort();
        abort = null;
        menu?.remove();
        menu = null;
        row.setAttribute("aria-expanded", "false");
    }

    function sync() {
        label.textContent = t(labelKey, labelFallback);
        value.textContent = labelFor(currentValue());
        for (const arrow of [previous, next]) {
            const text = t(arrow.dataset.wosaiArrowKey, arrow.dataset.wosaiArrowFallback);
            arrow.title = text;
            arrow.setAttribute("aria-label", text);
        }
        row.setAttribute("aria-expanded", menu ? "true" : "false");
    }

    function apply(candidate) {
        if (!options.some((item) => item.value === candidate)) return;
        setWidgetValue(node, widgetName, candidate);
        sync();
        applyVisibility(node);
    }

    function step(delta) {
        const index = options.findIndex((item) => item.value === currentValue());
        const target = Math.min(options.length - 1, Math.max(0, index + delta));
        apply(options[target].value);
    }

    function openMenu() {
        closeMenu();
        menu = document.createElement("div");
        menu.className = "wosai-bs-menu";
        menu.setAttribute("role", "listbox");
        menu.addEventListener("wheel", (event) => event.stopPropagation(), { passive: true });
        for (const option of options) {
            const item = document.createElement("button");
            item.type = "button";
            const active = option.value === currentValue();
            item.className = `wosai-bs-option${active ? " is-active" : ""}`;
            item.setAttribute("role", "option");
            item.setAttribute("aria-selected", active ? "true" : "false");
            item.textContent = optionLabel(option);
            item.addEventListener("click", () => {
                apply(option.value);
                closeMenu();
            });
            menu.appendChild(item);
        }
        document.body.appendChild(menu);
        // 与触发控件左对齐并等宽，视觉上就是控件自身的下拉；再按视口钳制，空间不足时翻到上方。
        const rect = row.getBoundingClientRect();
        menu.style.minWidth = `${rect.width}px`;
        const width = Math.max(menu.offsetWidth || 0, rect.width);
        const height = menu.offsetHeight || 0;
        const left = Math.max(MENU_GAP, Math.min(rect.left, window.innerWidth - width - MENU_GAP));
        const top = rect.bottom + MENU_GAP + height > window.innerHeight
            ? Math.max(MENU_GAP, rect.top - height - MENU_GAP)
            : rect.bottom + MENU_GAP;
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        abort = new AbortController();
        window.addEventListener("pointerdown", (event) => {
            if (!menu?.contains(event.target) && !row.contains(event.target)) closeMenu();
        }, { capture: true, signal: abort.signal });
        window.addEventListener("keydown", (event) => {
            if (event.key === "Escape") closeMenu();
        }, { signal: abort.signal });
        window.addEventListener("resize", closeMenu, { signal: abort.signal });
        sync();
    }

    row.addEventListener("click", () => {
        if (menu) closeMenu();
        else openMenu();
    });

    sync();
    return { row, sync, destroy: closeMenu };
}

function createPanel(node) {
    ensureWosaiStyles([
        ["wosai-batch-save-css", new URL("./styles/batch-save.css?v=2", import.meta.url).href],
    ]);
    const hiddenWidgets = {};
    for (const name of HIDDEN_WIDGETS) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        hideSerializableWidget(widget);
        hiddenWidgets[name] = widget;
    }

    const root = document.createElement("div");
    root.className = "wosai-bs-panel";

    const namingCombo = createCombo(node, {
        widgetName: "naming_mode",
        labelKey: "nodes.batchSave.namingLabel",
        labelFallback: "Naming mode",
        options: NAMING_OPTIONS,
    });
    const folderCombo = createCombo(node, {
        widgetName: "folder_policy",
        labelKey: "nodes.batchSave.folderLabel",
        labelFallback: "Folder policy",
        options: FOLDER_POLICY_OPTIONS,
    });
    const conflictCombo = createCombo(node, {
        widgetName: "conflict_policy",
        labelKey: "nodes.batchSave.conflictLabel",
        labelFallback: "Duplicate files",
        options: CONFLICT_POLICY_OPTIONS,
    });
    const formatCombo = createCombo(node, {
        widgetName: "save_format",
        labelKey: "nodes.batchSave.formatLabel",
        labelFallback: "Save format",
        options: FORMAT_OPTIONS,
    });
    root.append(namingCombo.row, folderCombo.row, conflictCombo.row, formatCombo.row);

    const unmountHidden = mountNode2HiddenWidgets(node, root, hiddenWidgets);
    const domWidget = addSizedDOMWidget(node, "wosai_batch_save_ui", "customwidget", root, {
        height: PANEL_HEIGHT,
        getMinHeight: () => PANEL_MIN_HEIGHT,
        getMaxHeight: () => PANEL_MAX_HEIGHT,
    });

    return {
        root,
        domWidget,
        unmountHidden,
        syncFromWidgets: () => {
            namingCombo.sync();
            folderCombo.sync();
            conflictCombo.sync();
            formatCombo.sync();
        },
        refreshLabels: () => {
            namingCombo.destroy();
            folderCombo.destroy();
            conflictCombo.destroy();
            formatCombo.destroy();
            namingCombo.sync();
            folderCombo.sync();
            conflictCombo.sync();
            formatCombo.sync();
        },
        destroy: () => {
            namingCombo.destroy();
            folderCombo.destroy();
            conflictCombo.destroy();
            formatCombo.destroy();
            unmountHidden?.();
        },
    };
}

function humanBytes(value) {
    const bytes = Math.max(0, Number(value) || 0);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function applySavedSummary(node, message) {
    const entry = Array.isArray(message?.wosai_batch_save)
        ? message.wosai_batch_save[0]
        : null;
    if (!entry || typeof entry !== "object") return;
    if (typeof entry.subfolder === "string") {
        node.__wosaiBatchSaveLastSubfolder = entry.subfolder;
    }
    const target = entry.subfolder ? `output/${entry.subfolder}` : "output";
    const line = t("nodes.batchSave.savedSummary", "Saved {count} images to {folder} ({size})")
        .replace("{count}", String(Number(entry.count) || 0))
        .replace("{folder}", target)
        .replace("{size}", humanBytes(entry.total_bytes));
    showToast(line, { type: "success" });
}

async function openOutputFolder(node) {
    const folderWidget = getWidget(node, "output_subfolder");
    const linked = node.inputs?.some(
        (input) => input.name === "output_subfolder" && input.link != null,
    );
    // 优先打开最近一次实际保存的目录（新建序号 / 时间戳子目录以实际为准）。
    let subfolder = typeof node.__wosaiBatchSaveLastSubfolder === "string"
        ? node.__wosaiBatchSaveLastSubfolder
        : null;
    if (subfolder === null) {
        if (linked || typeof folderWidget?.value !== "string") {
            showToast(
                t("nodes.batchSave.linkedSubfolder", "The output subfolder comes from a link"),
                { type: "warning" },
            );
            return;
        }
        subfolder = folderWidget.value;
    }
    if (node.__wosaiBatchSaveOpening) return;
    node.__wosaiBatchSaveOpening = true;
    try {
        const response = await api.fetchApi("/wosai/batch_save/open_output", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subfolder }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        showToast(t("nodes.batchSave.opened", "Output folder opened"), { type: "success" });
    } catch (error) {
        console.warn("[WOSAI_BatchSaveImages] open output folder failed", error);
        showToast(
            t("nodes.batchSave.openFailed", "Cannot open the output folder"),
            { type: "warning" },
        );
    } finally {
        node.__wosaiBatchSaveOpening = false;
    }
}

function openFolderLabel() {
    return t("nodes.batchSave.openFolder", "Open output folder");
}

function addOpenButton(node) {
    // 按钮以本地化文案作为 widget 名（LiteGraph 直接绘制 name），因此用节点标记去重，
    // 不能按名字查找，否则 created + configure 两次挂载会各加一个按钮。
    if (node.__wosaiBatchSaveOpenWidget || typeof node.addWidget !== "function") return;
    const widget = node.addWidget(
        "button",
        openFolderLabel(),
        null,
        () => { void openOutputFolder(node); },
        { serialize: false },
    );
    if (widget) node.__wosaiBatchSaveOpenWidget = widget;
}

function hookFolderWidget(node) {
    const widget = getWidget(node, "output_subfolder");
    if (!widget || widget.__wosaiBatchSaveHooked) return;
    widget.__wosaiBatchSaveHooked = true;
    const previous = widget.callback;
    widget.callback = function (value) {
        const result = previous?.apply(this, arguments);
        normalizeFolderWidget(node);
        return result;
    };
}

function setupNode(node) {
    nodes.add(node);
    if (!node.__wosaiBatchSaveUI) node.__wosaiBatchSaveUI = createPanel(node);
    node.__wosaiBatchSaveUI.syncFromWidgets();
    addOpenButton(node);
    hookFolderWidget(node);
    normalizeFolderWidget(node);
    applyVisibility(node);
}

function refreshNodeText(node) {
    node.__wosaiBatchSaveUI?.refreshLabels();
    const widget = node.__wosaiBatchSaveOpenWidget;
    if (widget) {
        const text = openFolderLabel();
        widget.name = text;
        widget.label = text;
    }
    node.setDirtyCanvas?.(true, false);
}

function cleanupNode(node) {
    nodes.delete(node);
    node.__wosaiBatchSaveUI?.destroy?.();
    delete node.__wosaiBatchSaveUI;
    if (typeof document !== "undefined" && node?.id != null) {
        document.getElementById(`wosai-batch-save-hidden-${node.id}`)?.remove();
    }
    delete node.__wosaiBatchSaveOpenWidget;
    delete node.__wosaiBatchSaveOpening;
    delete node.__wosaiBatchSaveLastSubfolder;
}

app.registerExtension({
    name: "WOSAI.BatchSaveImages",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        applyNodeDefTranslation(nodeData);
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            setupNode(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            setupNode(this);
            return result;
        };
        const origExecuted = nodeType.prototype.onExecuted;
        nodeType.prototype.onExecuted = function (message) {
            const result = origExecuted?.apply(this, arguments);
            applySavedSummary(this, message);
            return result;
        };
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            cleanupNode(this);
            return origRemoved?.apply(this, arguments);
        };
    },
    setup() {
        offLangChange ??= onLangChange(() => {
            for (const node of nodes) refreshNodeText(node);
        });
    },
    remove() {
        offLangChange?.();
        offLangChange = null;
        for (const node of [...nodes]) cleanupNode(node);
    },
});
