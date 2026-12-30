import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";
import {
    formatImageList,
    parseImageList,
    patchPromptNodeInputs,
} from "./shared/ai-tools-core.js";

const NODE_TYPE = "WOSAI_BatchLoadImages";
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"];

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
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

async function uploadImage(file) {
    const body = new FormData();
    body.append("image", file, file.name);
    body.append("type", "input");
    const response = await api.fetchApi("/upload/image", { method: "POST", body });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    const json = await response.json();
    const name = json?.name;
    if (!name) return "";
    return json?.subfolder ? `${json.subfolder}/${name}` : name;
}

function pickFiles({ directory = false, multiple = true } = {}) {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/png,image/jpeg,image/webp,image/bmp,image/gif";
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

function createButton(labelKey, fallback, extraClass = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `wosai-ai-btn${extraClass ? ` ${extraClass}` : ""}`;
    button.textContent = t(labelKey, fallback);
    return button;
}

function createBatchLoadImagesUI(node) {
    ensureWosaiStyles([
        ["wosai-ai-tools-css", new URL("./styles/ai-tools.css?v=1", import.meta.url).href],
    ]);
    const listWidget = getWidget(node, "image_list");
    hideSerializableWidget(listWidget);

    const root = document.createElement("div");
    root.className = "wosai-ai-panel";

    const toolbar = document.createElement("div");
    toolbar.className = "wosai-ai-toolbar";
    const selectBtn = createButton("nodes.batchLoadImages.selectImages", "Select Images");
    const addBtn = createButton("nodes.batchLoadImages.addImages", "Add Images");
    const folderBtn = createButton("nodes.batchLoadImages.selectFolder", "Select Folder");
    const queueAllBtn = createButton("nodes.batchLoadImages.queueAll", "Queue All");
    const queueOneBtn = createButton("nodes.batchLoadImages.queueCurrent", "Queue Current");
    const clearBtn = createButton("nodes.batchLoadImages.clear", "Clear", "wosai-ai-btn--danger");
    toolbar.append(selectBtn, addBtn, folderBtn, queueAllBtn, queueOneBtn, clearBtn);

    const info = document.createElement("div");
    info.className = "wosai-ai-info";

    const drop = document.createElement("div");
    drop.className = "wosai-ai-drop";
    drop.textContent = t("nodes.batchLoadImages.dropHint", "Drop images here or use the buttons above");

    const grid = document.createElement("div");
    grid.className = "wosai-ai-grid";

    const getNames = () => parseImageList(listWidget?.value);

    const writeNames = (names, { notify = true } = {}) => {
        if (!listWidget) return;
        listWidget.value = formatImageList(names);
        if (notify) listWidget.callback?.(listWidget.value);
        app.graph?.setDirtyCanvas?.(true, false);
    };

    const updateInfo = () => {
        info.textContent = `${t("nodes.batchLoadImages.selected", "Images")}: ${getNames().length}`;
    };

    const redraw = () => {
        const names = getNames();
        grid.replaceChildren();
        if (!names.length) {
            const empty = document.createElement("div");
            empty.className = "wosai-ai-empty";
            empty.textContent = t("nodes.batchLoadImages.empty", "No images selected");
            grid.appendChild(empty);
        }
        const fragment = document.createDocumentFragment();
        names.forEach((name, index) => {
            const card = document.createElement("div");
            card.className = "wosai-ai-card";

            const thumb = document.createElement("div");
            thumb.className = "wosai-ai-thumb";
            const image = document.createElement("img");
            image.src = viewUrl(name);
            image.alt = name;
            image.loading = "lazy";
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
                redraw();
            });
            thumb.append(image, remove);

            const label = document.createElement("div");
            label.className = "wosai-ai-label";
            label.textContent = name;
            label.title = name;

            card.append(thumb, label);
            fragment.appendChild(card);
        });
        grid.appendChild(fragment);
        updateInfo();
    };

    const uploadFiles = async (files, { replace = false } = {}) => {
        const images = Array.from(files || []).filter((file) => {
            if (!file) return false;
            if (file.type) return file.type.startsWith("image/");
            return hasImageExtension(file);
        });
        if (!images.length) return;
        const uploaded = [];
        try {
            for (const file of images) {
                const name = await uploadImage(file);
                if (name) uploaded.push(name);
            }
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] upload failed", error);
            showToast(t("nodes.batchLoadImages.uploadFailed", "Image upload failed"), { icon: "warning" });
        }
        if (!uploaded.length) return;
        const existing = replace ? [] : getNames();
        writeNames(existing.concat(uploaded));
        redraw();
    };

    selectBtn.addEventListener("click", async () => {
        const files = await pickFiles({ multiple: true });
        await uploadFiles(files, { replace: true });
    });
    addBtn.addEventListener("click", async () => {
        const files = await pickFiles({ multiple: true });
        await uploadFiles(files, { replace: false });
    });
    folderBtn.addEventListener("click", async () => {
        let files = await pickFiles({ directory: true, multiple: true });
        files = files
            .filter(hasImageExtension)
            .sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name));
        await uploadFiles(files, { replace: true });
    });
    clearBtn.addEventListener("click", () => {
        writeNames([]);
        redraw();
    });
    drop.addEventListener("click", () => selectBtn.click());
    drop.addEventListener("dragover", (event) => {
        event.preventDefault();
        event.stopPropagation();
        drop.classList.add("is-dragover");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("is-dragover"));
    drop.addEventListener("drop", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        drop.classList.remove("is-dragover");
        await uploadFiles(Array.from(event.dataTransfer?.files || []), { replace: false });
    });

    queueOneBtn.addEventListener("click", async () => {
        try {
            const prompt = await app.graphToPrompt();
            await api.queuePrompt(0, prompt);
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] queue current failed", error);
        }
    });
    queueAllBtn.addEventListener("click", async () => {
        const maxWidget = getWidget(node, "max_images");
        const maxImages = Number(maxWidget?.value) || 0;
        let names = getNames();
        if (maxImages > 0) names = names.slice(0, maxImages);
        if (!names.length) {
            showToast(t("nodes.batchLoadImages.empty", "No images selected"), { icon: "warning" });
            return;
        }
        try {
            const basePrompt = await app.graphToPrompt();
            const hasMode = Boolean(getWidget(node, "mode"));
            for (let index = 0; index < names.length; index += 1) {
                const patch = hasMode ? { mode: "single", index } : { index };
                const prompt = patchPromptNodeInputs(basePrompt, node.id, patch);
                if (!prompt) continue;
                await api.queuePrompt(0, prompt);
            }
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] queue all failed", error);
        }
    });

    const origListCallback = listWidget?.callback;
    if (listWidget) {
        listWidget.callback = function (value) {
            const result = origListCallback?.call(this, value);
            redraw();
            return result;
        };
    }

    root.append(toolbar, info, drop, grid);
    addSizedDOMWidget(node, "wosai_batch_load_images_ui", "customwidget", root, {
        height: 360,
        getMinHeight: () => 220,
        getMaxHeight: () => 520,
    });
    redraw();
    return { redraw, root };
}

app.registerExtension({
    name: "WOSAI.BatchLoadImages",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        applyNodeDefTranslation(nodeData);
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            this._wosaiBatchLoadImagesUI = createBatchLoadImagesUI(this);
            this.setSize?.([Math.max(420, this.size?.[0] || 0), Math.max(420, this.size?.[1] || 0)]);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiBatchLoadImagesUI?.redraw?.();
            return result;
        };
    },
});
