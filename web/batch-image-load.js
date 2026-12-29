import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { labelOf, normalizeMetas, serializeMetas, thumbUrl } from "./shared/batch-image-core.js";

function findWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setupBatchWidget(node) {
    ensureWosaiStyles([
        ["wosai-batch-css", new URL("./styles/batch-image-load.css?v=1", import.meta.url).href],
    ]);
    node.flags = node.flags || {};
    node.flags.allow_file_drops = true;
    const jsonWidget = findWidget(node, "images_json");
    hideSerializableWidget(jsonWidget);

    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.accept = "image/*";
    input.hidden = true;
    document.body.appendChild(input);

    const root = document.createElement("div");
    root.className = "wosai-batch";
    const toolbar = document.createElement("div");
    toolbar.className = "wosai-batch-toolbar";
    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.textContent = t("nodes.batchImageLoad.select", "Select Images");
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.textContent = t("nodes.batchImageLoad.clear", "Clear");
    const count = document.createElement("span");
    count.className = "wosai-batch-count";
    toolbar.append(pickBtn, clearBtn, count);
    const grid = document.createElement("div");
    grid.className = "wosai-batch-grid";
    root.append(toolbar, grid);

    let metas = normalizeMetas(jsonWidget?.value || node.properties?.wosai_batch_metas || []);

    const render = () => {
        grid.replaceChildren();
        for (const meta of metas) {
            const card = document.createElement("figure");
            card.className = "wosai-batch-item";
            card.title = labelOf(meta);
            const img = document.createElement("img");
            img.loading = "lazy";
            img.alt = labelOf(meta);
            img.src = thumbUrl(meta);
            const caption = document.createElement("figcaption");
            caption.textContent = meta.filename;
            card.append(img, caption);
            grid.appendChild(card);
        }
        count.textContent = `${t("nodes.batchImageLoad.count", "Loaded")} ${metas.length}`;
        app.graph?.setDirtyCanvas?.(true, true);
    };

    const sync = () => {
        const value = serializeMetas(metas);
        if (jsonWidget) jsonWidget.value = value;
        node.properties = node.properties || {};
        node.properties.wosai_batch_metas = metas;
        render();
    };

    const upload = async (files) => {
        for (const file of Array.from(files || [])) {
            const form = new FormData();
            form.append("image", file, file.name);
            form.append("type", "temp");
            try {
                const response = await api.fetchApi("/upload/image", { method: "POST", body: form });
                if (!response.ok) continue;
                const data = await response.json();
                const meta = {
                    filename: data.name || file.name,
                    subfolder: data.subfolder || "",
                    type: data.type || "temp",
                };
                const clean = normalizeMetas([meta])[0];
                if (clean) metas.push(clean);
            } catch (error) {
                console.warn("[WOSAI] batch image upload failed", error);
            }
        }
        sync();
    };

    input.addEventListener("change", () => {
        upload(input.files);
        input.value = "";
    });
    pickBtn.addEventListener("click", () => input.click());
    clearBtn.addEventListener("click", () => {
        metas = [];
        sync();
    });

    node.onDroppedFiles = async (files) => {
        if (!files?.length) return false;
        await upload(files);
        return true;
    };
    node.onDragAndDropFile = async (file) => {
        if (!file) return false;
        await upload([file]);
        return true;
    };
    node.onDropFile = async (file) => {
        if (!file) return false;
        await upload([file]);
        return true;
    };
    node.onDragOver = () => true;
    node.onDragLeave = () => true;

    addSizedDOMWidget(node, "wosai_batch_ui", "div", root, {
        height: 176,
        getMinHeight: () => 96,
        getMaxHeight: () => 260,
    });
    render();

    node._wosaiBatch = {
        syncFromWidget: () => {
            metas = normalizeMetas(jsonWidget?.value || []);
            render();
        },
        cleanup: () => input.remove(),
    };
}

app.registerExtension({
    name: "WOSAI.BatchImageLoad",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "WOSAI_BatchImageLoad") return;
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            setupBatchWidget(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiBatch?.syncFromWidget();
            return result;
        };
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wosaiBatch?.cleanup();
            return origRemoved?.apply(this, arguments);
        };
    },
});
