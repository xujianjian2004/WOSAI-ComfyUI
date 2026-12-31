import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, t } from "./shared/i18n.js";
import {
    addSizedDOMWidget,
    compactNodeToContent,
    ensureNodeMinSize,
    ensureWosaiStyles,
    hideSerializableWidget,
    mountNode2HiddenWidgets,
} from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";
import {
    collectDroppedFiles,
    droppedContainsDirectory,
    droppedFolderName,
    extractDroppedFolderPath,
    isAbsoluteLocalPath,
    normalizeLocalPath,
} from "./shared/dropped-path.js";
import {
    formatImageList,
    parseImageList,
    patchPromptNodeInputs,
} from "./shared/ai-tools-core.js";

const NODE_TYPE = "WOSAI_BatchLoadImages";
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"];
const GALLERY_STEP = 300;
const COPY_LIMIT = 3000;
const MIN_NODE_WIDTH = 368;
const MIN_NODE_HEIGHT = 360;
const MIN_GALLERY_HEIGHT = 220;
const MAX_GALLERY_HEIGHT = 4000;
const DEFAULT_GALLERY_HEIGHT = 360;
const WIDGET_GUTTER = 16;
const HIDDEN_WIDGETS = [
    "image_list",
    "pictures",
    "max_images",
    "mode",
    "index",
    "folder_path",
    "source",
    "scan_subfolders",
    "sort",
    "image_filter",
    "keep_rgba",
    "show_extension",
    "custom_extension",
    "reset_increment",
    "at_the_end",
];
const FILTER_OPTIONS = ["All", "JPG", "PNG", "BMP", "GIF", "TIFF", "WEBP", "JPG+PNG"];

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

function viewUrl(filename) {
    const normalized = String(filename || "").replace(/\\/g, "/");
    const parts = normalized.split("/");
    const basename = parts.pop() || "";
    const subfolder = parts.join("/");
    const query = new URLSearchParams({ filename: basename, type: "input" });
    if (subfolder) query.set("subfolder", subfolder);
    const preview = app.getPreviewFormatParam?.() || "";
    const rand = app.getRandParam?.() || "";
    return api.apiURL(`/view?${query.toString()}${preview}${rand}`);
}

function thumbUrl({ name, v, source, folder }) {
    const query = new URLSearchParams({ name, source: source || "input", size: "160" });
    if (source === "local" && folder) query.set("folder", folder);
    if (v) query.set("v", String(v));
    return api.apiURL(`/wosai/batch_images/thumb?${query.toString()}`);
}

async function uploadImage(file, subfolder = "") {
    const body = new FormData();
    body.append("image", file, file.name);
    body.append("type", "input");
    if (subfolder) {
        body.append("subfolder", subfolder);
        body.append("overwrite", "true");
    }
    const response = await api.fetchApi("/upload/image", { method: "POST", body });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    const name = json?.name;
    if (!name) return "";
    return json?.subfolder ? `${json.subfolder}/${name}` : name;
}

async function fetchFolderPictures(folder, filter, subfolders, sort, source) {
    const query = new URLSearchParams({
        folder,
        filter,
        subfolders: subfolders ? "1" : "0",
        sort,
        source: source || "input",
    });
    const response = await api.fetchApi(`/wosai/batch_images/list?${query.toString()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (Array.isArray(json?.pictures)) {
        return json.pictures
            .filter((item) => item && typeof item.name === "string" && item.name)
            .map((item) => ({ name: item.name, v: String(item.v ?? "") }));
    }
    return Array.isArray(json?.images)
        ? json.images
            .filter((name) => typeof name === "string" && name)
            .map((name) => ({ name, v: "" }))
        : [];
}

async function fetchSubfolders(source, folder) {
    const query = new URLSearchParams({ source: source || "input", folder });
    const response = await api.fetchApi(`/wosai/batch_images/folders?${query.toString()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    return Array.isArray(json?.folders)
        ? json.folders.filter((name) => typeof name === "string" && name)
        : [];
}

function pickFiles({ directory = false, multiple = true } = {}) {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.multiple = multiple;
        input.style.display = "none";
        if (directory) {
            input.webkitdirectory = true;
            input.directory = true;
        }
        document.body.appendChild(input);
        const finish = () => {
            const files = Array.from(input.files || []);
            input.remove();
            resolve(files);
        };
        input.addEventListener("change", finish, { once: true });
        input.addEventListener("cancel", finish, { once: true });
        input.click();
    });
}

function hasImageExtension(file) {
    const name = String(file?.name || "").toLowerCase();
    return IMAGE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

function folderName(name) {
    const cleaned = String(name ?? "")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .replace(/^\.+/, "")
        .trim();
    return cleaned || "pictures";
}

function parsePicked(text) {
    const raw = String(text ?? "").trim();
    if (!raw) return null;
    try {
        const value = JSON.parse(raw);
        if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
            return null;
        }
        return [...new Set(value.map((item) => item.replaceAll("\\", "/")))];
    } catch {
        return null;
    }
}

function pickedNames(picked, names) {
    if (picked === null) return [...names];
    const wanted = new Set(picked);
    return names.filter((name) => wanted.has(name));
}

function isPicked(picked, name) {
    return picked === null || picked.includes(name);
}

function settlePicked(list, names) {
    const kept = pickedNames(list, names);
    return kept.length === names.length && names.length > 0 ? null : kept;
}

function togglePick(picked, names, name) {
    if (!names.includes(name)) return picked;
    const current = pickedNames(picked, names);
    const next = current.includes(name)
        ? current.filter((item) => item !== name)
        : [...current, name];
    return settlePicked(next, names);
}

function pickRange(picked, names, from, to, on) {
    const a = names.indexOf(from);
    const b = names.indexOf(to);
    if (a < 0 || b < 0) return picked;
    const span = new Set(names.slice(Math.min(a, b), Math.max(a, b) + 1));
    const current = pickedNames(picked, names);
    const next = on
        ? [...new Set([...current, ...span])]
        : current.filter((name) => !span.has(name));
    return settlePicked(next, names);
}

function serializePicked(picked, names) {
    if (picked === null) return "";
    return JSON.stringify(pickedNames(picked, names));
}

function parentOf(folder) {
    const parts = String(folder ?? "").split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
}

function childOf(folder, name) {
    return [...String(folder ?? "").split("/").filter(Boolean), name].join("/");
}

function isLocalSource(source) {
    return source === "local";
}

function joinLocalPath(base, name) {
    const text = String(base || "").replace(/\\/g, "/");
    if (!text) return name;
    return `${text.replace(/\/+$/, "")}/${name}`;
}

function parentLocalPath(folder) {
    const text = String(folder || "").replace(/\\/g, "/").replace(/\/+$/, "");
    if (!text) return "";
    if (text.startsWith("//")) {
        const parts = text.slice(2).split("/").filter(Boolean);
        return parts.length > 2 ? `//${parts.slice(0, -1).join("/")}` : "";
    }
    if (/^[A-Za-z]:$/.test(text)) return "";
    const idx = text.lastIndexOf("/");
    if (idx < 0) return "";
    const parent = text.slice(0, idx);
    if (!parent) return "";
    return /^[A-Za-z]:$/.test(parent) ? `${parent}/` : parent;
}

function folderLabel(source, folder) {
    return isLocalSource(source) ? folder : `${source}/${folder}`;
}

function createButton(labelKey, fallback, extraClass = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `wosai-ai-btn${extraClass ? ` ${extraClass}` : ""}`;
    button.textContent = t(labelKey, fallback);
    return button;
}

function createSelect(className = "wosai-ai-select") {
    const select = document.createElement("select");
    select.className = className;
    return select;
}

function addOption(select, value, label) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    select.appendChild(option);
}

function createField(labelText, control, wide = false) {
    const field = document.createElement("label");
    field.className = `wosai-ai-field${wide ? " wosai-ai-field--wide" : ""}`;
    const caption = document.createElement("span");
    caption.className = "wosai-ai-field-label";
    caption.textContent = labelText;
    field.append(caption, control);
    return field;
}

function createCheckField(labelText, checkbox) {
    const field = document.createElement("label");
    field.className = "wosai-ai-check-field";
    const caption = document.createElement("span");
    caption.textContent = labelText;
    field.append(checkbox, caption);
    return field;
}

/**
 * Keep wheel scrolling inside the gallery instead of letting the graph canvas
 * zoom or swallow the gesture. Host listeners may preventDefault on capture,
 * so scrollTop is adjusted explicitly as well.
 */
function bindInnerWheelScroll(element) {
    element.addEventListener("wheel", (event) => {
        if (element.scrollHeight <= element.clientHeight + 1) return;
        const unit = event.deltaMode === 1
            ? 16
            : event.deltaMode === 2
                ? element.clientHeight
                : 1;
        element.scrollTop += event.deltaY * unit;
        event.preventDefault();
        event.stopPropagation();
    }, { passive: false });
}

// Nodes 2.0 can stop wheel propagation above the widget before the gallery
// listener runs. A capture listener on window sees the event first and keeps
// scrolling local to the gallery instead of forwarding it to the canvas.
const WHEEL_TARGETS = new Set();
let WHEEL_HANDLER_INSTALLED = false;
const handleGalleryWheel = (event) => {
    const path = event.composedPath?.() || [];
    const target = [...WHEEL_TARGETS].find((element) => (
        path.includes(element) || element.contains?.(event.target)
    ));
    if (!target || target.scrollHeight <= target.clientHeight + 1) return;
    const unit = event.deltaMode === 1
        ? 16
        : event.deltaMode === 2
            ? target.clientHeight
            : 1;
    target.scrollTop += event.deltaY * unit;
    event.preventDefault();
    event.stopPropagation();
};
function registerWheelTarget(element) {
    if (!element) return;
    WHEEL_TARGETS.add(element);
    if (WHEEL_HANDLER_INSTALLED) return;
    WHEEL_HANDLER_INSTALLED = true;
    window.addEventListener("wheel", handleGalleryWheel, { capture: true, passive: false });
}
function unregisterWheelTarget(element) {
    WHEEL_TARGETS.delete(element);
    if (WHEEL_TARGETS.size || !WHEEL_HANDLER_INSTALLED) return;
    WHEEL_HANDLER_INSTALLED = false;
    window.removeEventListener("wheel", handleGalleryWheel, { capture: true });
}

function createBatchLoadImagesUI(node) {
    ensureWosaiStyles([
        ["wosai-ai-tools-css", new URL("./styles/ai-tools.css?v=12", import.meta.url).href],
    ]);
    const hiddenWidgets = {};
    for (const name of HIDDEN_WIDGETS) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        hideSerializableWidget(widget);
        hiddenWidgets[name] = widget;
    }
    const listWidget = getWidget(node, "image_list");
    const picturesWidget = getWidget(node, "pictures");

    const root = document.createElement("div");
    root.className = "wosai-ai-panel wosai-ai-panel--batch";

    const topRow = document.createElement("div");
    topRow.className = "wosai-ai-row";
    const sourceSelect = createSelect();
    addOption(sourceSelect, "input", t("nodes.batchLoadImages.sourceInput", "Input"));
    addOption(sourceSelect, "output", t("nodes.batchLoadImages.sourceOutput", "Output"));
    addOption(sourceSelect, "local", t("nodes.batchLoadImages.sourceLocal", "Local disk"));
    const modeSelect = createSelect();
    addOption(modeSelect, "batch", t("nodes.batchLoadImages.modeBatch", "Batch"));
    addOption(modeSelect, "single", t("nodes.batchLoadImages.modeSingle", "Single"));
    addOption(modeSelect, "increment", t("nodes.batchLoadImages.modeIncrement", "Increment"));
    modeSelect.title = t(
        "nodes.batchLoadImages.modeHint",
        "Batch merges all images into one memory batch; for many images use Queue All. For multi-image captions, use Queue All or a per-frame mode downstream",
    );
    const settingsBtn = createButton("nodes.batchLoadImages.settings", "Settings");
    settingsBtn.setAttribute("aria-haspopup", "true");
    settingsBtn.setAttribute("aria-expanded", "false");
    topRow.append(sourceSelect, modeSelect, settingsBtn);

    const pathRow = document.createElement("div");
    pathRow.className = "wosai-ai-row";
    const folderInput = document.createElement("input");
    folderInput.type = "text";
    folderInput.className = "wosai-ai-input";
    folderInput.placeholder = t("nodes.batchLoadImages.folderPlaceholder", "Folder path");
    const browseBtn = createButton("nodes.batchLoadImages.browseFolder", "Browse");
    pathRow.append(folderInput, browseBtn);

    const filterSelect = createSelect();
    for (const option of FILTER_OPTIONS) {
        addOption(
            filterSelect,
            option,
            option === "All" ? t("nodes.batchLoadImages.filterAll", "All") : option,
        );
    }
    const sortSelect = createSelect();
    addOption(sortSelect, "name", t("nodes.batchLoadImages.sortName", "Name"));
    addOption(sortSelect, "newest first", t("nodes.batchLoadImages.sortNewest", "Newest"));
    addOption(sortSelect, "oldest first", t("nodes.batchLoadImages.sortOldest", "Oldest"));
    const endSelect = createSelect();
    addOption(endSelect, "restart", t("nodes.batchLoadImages.endRestart", "Restart"));
    addOption(endSelect, "stop", t("nodes.batchLoadImages.endStop", "Stop"));

    const maxInput = document.createElement("input");
    maxInput.type = "number";
    maxInput.min = "0";
    maxInput.step = "1";
    maxInput.className = "wosai-ai-input";
    const indexInput = document.createElement("input");
    indexInput.type = "number";
    indexInput.min = "0";
    indexInput.step = "1";
    indexInput.className = "wosai-ai-input";
    const customExtInput = document.createElement("input");
    customExtInput.type = "text";
    customExtInput.className = "wosai-ai-input";
    const subfoldersCheck = document.createElement("input");
    subfoldersCheck.type = "checkbox";
    const keepRgbaCheck = document.createElement("input");
    keepRgbaCheck.type = "checkbox";
    const showExtCheck = document.createElement("input");
    showExtCheck.type = "checkbox";
    const resetCheck = document.createElement("input");
    resetCheck.type = "checkbox";

    const settingsEl = document.createElement("div");
    settingsEl.className = "wosai-ai-settings";
    settingsEl.append(
        createField(t("nodes.batchLoadImages.fieldFilter", "Filter"), filterSelect),
        createField(t("nodes.batchLoadImages.fieldSort", "Sort"), sortSelect),
        createField(t("nodes.batchLoadImages.fieldMax", "Max"), maxInput),
        createField(t("nodes.batchLoadImages.fieldIndex", "Index"), indexInput),
        createField(t("nodes.batchLoadImages.fieldAtEnd", "At end"), endSelect),
        createField(t("nodes.batchLoadImages.fieldCustomExt", "Custom ext"), customExtInput, true),
        createCheckField(t("nodes.batchLoadImages.fieldSubfolders", "Subfolders"), subfoldersCheck),
        createCheckField(t("nodes.batchLoadImages.fieldKeepRgba", "RGBA"), keepRgbaCheck),
        createCheckField(t("nodes.batchLoadImages.fieldShowExt", "Extension"), showExtCheck),
        createCheckField(t("nodes.batchLoadImages.fieldReset", "Reset step"), resetCheck),
    );

    const grid = document.createElement("div");
    grid.className = "wosai-ai-grid";

    const footer = document.createElement("div");
    footer.className = "wosai-ai-footer";
    const info = document.createElement("div");
    info.className = "wosai-ai-info wosai-ai-chip";
    const inline = document.createElement("div");
    inline.className = "wosai-ai-inline";
    const pickAllBtn = createButton("nodes.batchLoadImages.pickAll", "All");
    const pickNoneBtn = createButton("nodes.batchLoadImages.pickNone", "None");
    const reloadBtn = createButton("nodes.batchLoadImages.reload", "Reload");
    inline.append(pickAllBtn, pickNoneBtn, reloadBtn);
    footer.append(info, inline);

    const actions = document.createElement("div");
    actions.className = "wosai-ai-actions";
    const uploadGroup = document.createElement("div");
    uploadGroup.className = "wosai-ai-group";
    const uploadBtn = createButton("nodes.batchLoadImages.selectImages", "Select Images");
    const folderBtn = createButton("nodes.batchLoadImages.selectFolder", "Select Folder");
    const clearBtn = createButton("nodes.batchLoadImages.clear", "Clear", "wosai-ai-btn--danger");
    uploadGroup.append(uploadBtn, folderBtn, clearBtn);
    const runGroup = document.createElement("div");
    runGroup.className = "wosai-ai-group";
    const queueAllBtn = createButton("nodes.batchLoadImages.queueAll", "Queue All");
    queueAllBtn.title = t(
        "nodes.batchLoadImages.queueAllHint",
        "Queue one run per image; each run loads a single image, saving memory",
    );
    const queueOneBtn = createButton(
        "nodes.batchLoadImages.queueCurrent",
        "Queue Current",
        "wosai-ai-btn--primary",
    );
    queueOneBtn.title = t(
        "nodes.batchLoadImages.queueCurrentHint",
        "Queue the current image only",
    );
    runGroup.append(queueAllBtn, queueOneBtn);
    actions.append(uploadGroup, runGroup);

    let folderPictures = [];
    let folderError = false;
    let folderErrorHint = "";
    let folderLoading = false;
    let folderRequest = 0;
    let folderTimer = null;
    let galleryLimit = GALLERY_STEP;
    let lastPickedName = null;
    let browseEl = null;
    let browseAbort = null;
    let settingsAbort = null;
    let unmountHidden = () => {};
    let actionBusy = false;
    let busyText = "";

    const setActionBusy = (busy) => {
        actionBusy = busy;
        for (const btn of [uploadBtn, folderBtn, clearBtn, queueAllBtn, queueOneBtn, reloadBtn]) {
            btn.disabled = busy;
        }
    };

    // 把 HTTP 状态翻译成可执行的排查方向，避免只显示一句 English 报错。
    const describeFolderError = (error) => {
        const message = String(error?.message || error || "");
        if (/\b404\b/.test(message)) {
            return t(
                "nodes.batchLoadImages.folderNotFound",
                "Folder not found; check the path and source (Local disk needs an absolute path)",
            );
        }
        if (/\b403\b/.test(message)) {
            return t("nodes.batchLoadImages.folderDenied", "No permission to read this folder");
        }
        if (/\b400\b/.test(message)) {
            return t(
                "nodes.batchLoadImages.folderInvalid",
                "Invalid path: use a relative folder for Input/Output, or an absolute path for Local disk",
            );
        }
        return t(
            "nodes.batchLoadImages.folderUnreadable",
            "Could not read the folder — check the path or press Reload",
        );
    };

    const getNames = () => parseImageList(listWidget?.value);
    const getFolderPath = () => String(getWidget(node, "folder_path")?.value || "").trim();
    const getSource = () => String(getWidget(node, "source")?.value || "input");
    const getFilter = () => String(getWidget(node, "image_filter")?.value || "All");
    const getSort = () => String(getWidget(node, "sort")?.value || "name");
    const getMode = () => String(getWidget(node, "mode")?.value || "batch");
    const getScanSubfolders = () => getWidget(node, "scan_subfolders")?.value !== false;
    const getIndex = () => {
        const value = Math.floor(Number(getWidget(node, "index")?.value) || 0);
        return Math.max(0, Number.isFinite(value) ? value : 0);
    };
    const getPicked = () => parsePicked(picturesWidget?.value);
    const folderNames = () => folderPictures.map((picture) => picture.name);

    const syncControls = () => {
        const active = document.activeElement;
        if (active !== sourceSelect) sourceSelect.value = getSource();
        if (active !== modeSelect) modeSelect.value = getMode();
        if (active !== folderInput) folderInput.value = getFolderPath();
        if (active !== filterSelect) filterSelect.value = getFilter();
        if (active !== sortSelect) sortSelect.value = getSort();
        if (active !== endSelect) {
            endSelect.value = String(getWidget(node, "at_the_end")?.value || "restart");
        }
        if (active !== maxInput) {
            maxInput.value = String(Number(getWidget(node, "max_images")?.value) || 0);
        }
        if (active !== indexInput) indexInput.value = String(getIndex());
        if (active !== customExtInput) {
            customExtInput.value = String(getWidget(node, "custom_extension")?.value || "");
        }
        subfoldersCheck.checked = getScanSubfolders();
        keepRgbaCheck.checked = Boolean(getWidget(node, "keep_rgba")?.value);
        showExtCheck.checked = Boolean(getWidget(node, "show_extension")?.value);
        resetCheck.checked = Boolean(getWidget(node, "reset_increment")?.value);
    };

    const writeNames = (names, { notify = true } = {}) => {
        if (!listWidget) return;
        listWidget.value = formatImageList(names);
        if (notify) listWidget.callback?.(listWidget.value);
        app.graph?.setDirtyCanvas?.(true, false);
    };

    const writePicked = (picked, names) => {
        if (!picturesWidget) return;
        const value = serializePicked(picked, names);
        if (picturesWidget.value === value) return;
        picturesWidget.value = value;
        picturesWidget.callback?.(value);
        app.graph?.setDirtyCanvas?.(true, false);
    };

    const isFolderMode = () => getNames().length === 0 && Boolean(getFolderPath());

    const currentFolderName = (chosen) => {
        if (!chosen.length || getMode() === "batch") return null;
        return chosen[Math.min(getIndex(), chosen.length - 1)] || null;
    };

    const updateModeUi = () => {
        inline.style.display = isFolderMode() ? "" : "none";
    };

    const updateInfo = () => {
        if (busyText) {
            info.textContent = busyText;
            info.title = busyText;
            syncControls();
            return;
        }
        if (folderLoading && isFolderMode()) {
            const scanning = t("nodes.batchLoadImages.scanning", "Scanning folder…");
            info.textContent = scanning;
            info.title = scanning;
            syncControls();
            return;
        }
        const uploadNames = getNames();
        if (uploadNames.length) {
            info.textContent = `${t("nodes.batchLoadImages.selected", "Images")}: ${uploadNames.length}`;
            info.title = info.textContent;
        } else {
            const folder = getFolderPath();
            if (folder) {
                const names = folderNames();
                const count = pickedNames(getPicked(), names).length;
                if (names.length && count === names.length) {
                    info.textContent = t(
                        "nodes.batchLoadImages.summaryAll",
                        "All {count} picked",
                    ).replace("{count}", String(names.length));
                } else if (names.length && count === 0) {
                    info.textContent = t(
                        "nodes.batchLoadImages.summaryNone",
                        "{count} none picked",
                    ).replace("{count}", String(names.length));
                } else {
                    info.textContent = `${folderLabel(getSource(), folder)} · ${t("nodes.batchLoadImages.picked", "Picked")}: ${count} / ${t("nodes.batchLoadImages.total", "Total")}: ${names.length}`;
                }
                info.title = folderLabel(getSource(), folder);
            } else {
                info.textContent = `${t("nodes.batchLoadImages.selected", "Images")}: 0`;
                info.title = info.textContent;
            }
        }
        syncControls();
    };

    const repaintStates = () => {
        const cards = grid.querySelectorAll(".wosai-ai-card");
        if (!isFolderMode()) {
            const selected = getIndex();
            cards.forEach((card, index) => {
                card.classList.remove("is-dimmed", "is-current");
                card.classList.toggle("is-selected", index === selected);
                const number = card.querySelector(".wosai-ai-number");
                if (number) number.textContent = "";
            });
            updateInfo();
            return;
        }
        const picked = getPicked();
        const names = folderNames();
        const chosen = pickedNames(picked, names);
        const order = new Map(chosen.map((name, index) => [name, index + 1]));
        const current = currentFolderName(chosen);
        cards.forEach((card) => {
            const name = card.dataset.name || "";
            const on = isPicked(picked, name);
            card.classList.toggle("is-dimmed", !on);
            card.classList.toggle("is-selected", on);
            card.classList.toggle("is-current", name === current);
            const number = card.querySelector(".wosai-ai-number");
            if (number) number.textContent = on ? String(order.get(name) || "") : "";
        });
        updateInfo();
    };

    const redraw = () => {
        const uploadNames = getNames();
        const folder = getFolderPath();
        const usingFolder = uploadNames.length === 0 && Boolean(folder);
        const entries = usingFolder
            ? folderPictures
            : uploadNames.map((name) => ({ name, v: "" }));
        const picked = usingFolder ? getPicked() : null;
        const names = usingFolder ? entries.map((entry) => entry.name) : [];
        const chosen = pickedNames(picked, names);
        const current = usingFolder ? currentFolderName(chosen) : null;
        const selectedIndex = getIndex();
        updateModeUi();
        grid.replaceChildren();
        if (!entries.length) {
            const empty = document.createElement("div");
            empty.className = "wosai-ai-empty";
            const status = document.createElement("div");
            const hint = document.createElement("div");
            hint.className = "wosai-ai-info";
            if (usingFolder && folderLoading) {
                empty.classList.add("is-loading");
                status.textContent = t("nodes.batchLoadImages.scanning", "Scanning folder…");
                hint.textContent = t("nodes.batchLoadImages.scanningHint", "Large folders may take a moment; no need to click again");
            } else if (usingFolder) {
                status.textContent = folderError
                    ? (folderErrorHint || t("nodes.batchLoadImages.invalidFolder", "Invalid folder path or unreadable directory"))
                    : t("nodes.batchLoadImages.noFolderImages", "No matching images");
                hint.textContent = folderError
                    ? t("nodes.batchLoadImages.folderErrorTip", "Check the path and source, or press Reload")
                    : t("nodes.batchLoadImages.noMatchHint", "Try Filter = All or enable Subfolders in Settings");
            } else {
                status.textContent = t("nodes.batchLoadImages.empty", "No images selected");
                hint.textContent = t("nodes.batchLoadImages.dropHint", "Drop images here");
            }
            empty.append(status, hint);
            grid.appendChild(empty);
            updateInfo();
            return;
        }
        const visible = usingFolder ? entries.slice(0, galleryLimit) : entries;
        const order = new Map(chosen.map((name, index) => [name, index + 1]));
        const fragment = document.createDocumentFragment();
        visible.forEach((entry, index) => {
            const name = entry.name;
            const card = document.createElement("div");
            const on = usingFolder ? isPicked(picked, name) : index === selectedIndex;
            const classes = ["wosai-ai-card", "wosai-ai-tile"];
            if (usingFolder && !on) classes.push("is-dimmed");
            if (on) classes.push("is-selected");
            if (usingFolder && name === current) classes.push("is-current");
            card.className = classes.join(" ");
            card.dataset.name = name;
            card.title = name;
            card.addEventListener("click", (event) => {
                if (!usingFolder) {
                    setWidgetValue(node, "index", index);
                    repaintStates();
                    return;
                }
                const namesNow = folderNames();
                const pickedNow = getPicked();
                const turningOn = !isPicked(pickedNow, name);
                const next = event.shiftKey && lastPickedName && lastPickedName !== name
                    ? pickRange(pickedNow, namesNow, lastPickedName, name, turningOn)
                    : togglePick(pickedNow, namesNow, name);
                lastPickedName = name;
                writePicked(next, namesNow);
                repaintStates();
            });
            card.addEventListener("dblclick", (event) => {
                if (!usingFolder) return;
                event.preventDefault();
                const namesNow = folderNames();
                let pickedNow = getPicked();
                if (!isPicked(pickedNow, name)) {
                    pickedNow = togglePick(pickedNow, namesNow, name);
                    writePicked(pickedNow, namesNow);
                }
                const chosenNow = pickedNames(getPicked(), namesNow);
                const position = chosenNow.indexOf(name);
                if (position >= 0) setWidgetValue(node, "index", position);
                repaintStates();
            });

            const thumb = document.createElement("div");
            thumb.className = "wosai-ai-thumb is-loading";
            const image = document.createElement("img");
            image.src = usingFolder
                ? thumbUrl({ name, v: entry.v, source: getSource(), folder: getFolderPath() })
                : viewUrl(name);
            image.alt = name;
            image.decoding = "async";
            image.loading = "lazy";
            image.addEventListener("load", () => thumb.classList.remove("is-loading"), { once: true });
            image.addEventListener("error", () => {
                thumb.classList.remove("is-loading");
                thumb.classList.add("is-broken");
                image.remove();
                const fallback = document.createElement("span");
                fallback.className = "wosai-ai-thumb-fallback";
                fallback.textContent = "!";
                fallback.title = t("nodes.batchLoadImages.thumbFailed", "Thumbnail unavailable — press Reload or re-select the file");
                thumb.appendChild(fallback);
            }, { once: true });
            thumb.appendChild(image);
            if (!usingFolder) {
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "wosai-ai-del";
                remove.textContent = "×";
                remove.title = t("nodes.batchLoadImages.delete", "Remove");
                remove.addEventListener("click", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const next = getNames();
                    next.splice(index, 1);
                    writeNames(next);
                    void refreshSource();
                });
                thumb.appendChild(remove);
            }

            const tick = document.createElement("span");
            tick.className = "wosai-ai-tick";
            tick.textContent = "✓";
            const number = document.createElement("span");
            number.className = "wosai-ai-number";
            number.textContent = usingFolder && on ? String(order.get(name) || "") : "";

            card.append(thumb, tick, number);
            fragment.appendChild(card);
        });
        if (usingFolder && entries.length > visible.length) {
            const more = createButton(
                "nodes.batchLoadImages.showMore",
                "Show more",
                "wosai-ai-more",
            );
            more.textContent = `${t("nodes.batchLoadImages.showMore", "Show more")} (${entries.length - visible.length})`;
            more.addEventListener("click", () => {
                galleryLimit += GALLERY_STEP;
                redraw();
            });
            fragment.appendChild(more);
        }
        grid.appendChild(fragment);
        updateInfo();
    };

    const refreshSource = async () => {
        if (getNames().length) {
            folderRequest += 1;
            folderLoading = false;
            folderError = false;
            folderErrorHint = "";
            redraw();
            return;
        }
        const folder = getFolderPath();
        if (!folder) {
            folderRequest += 1;
            folderPictures = [];
            folderLoading = false;
            folderError = false;
            folderErrorHint = "";
            galleryLimit = GALLERY_STEP;
            redraw();
            return;
        }
        const request = ++folderRequest;
        folderLoading = true;
        redraw();
        try {
            const pictures = await fetchFolderPictures(
                folder,
                getFilter(),
                getScanSubfolders(),
                getSort(),
                getSource(),
            );
            if (request !== folderRequest) return;
            folderPictures = pictures;
            folderError = false;
            folderErrorHint = "";
        } catch (error) {
            if (request !== folderRequest) return;
            console.warn("[WOSAI_BatchLoadImages] folder scan failed", error);
            folderPictures = [];
            folderError = true;
            folderErrorHint = describeFolderError(error);
        } finally {
            if (request === folderRequest) folderLoading = false;
        }
        if (request !== folderRequest) return;
        galleryLimit = GALLERY_STEP;
        redraw();
    };

    const scheduleRefresh = () => {
        if (folderTimer) clearTimeout(folderTimer);
        folderTimer = setTimeout(() => {
            folderTimer = null;
            void refreshSource();
        }, 200);
    };

    const resetPickedAndRefresh = () => {
        folderRequest += 1;
        writePicked(null, []);
        lastPickedName = null;
        scheduleRefresh();
    };

    const preservePickedAndRefresh = () => {
        folderRequest += 1;
        lastPickedName = null;
        scheduleRefresh();
    };

    const uploadFiles = async (files, { replace = false } = {}) => {
        if (actionBusy) return;
        const candidates = Array.from(files || []).filter(Boolean);
        const images = candidates.filter((file) => {
            if (file.type) return file.type.startsWith("image/");
            return hasImageExtension(file);
        });
        if (!images.length) {
            if (candidates.length) {
                showToast(t("nodes.batchLoadImages.noImageFiles", "No image files found"), { type: "warning" });
            }
            return;
        }
        setActionBusy(true);
        const uploaded = [];
        let failed = 0;
        try {
            for (let i = 0; i < images.length; i += 1) {
                busyText = t("nodes.batchLoadImages.uploadingCount", "Uploading {done}/{total}…")
                    .replace("{done}", String(i + 1))
                    .replace("{total}", String(images.length));
                updateInfo();
                try {
                    const name = await uploadImage(images[i]);
                    if (name) uploaded.push(name);
                    else failed += 1;
                } catch (error) {
                    console.warn("[WOSAI_BatchLoadImages] upload failed", error);
                    failed += 1;
                }
            }
        } finally {
            busyText = "";
            setActionBusy(false);
        }
        if (uploaded.length) {
            const existing = replace ? [] : getNames();
            writeNames(existing.concat(uploaded));
            void refreshSource();
            showToast(
                t("nodes.batchLoadImages.uploadDone", "Uploaded {count} images").replace("{count}", String(uploaded.length)),
                { type: "success" },
            );
        }
        if (failed) {
            showToast(
                t("nodes.batchLoadImages.uploadFailedCount", "{count} files failed to upload").replace("{count}", String(failed)),
                { type: "error" },
            );
        }
        updateInfo();
    };

    const buildFolderRows = (entries) => entries.map(({ file, relativePath }) => {
        const parts = String(relativePath || file.webkitRelativePath || file.name).split("/").filter(Boolean);
        const top = folderName(parts.length > 1 ? parts[0] : "pictures");
        const subdir = parts.slice(1, -1).join("/");
        return { file, subfolder: subdir ? `${top}/${subdir}` : top, top };
    });

    const uploadFolderRows = async (rows, { truncated = false } = {}) => {
        if (actionBusy) return false;
        let copied = 0;
        let failed = 0;
        setActionBusy(true);
        try {
            for (let i = 0; i < rows.length; i += 1) {
                busyText = t("nodes.batchLoadImages.copyingCount", "Copying {done}/{total}…")
                    .replace("{done}", String(i + 1))
                    .replace("{total}", String(rows.length));
                updateInfo();
                try {
                    const name = await uploadImage(rows[i].file, rows[i].subfolder);
                    if (name) copied += 1;
                    else failed += 1;
                } catch (error) {
                    console.warn("[WOSAI_BatchLoadImages] folder copy failed", error);
                    failed += 1;
                }
            }
        } finally {
            busyText = "";
            setActionBusy(false);
        }
        if (!copied) {
            showToast(t("nodes.batchLoadImages.uploadFailed", "Image upload failed"), { type: "error" });
            updateInfo();
            return false;
        }
        const target = rows[0].top;
        if (getNames().length) writeNames([]);
        setWidgetValue(node, "source", "input");
        setWidgetValue(node, "folder_path", target);
        writePicked(null, []);
        lastPickedName = null;
        galleryLimit = GALLERY_STEP;
        void refreshSource();
        showToast(
            t("nodes.batchLoadImages.folderCopiedCount", "Copied {count} images into the input directory").replace(
                "{count}",
                String(copied),
            ),
            { type: "success" },
        );
        if (failed) {
            showToast(
                t("nodes.batchLoadImages.uploadFailedCount", "{count} files failed to upload").replace("{count}", String(failed)),
                { type: "error" },
            );
        }
        if (truncated) {
            showToast(
                t("nodes.batchLoadImages.folderCopyTruncated", "Too many images; only the first 3000 were copied"),
                { type: "warning" },
            );
        }
        updateInfo();
        return true;
    };

    const copyLocalFolder = async () => {
        if (actionBusy) return;
        const files = await pickFiles({ directory: true, multiple: true });
        if (actionBusy) return;
        const images = files.filter((file) => {
            if (!hasImageExtension(file) || String(file.name).startsWith(".")) return false;
            const parts = String(file.webkitRelativePath || file.name).split("/").filter(Boolean);
            return !parts.some((part) => part.startsWith("."));
        });
        if (!images.length) {
            showToast(t("nodes.batchLoadImages.noFolderImages", "No matching images"), { type: "warning" });
            return;
        }
        const rows = buildFolderRows(images.slice(0, COPY_LIMIT).map((file) => ({
            file,
            relativePath: file.webkitRelativePath || file.name,
        })));
        await uploadFolderRows(rows, { truncated: images.length > COPY_LIMIT });
    };

    const copyDroppedFolder = async (dataTransfer) => {
        if (actionBusy) return true;
        const { records, hadEntries, truncated } = await collectDroppedFiles(dataTransfer, {
            maxFiles: COPY_LIMIT,
            accept: (file) => hasImageExtension(file),
        });
        if (actionBusy) return true;
        if (!hadEntries) return false;
        if (!records.length) {
            showToast(t("nodes.batchLoadImages.noFolderImages", "No matching images"), { type: "warning" });
            return true;
        }
        records.sort((left, right) => String(left.relativePath)
            .localeCompare(String(right.relativePath), "zh-Hans-CN"));
        await uploadFolderRows(buildFolderRows(records), { truncated });
        return true;
    };

    const closeSettings = () => {
        settingsEl.classList.remove("is-open");
        settingsBtn.setAttribute("aria-expanded", "false");
        settingsAbort?.abort();
        settingsAbort = null;
    };

    const openSettings = () => {
        settingsEl.style.top = `${topRow.offsetTop + topRow.offsetHeight + 6}px`;
        settingsEl.classList.add("is-open");
        settingsBtn.setAttribute("aria-expanded", "true");
        const abort = new AbortController();
        settingsAbort = abort;
        window.addEventListener("pointerdown", (event) => {
            if (!settingsEl.contains(event.target) && !settingsBtn.contains(event.target)) {
                closeSettings();
            }
        }, { capture: true, signal: abort.signal });
        window.addEventListener("keydown", (event) => {
            if (event.key === "Escape") closeSettings();
        }, { signal: abort.signal });
        window.addEventListener("resize", closeSettings, { signal: abort.signal });
    };

    const closeBrowse = () => {
        if (!browseEl) return;
        browseAbort?.abort();
        browseEl.remove();
        browseEl = null;
        browseAbort = null;
    };

    const openBrowse = async () => {
        closeBrowse();
        const panel = document.createElement("div");
        panel.className = "wosai-ai-browse";
        const path = document.createElement("div");
        path.className = "wosai-ai-browse-path";
        const list = document.createElement("div");
        list.className = "wosai-ai-browse-list";
        const foot = document.createElement("div");
        foot.className = "wosai-ai-browse-foot";
        const cancel = createButton("nodes.batchLoadImages.cancel", "Cancel");
        const use = createButton("nodes.batchLoadImages.useFolder", "Use this folder");
        foot.append(cancel, use);
        panel.append(path, list, foot);
        const abort = new AbortController();
        browseEl = panel;
        browseAbort = abort;
        let at = getFolderPath();
        let browseToken = 0;

        const show = async (folder) => {
            const token = ++browseToken;
            const local = isLocalSource(getSource());
            let subfolders = [];
            try {
                subfolders = await fetchSubfolders(getSource(), folder);
            } catch (error) {
                if (folder) {
                    if (browseEl !== panel || token !== browseToken) return;
                    await show("");
                    return;
                }
                console.warn("[WOSAI_BatchLoadImages] folder browse failed", error);
            }
            if (browseEl !== panel || token !== browseToken) return;
            at = folder;
            if (local) {
                path.textContent = at || t("nodes.batchLoadImages.localDrives", "This PC");
                use.disabled = !at;
            } else {
                path.textContent = `${getSource()} / ${at || "(root)"}`;
                use.disabled = false;
            }
            list.replaceChildren();
            if (at) {
                const up = document.createElement("button");
                up.type = "button";
                up.className = "wosai-ai-browse-row is-up";
                up.textContent = `↑ ${t("nodes.batchLoadImages.upFolder", "Up")}`;
                up.addEventListener("click", () => {
                    void show(local ? parentLocalPath(at) : parentOf(at));
                });
                list.appendChild(up);
            }
            if (!subfolders.length) {
                const empty = document.createElement("div");
                empty.className = "wosai-ai-browse-empty";
                empty.textContent = local && !at
                    ? t("nodes.batchLoadImages.localDrivesEmpty", "No drives found")
                    : t("nodes.batchLoadImages.browseEmpty", "No subfolders");
                list.appendChild(empty);
            }
            for (const name of subfolders) {
                const row = document.createElement("button");
                row.type = "button";
                row.className = "wosai-ai-browse-row";
                row.textContent = local && !at ? name.replace(/\/+$/, "") : name;
                row.title = name;
                row.addEventListener("click", () => {
                    void show(local ? joinLocalPath(at, name) : childOf(at, name));
                });
                list.appendChild(row);
            }
        };

        cancel.addEventListener("click", closeBrowse);
        use.addEventListener("click", () => {
            closeBrowse();
            if (getNames().length) writeNames([]);
            setWidgetValue(node, "folder_path", at);
            writePicked(null, []);
            lastPickedName = null;
            galleryLimit = GALLERY_STEP;
            void refreshSource();
        });
        document.body.appendChild(panel);
        const box = browseBtn.getBoundingClientRect();
        const panelW = panel.offsetWidth || 268;
        const panelH = panel.offsetHeight || 330;
        panel.style.left = `${Math.max(8, Math.min(window.innerWidth - panelW - 8, box.left))}px`;
        panel.style.top = `${Math.max(8, Math.min(window.innerHeight - panelH - 8, box.bottom + 4))}px`;
        window.addEventListener("pointerdown", (event) => {
            if (!panel.contains(event.target)) closeBrowse();
        }, { capture: true, signal: abort.signal });
        window.addEventListener("keydown", (event) => {
            if (event.key === "Escape") closeBrowse();
        }, { signal: abort.signal });
        window.addEventListener("resize", closeBrowse, { signal: abort.signal });
        panel.addEventListener("wheel", (event) => event.stopPropagation(), { signal: abort.signal });
        await show(at);
    };

    sourceSelect.addEventListener("change", () => {
        setWidgetValue(node, "source", sourceSelect.value);
    });
    modeSelect.addEventListener("change", () => {
        setWidgetValue(node, "mode", modeSelect.value);
    });
    folderInput.addEventListener("change", () => {
        const value = folderInput.value.trim();
        if (value !== getFolderPath()) {
            setWidgetValue(node, "folder_path", value);
        }
    });
    folderInput.addEventListener("keydown", (event) => {
        if (event.key === "Enter") folderInput.blur();
    });
    filterSelect.addEventListener("change", () => {
        setWidgetValue(node, "image_filter", filterSelect.value);
    });
    sortSelect.addEventListener("change", () => {
        setWidgetValue(node, "sort", sortSelect.value);
    });
    endSelect.addEventListener("change", () => {
        setWidgetValue(node, "at_the_end", endSelect.value);
    });
    maxInput.addEventListener("change", () => {
        const value = Math.max(0, Math.floor(Number(maxInput.value) || 0));
        maxInput.value = String(value);
        setWidgetValue(node, "max_images", value);
    });
    indexInput.addEventListener("change", () => {
        const value = Math.max(0, Math.floor(Number(indexInput.value) || 0));
        indexInput.value = String(value);
        setWidgetValue(node, "index", value);
    });
    customExtInput.addEventListener("change", () => {
        setWidgetValue(node, "custom_extension", customExtInput.value.trim());
    });
    subfoldersCheck.addEventListener("change", () => {
        setWidgetValue(node, "scan_subfolders", subfoldersCheck.checked);
    });
    keepRgbaCheck.addEventListener("change", () => {
        setWidgetValue(node, "keep_rgba", keepRgbaCheck.checked);
    });
    showExtCheck.addEventListener("change", () => {
        setWidgetValue(node, "show_extension", showExtCheck.checked);
    });
    resetCheck.addEventListener("change", () => {
        setWidgetValue(node, "reset_increment", resetCheck.checked);
    });
    settingsBtn.addEventListener("click", () => {
        if (settingsEl.classList.contains("is-open")) closeSettings();
        else openSettings();
    });
    bindInnerWheelScroll(grid);
    bindInnerWheelScroll(settingsEl);
    registerWheelTarget(grid);
    registerWheelTarget(settingsEl);

    uploadBtn.addEventListener("click", async () => {
        const files = await pickFiles({ multiple: true });
        await uploadFiles(files, { replace: false });
    });
    folderBtn.addEventListener("click", () => {
        void copyLocalFolder();
    });
    browseBtn.addEventListener("click", () => {
        void openBrowse();
    });
    pickAllBtn.addEventListener("click", () => {
        writePicked(null, folderNames());
        repaintStates();
    });
    pickNoneBtn.addEventListener("click", () => {
        writePicked([], folderNames());
        repaintStates();
    });
    reloadBtn.addEventListener("click", () => {
        void refreshSource();
    });
    clearBtn.addEventListener("click", () => {
        if (getNames().length) {
            writeNames([]);
        } else if (getFolderPath()) {
            setWidgetValue(node, "folder_path", "");
        }
        folderPictures = [];
        folderError = false;
        folderErrorHint = "";
        writePicked(null, []);
        void refreshSource();
    });
    const setFolderDropActive = (active) => {
        folderInput.classList.toggle("is-dragover", active);
        pathRow.classList.toggle("is-dragover", active);
    };

    const showUnsupportedFolderDrop = () => {
        showToast(
            t(
                "nodes.batchLoadImages.dragFolderUnsupported",
                "The browser cannot read a dropped folder's full path; use Browse to pick it",
            ),
            { type: "warning" },
        );
    };

    const applyDroppedFolderPath = (raw) => {
        const path = normalizeLocalPath(raw);
        if (!path) return false;
        if (isAbsoluteLocalPath(path) && getSource() !== "local") {
            setWidgetValue(node, "source", "local");
        }
        if (getNames().length) writeNames([]);
        setWidgetValue(node, "folder_path", path);
        folderInput.value = path;
        writePicked(null, []);
        lastPickedName = null;
        galleryLimit = GALLERY_STEP;
        syncControls();
        void refreshSource();
        showToast(
            t("nodes.batchLoadImages.dropFolderApplied", "Folder path recognized: {path}").replace(
                "{path}",
                path,
            ),
            { type: "success" },
        );
        return true;
    };

    const resolveDesktopDroppedFolder = async (dataTransfer) => {
        const name = droppedFolderName(dataTransfer);
        if (!name) return false;
        try {
            const params = new URLSearchParams({ name });
            const response = await api.fetchApi(`/wosai/batch_images/resolve_folder?${params.toString()}`);
            if (!response.ok) return false;
            const payload = await response.json();
            if (typeof payload?.path !== "string" || !payload.path) return false;
            return applyDroppedFolderPath(payload.path);
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] desktop folder resolve failed", error);
            return false;
        }
    };

    const handleFolderPathDrop = async (dataTransfer) => {
        const dropped = extractDroppedFolderPath(dataTransfer);
        if (dropped && applyDroppedFolderPath(dropped)) return;
        if (droppedContainsDirectory(dataTransfer)) {
            if (await resolveDesktopDroppedFolder(dataTransfer)) return;
            const handled = await copyDroppedFolder(dataTransfer);
            if (!handled) showUnsupportedFolderDrop();
            return;
        }
        let hasPayload = Boolean(dataTransfer?.files?.length);
        if (!hasPayload) {
            try {
                hasPayload = Boolean(
                    dataTransfer?.getData?.("text/plain") || dataTransfer?.getData?.("text/uri-list"),
                );
            } catch {
                hasPayload = false;
            }
        }
        if (hasPayload) {
            showToast(
                t(
                    "nodes.batchLoadImages.dropFolderInvalid",
                    "No valid folder path detected; drop a folder or use Browse",
                ),
                { type: "warning" },
            );
        }
    };

    const bindFolderPathDrop = (target) => {
        target.addEventListener("dragover", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
            setFolderDropActive(true);
        });
        target.addEventListener("dragleave", (event) => {
            if (target.contains?.(event.relatedTarget)) return;
            setFolderDropActive(false);
        });
        target.addEventListener("drop", (event) => {
            event.preventDefault();
            event.stopPropagation();
            setFolderDropActive(false);
            void handleFolderPathDrop(event.dataTransfer);
        });
    };
    bindFolderPathDrop(folderInput);
    bindFolderPathDrop(pathRow);

    root.addEventListener("dragover", (event) => {
        event.preventDefault();
        event.stopPropagation();
        root.classList.add("is-dragover");
    });
    root.addEventListener("dragleave", (event) => {
        if (!root.contains(event.relatedTarget)) root.classList.remove("is-dragover");
    });
    root.addEventListener("drop", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        root.classList.remove("is-dragover");
        const dataTransfer = event.dataTransfer;
        const files = Array.from(dataTransfer?.files || []);
        const hasImages = files.some((file) => (
            file.type ? file.type.startsWith("image/") : hasImageExtension(file)
        ));
        const isDirectoryDrop = droppedContainsDirectory(dataTransfer);
        if (isDirectoryDrop || !hasImages) {
            const dropped = extractDroppedFolderPath(dataTransfer);
            if (dropped && applyDroppedFolderPath(dropped)) return;
            if (isDirectoryDrop) {
                if (await resolveDesktopDroppedFolder(dataTransfer)) return;
                const handled = await copyDroppedFolder(dataTransfer);
                if (!handled) showUnsupportedFolderDrop();
                return;
            }
        }
        await uploadFiles(files, { replace: false });
    });

    queueOneBtn.addEventListener("click", async () => {
        if (actionBusy) return;
        setActionBusy(true);
        try {
            const prompt = await app.graphToPrompt();
            await api.queuePrompt(0, prompt);
            showToast(t("nodes.batchLoadImages.queuedOne", "Queued current selection"), { type: "success" });
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] queue current failed", error);
            showToast(
                `${t("nodes.batchLoadImages.queueFailed", "Queue failed")}: ${error?.message || ""}`.trim(),
                { type: "error" },
            );
        } finally {
            setActionBusy(false);
            updateInfo();
        }
    });
    queueAllBtn.addEventListener("click", async () => {
        if (actionBusy) return;
        setActionBusy(true);
        let done = 0;
        let total = 0;
        try {
            const maxWidget = getWidget(node, "max_images");
            const maxImages = Number(maxWidget?.value) || 0;
            let entries = getNames();
            if (!entries.length && getFolderPath()) {
                const request = ++folderRequest;
                folderLoading = true;
                redraw();
                try {
                    const pictures = await fetchFolderPictures(
                        getFolderPath(),
                        getFilter(),
                        getScanSubfolders(),
                        getSort(),
                        getSource(),
                    );
                    if (request !== folderRequest) return;
                    folderPictures = pictures;
                    folderError = false;
                    folderErrorHint = "";
                } catch (error) {
                    if (request !== folderRequest) return;
                    console.warn("[WOSAI_BatchLoadImages] folder scan failed", error);
                    folderError = true;
                    folderErrorHint = describeFolderError(error);
                    folderPictures = [];
                    redraw();
                    showToast(folderErrorHint || t("nodes.batchLoadImages.invalidFolder", "Invalid folder path or unreadable directory"), { type: "warning" });
                    return;
                } finally {
                    if (request === folderRequest) folderLoading = false;
                    updateInfo();
                }
                const names = folderNames();
                entries = pickedNames(getPicked(), names);
                galleryLimit = GALLERY_STEP;
                redraw();
                if (!entries.length) {
                    showToast(
                        t("nodes.batchLoadImages.nonePicked", "Pick at least one image"),
                        { type: "warning" },
                    );
                    return;
                }
            }
            if (maxImages > 0) entries = entries.slice(0, maxImages);
            if (!entries.length) {
                showToast(
                    t(
                        getFolderPath()
                            ? "nodes.batchLoadImages.noFolderImages"
                            : "nodes.batchLoadImages.empty",
                        getFolderPath() ? "No matching images" : "No images selected",
                    ),
                    { type: "warning" },
                );
                return;
            }
            total = entries.length;
            const basePrompt = await app.graphToPrompt();
            const hasMode = Boolean(getWidget(node, "mode"));
            for (let index = 0; index < entries.length; index += 1) {
                const patch = hasMode ? { mode: "single", index } : { index };
                const prompt = patchPromptNodeInputs(basePrompt, node.id, patch);
                if (!prompt) continue;
                await api.queuePrompt(0, prompt);
                done += 1;
                busyText = t("nodes.batchLoadImages.queueProgress", "Queuing {done}/{total}…")
                    .replace("{done}", String(done))
                    .replace("{total}", String(total));
                updateInfo();
            }
            showToast(
                t("nodes.batchLoadImages.queuedAll", "Queued {count} images").replace("{count}", String(done)),
                { type: "success" },
            );
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] queue all failed", error);
            showToast(
                t("nodes.batchLoadImages.queueFailedPartial", "Queued {done}/{total}; remaining items failed — check the queue and retry")
                    .replace("{done}", String(done))
                    .replace("{total}", String(total)),
                { type: "error" },
            );
        } finally {
            busyText = "";
            setActionBusy(false);
            updateInfo();
        }
    });

    const origListCallback = listWidget?.callback;
    if (listWidget) {
        listWidget.callback = function (value) {
            const result = origListCallback?.call(this, value);
            void refreshSource();
            return result;
        };
    }
    if (picturesWidget) {
        const origPicturesCallback = picturesWidget.callback;
        picturesWidget.callback = function (value) {
            const result = origPicturesCallback?.call(this, value);
            repaintStates();
            return result;
        };
    }
    const indexWidget = getWidget(node, "index");
    if (indexWidget) {
        const origIndexCallback = indexWidget.callback;
        indexWidget.callback = function (value) {
            const result = origIndexCallback?.call(this, value);
            repaintStates();
            return result;
        };
    }
    const modeWidget = getWidget(node, "mode");
    if (modeWidget) {
        const origModeCallback = modeWidget.callback;
        modeWidget.callback = function (value) {
            const result = origModeCallback?.call(this, value);
            repaintStates();
            return result;
        };
    }
    for (const name of ["folder_path", "source", "scan_subfolders"]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const original = widget.callback;
        widget.callback = function (value) {
            const result = original?.call(this, value);
            resetPickedAndRefresh();
            return result;
        };
    }
    for (const name of ["image_filter", "sort"]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const original = widget.callback;
        widget.callback = function (value) {
            const result = original?.call(this, value);
            preservePickedAndRefresh();
            return result;
        };
    }

    const cleanup = () => {
        if (folderTimer) clearTimeout(folderTimer);
        folderTimer = null;
        folderRequest += 1;
        closeBrowse();
        closeSettings();
        unregisterWheelTarget(grid);
        unregisterWheelTarget(settingsEl);
        unmountHidden();
    };

    root.append(topRow, pathRow, settingsEl, grid, footer, actions);
    const widgetContentHeight = () => {
        const chrome = Number(node._wosaiBatchChromeHeight) || 0;
        const total = Number(node.size?.[1]) || MIN_NODE_HEIGHT;
        return Math.max(
            MIN_GALLERY_HEIGHT,
            Math.min(MAX_GALLERY_HEIGHT, Math.round(total - chrome - WIDGET_GUTTER)),
        );
    };
    const domWidget = addSizedDOMWidget(node, "wosai_batch_load_images_ui", "customwidget", root, {
        getMinHeight: () => MIN_GALLERY_HEIGHT,
        getMaxHeight: () => MAX_GALLERY_HEIGHT,
        getHeight: () => (
            node._wosaiBatchChromeHeight === undefined
                ? DEFAULT_GALLERY_HEIGHT
                : widgetContentHeight()
        ),
    });
    node._wosaiBatchChromeHeight = Math.max(
        0,
        (Number(node.computeSize?.()?.[1]) || 0) - (Number(domWidget?.getHeight?.()) || 0),
    );
    const initialHeight = node._wosaiBatchChromeHeight + DEFAULT_GALLERY_HEIGHT + WIDGET_GUTTER;
    if (node.size && (Number(node.size[1]) || 0) < initialHeight) {
        node.setSize?.([
            Math.max(MIN_NODE_WIDTH, Number(node.size[0]) || 0),
            initialHeight,
        ]);
    }
    const applyRootHeight = () => {
        const height = widgetContentHeight();
        const next = `${height}px`;
        if (root.style.height !== next) root.style.height = next;
    };
    const classicComputeSize = domWidget?.computeSize;
    const isNodes2Host = () => Boolean(document.querySelector(`[data-node-id="${node.id}"]`));
    let layoutSyncTries = 0;
    const applyLayoutMode = () => {
        const nodes2 = isNodes2Host();
        // LiteGraph treats a widget with computeSize as fixed-height, which
        // locks Nodes 2.0 to the last stretched height. Without computeSize it
        // uses computeLayoutSize and distributes the node's free height.
        if (domWidget) domWidget.computeSize = nodes2 ? undefined : classicComputeSize;
        if (nodes2) {
            const rowHeight = Number(domWidget?.computedHeight) || 0;
            const margin = Number(domWidget?.margin) || 0;
            const height = rowHeight > margin * 2
                ? rowHeight - margin * 2
                : widgetContentHeight();
            const next = `${height}px`;
            // The Nodes 2.0 widget host is a flex column and gives custom
            // widgets `flex: 1 1 0`, which overrides the explicit panel height
            // and lets the content grow past the node frame.
            if (root.style.flex !== "0 0 auto") root.style.flex = "0 0 auto";
            if (root.style.height !== next) root.style.height = next;
            if (!rowHeight && layoutSyncTries++ < 20) {
                requestAnimationFrame(applyLayoutMode);
            } else if (rowHeight) {
                layoutSyncTries = 0;
            }
        } else {
            layoutSyncTries = 0;
            if (root.style.flex) root.style.flex = "";
            applyRootHeight();
        }
        node.setDirtyCanvas?.(true, true);
    };
    // Nodes 2.0 reads widget height on every layout pass; Classic keeps the
    // panel height derived from node.size so both renderers can resize freely.
    const syncNodeSize = () => {
        applyLayoutMode();
    };
    let hostObserver = null;
    let hostTimer = null;
    let hostTries = 0;
    const attachHostObserver = () => {
        hostTimer = null;
        if (hostObserver || typeof ResizeObserver === "undefined") return;
        const host = root.isConnected
            ? (node.element || document.querySelector(`[data-node-id="${node.id}"]`))
            : null;
        if (!host) {
            if (hostTries++ < 20) hostTimer = setTimeout(attachHostObserver, 150);
            return;
        }
        hostObserver = new ResizeObserver(() => {
            if (!root.isConnected) return;
            layoutSyncTries = 0;
            requestAnimationFrame(applyLayoutMode);
        });
        hostObserver.observe(host);
        applyLayoutMode();
    };
    const baseComputeSize = node.computeSize;
    node._wosaiBatchBaseComputeSize = baseComputeSize;
    const originalSetSize = node.setSize;
    if (typeof originalSetSize === "function") {
        node.setSize = function (size) {
            if (Array.isArray(size)) {
                size = [
                    Math.max(MIN_NODE_WIDTH, Number(size[0]) || 0),
                    Math.max(MIN_NODE_HEIGHT, Number(size[1]) || 0),
                ];
            }
            return originalSetSize.call(this, size);
        };
    }
    const installMinComputeSize = () => {
        if (node.__wosaiBatchMinComputeInstalled) return;
        node.computeSize = function () {
            const chrome = Number(this._wosaiBatchChromeHeight) || 0;
            return [
                MIN_NODE_WIDTH,
                Math.max(MIN_NODE_HEIGHT, chrome + MIN_GALLERY_HEIGHT + WIDGET_GUTTER),
            ];
        };
        node.__wosaiBatchMinComputeInstalled = true;
    };
    const restoreSizeHooks = () => {
        if (hostTimer) clearTimeout(hostTimer);
        hostTimer = null;
        hostObserver?.disconnect();
        hostObserver = null;
        if (typeof originalSetSize === "function") node.setSize = originalSetSize;
        if (domWidget) domWidget.computeSize = classicComputeSize;
        root.style.flex = "";
        if (typeof node._wosaiBatchBaseComputeSize === "function") {
            node.computeSize = node._wosaiBatchBaseComputeSize;
        }
        delete node._wosaiBatchBaseComputeSize;
        delete node.__wosaiBatchMinComputeInstalled;
    };
    unmountHidden = mountNode2HiddenWidgets(node, root, hiddenWidgets);
    syncControls();
    applyLayoutMode();
    hostTimer = setTimeout(attachHostObserver, 120);
    void refreshSource();
    return {
        redraw,
        refreshSource,
        cleanup,
        root,
        syncNodeSize,
        installMinComputeSize,
        restoreSizeHooks,
    };
}

app.registerExtension({
    name: "WOSAI.BatchLoadImages",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        applyNodeDefTranslation(nodeData);
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            this.resizable = true;
            this.minSize = [MIN_NODE_WIDTH, MIN_NODE_HEIGHT];
            this._wosaiBatchLoadImagesUI = createBatchLoadImagesUI(this);
            compactNodeToContent(this, MIN_NODE_WIDTH, MIN_NODE_HEIGHT);
            ensureNodeMinSize(this, MIN_NODE_WIDTH, MIN_NODE_HEIGHT);
            this._wosaiBatchLoadImagesUI?.installMinComputeSize?.();
            this._wosaiBatchLoadImagesUI?.syncNodeSize?.(this.size);
            this.setDirtyCanvas?.(true, true);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this.resizable = true;
            this.minSize = [MIN_NODE_WIDTH, MIN_NODE_HEIGHT];
            ensureNodeMinSize(this, MIN_NODE_WIDTH, MIN_NODE_HEIGHT);
            this._wosaiBatchLoadImagesUI?.installMinComputeSize?.();
            this._wosaiBatchLoadImagesUI?.syncNodeSize?.(this.size);
            this._wosaiBatchLoadImagesUI?.refreshSource?.();
            return result;
        };
        const origResize = nodeType.prototype.onResize;
        nodeType.prototype.onResize = function (size) {
            const result = origResize?.apply(this, arguments);
            this._wosaiBatchLoadImagesUI?.syncNodeSize?.(size || this.size);
            return result;
        };
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wosaiBatchLoadImagesUI?.cleanup?.();
            this._wosaiBatchLoadImagesUI?.restoreSizeHooks?.();
            delete this._wosaiBatchLoadImagesUI;
            return origRemoved?.apply(this, arguments);
        };
    },
});
