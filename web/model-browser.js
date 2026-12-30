import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { t } from "./shared/i18n.js";
import { ensureWosaiStyles } from "./shared/dom-widget.js";
import {
    filterModels, isModelWidget, notesUrl, normalizeNotes, previewUrl, uniqueValues,
} from "./shared/model-browser-core.js";

ensureWosaiStyles([
    ["wosai-model-browser-css", new URL("./styles/model-browser.css?v=1", import.meta.url).href],
]);

const TYPE_ALIASES = { ckpt: "checkpoints", checkpoint: "checkpoints", lora: "loras", control: "controlnet" };
let activeDialog = null;

function inferType(widget, node, forced) {
    if (forced) return forced;
    const typeWidget = node?.widgets?.find((w) => w.name === "model_type");
    if (typeWidget?.value) return String(typeWidget.value);
    const name = String(widget?.name || "").toLowerCase();
    for (const [key, value] of Object.entries(TYPE_ALIASES)) {
        if (name.includes(key)) return value;
    }
    return "checkpoints";
}

function closeDialog() {
    activeDialog?.remove();
    activeDialog = null;
}

async function openBrowser(widget, node, forcedType) {
    if (!widget) return;
    closeDialog();
    const type = inferType(widget, node, forcedType);
    const dialog = document.createElement("div");
    dialog.className = "wosai-mb-backdrop";
    const panel = document.createElement("div");
    panel.className = "wosai-mb-panel";
    const header = document.createElement("div");
    header.className = "wosai-mb-header";
    const title = document.createElement("strong");
    title.textContent = `${t("nodes.modelBrowser.title", "Model Browser")} · ${type}`;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = t("nodes.modelBrowser.close", "Close");
    header.append(title, closeBtn);
    const filters = document.createElement("div");
    filters.className = "wosai-mb-filters";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = t("nodes.modelBrowser.search", "Search models");
    const baseSelect = document.createElement("select");
    const fpSelect = document.createElement("select");
    const nsfwLabel = document.createElement("label");
    const nsfwToggle = document.createElement("input");
    nsfwToggle.type = "checkbox";
    nsfwLabel.append(nsfwToggle, document.createTextNode(t("nodes.modelBrowser.nsfw", "Show NSFW")));
    filters.append(search, baseSelect, fpSelect, nsfwLabel);
    const grid = document.createElement("div");
    grid.className = "wosai-mb-grid";
    panel.append(header, filters, grid);
    dialog.appendChild(panel);
    document.body.appendChild(dialog);
    activeDialog = dialog;
    closeBtn.addEventListener("click", closeDialog);
    dialog.addEventListener("click", (event) => {
        if (event.target === dialog) closeDialog();
    });

    let models = [];
    const render = () => {
        const base = baseSelect.value;
        const fp = fpSelect.value;
        const visible = filterModels(models, search.value, base, fp, nsfwToggle.checked);
        grid.replaceChildren();
        for (const model of visible) {
            const card = document.createElement("div");
            card.className = "wosai-mb-card";
            const cover = document.createElement("div");
            cover.className = "wosai-mb-cover";
            if (model.has_preview) {
                const img = document.createElement("img");
                img.loading = "lazy";
                img.alt = model.name;
                img.src = previewUrl(type, model.name);
                cover.appendChild(img);
            }
            const info = document.createElement("div");
            info.className = "wosai-mb-info";
            const name = document.createElement("div");
            name.className = "wosai-mb-name";
            name.textContent = model.name_cn || model.title || model.name || "";
            name.title = model.name || "";
            const meta = document.createElement("div");
            meta.className = "wosai-mb-meta";
            meta.textContent = [model.base_model, model.fp_format].filter(Boolean).join(" · ");
            info.append(name, meta);
            const actions = document.createElement("div");
            actions.className = "wosai-mb-actions";
            const pick = document.createElement("button");
            pick.type = "button";
            pick.textContent = t("nodes.modelBrowser.pick", "Select");
            pick.addEventListener("click", () => {
                widget.value = model.name;
                widget.callback?.(model.name);
                app.graph?.setDirtyCanvas?.(true, true);
                closeDialog();
            });
            const notesBtn = document.createElement("button");
            notesBtn.type = "button";
            notesBtn.textContent = t("nodes.modelBrowser.notes", "Notes");
            notesBtn.addEventListener("click", () => openNotes(type, model.name));
            actions.append(pick, notesBtn);
            card.append(cover, info, actions);
            grid.appendChild(card);
        }
    };

    const refreshOptions = () => {
        const bases = uniqueValues(models, "base_model");
        const fps = uniqueValues(models, "fp_format");
        baseSelect.replaceChildren(new Option(t("nodes.modelBrowser.all", "All"), ""));
        for (const value of bases) baseSelect.append(new Option(value, value));
        fpSelect.replaceChildren(new Option(t("nodes.modelBrowser.all", "All"), ""));
        for (const value of fps) fpSelect.append(new Option(value, value));
    };

    search.addEventListener("input", render);
    baseSelect.addEventListener("change", render);
    fpSelect.addEventListener("change", render);
    nsfwToggle.addEventListener("change", render);
    try {
        const response = await api.fetchApi(`/api/wosai/models?type=${encodeURIComponent(type)}`);
        if (response.ok) models = await response.json();
    } catch (error) {
        console.warn("[WOSAI] model catalog failed", error);
    }
    refreshOptions();
    render();
}

async function openNotes(type, name) {
    let items = [];
    try {
        const response = await api.fetchApi(notesUrl(type, name));
        if (response.ok) items = (await response.json()).items || [];
    } catch (error) {
        console.warn("[WOSAI] model notes load failed", error);
    }
    const box = document.createElement("div");
    box.className = "wosai-mb-notes";
    const text = document.createElement("textarea");
    text.value = normalizeNotes(items).map((item) => `# ${item.title}\n${item.content}`).join("\n\n");
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = t("nodes.modelBrowser.saveNotes", "Save Notes");
    const status = document.createElement("span");
    save.addEventListener("click", async () => {
        try {
            const response = await api.fetchApi(notesUrl(type, name), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ type, name, items: [{ title: name, content: text.value }] }),
            });
            status.textContent = response.ok
                ? t("nodes.modelBrowser.saved", "Saved")
                : t("nodes.modelBrowser.saveFailed", "Save failed");
        } catch (error) {
            console.warn("[WOSAI] model notes save failed", error);
            status.textContent = t("nodes.modelBrowser.saveFailed", "Save failed");
        }
    });
    box.append(text, save, status);
    activeDialog?.querySelector(".wosai-mb-panel")?.appendChild(box);
}

function attachDomTrigger(widget, node) {
    if (!widget || widget.__wosaiBrowseAttached) return;
    const el = widget.element || widget.inputEl;
    if (!el?.parentElement) return;
    widget.__wosaiBrowseAttached = true;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "wosai-mb-trigger";
    btn.textContent = t("nodes.modelBrowser.browse", "Browse");
    btn.addEventListener("click", (event) => {
        event.stopPropagation();
        openBrowser(widget, node);
    });
    el.parentElement.appendChild(btn);
}

function scanNode(node) {
    for (const widget of node?.widgets || []) {
        if (isModelWidget(widget)) attachDomTrigger(widget, node);
    }
}

app.registerExtension({
    name: "WOSAI.ModelBrowser",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === "WOSAI_ModelBrowser") {
            const origCreated = nodeType.prototype.onNodeCreated;
            nodeType.prototype.onNodeCreated = function () {
                const result = origCreated?.apply(this, arguments);
                const typeWidget = this.widgets?.find((w) => w.name === "model_type");
                const modelWidget = this.widgets?.find((w) => w.name === "selected_model");
                if (typeWidget && modelWidget) {
                    const orig = typeWidget.callback;
                    typeWidget.callback = function (value) {
                        orig?.apply(this, arguments);
                        api.fetchApi(`/api/wosai/models?type=${encodeURIComponent(value)}`)
                            .then((response) => response.ok ? response.json() : [])
                            .then((models) => {
                                const names = (models || []).map((m) => m.name).filter(Boolean);
                                modelWidget.options.values = names;
                                if (!names.includes(modelWidget.value)) {
                                    modelWidget.value = names[0] || "";
                                }
                                app.graph?.setDirtyCanvas?.(true, true);
                            })
                            .catch((error) => console.warn("[WOSAI] model reload failed", error));
                    };
                }
                const browseBtn = this.addWidget(
                    "button", t("nodes.modelBrowser.browse", "Browse"),
                    null, () => openBrowser(modelWidget, this, typeWidget?.value),
                );
                if (browseBtn) browseBtn.serialize = false;
                return result;
            };
            return;
        }
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            scanNode(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            scanNode(this);
            return result;
        };
        const origMenu = nodeType.prototype.getExtraMenuOptions;
        nodeType.prototype.getExtraMenuOptions = function (canvas, options) {
            const result = origMenu?.apply(this, arguments) || [];
            const target = (this.widgets || []).find(isModelWidget);
            if (target) {
                result.push({
                    content: t("nodes.modelBrowser.menu", "WOSAI Browse Model"),
                    callback: () => openBrowser(target, this),
                });
            }
            return result;
        };
    },
    loadedGraphNode(node) {
        scanNode(node);
    },
});
