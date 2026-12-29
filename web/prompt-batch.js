import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { nextBatchIndex, parsePromptItems, serializePromptItems } from "./shared/text-video-core.js";

const NODE_TYPE = "WOSAI_PromptBatch";

function findWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setupPromptBatchWidget(node) {
    ensureWosaiStyles([
        ["wosai-pbatch-css", new URL("./styles/prompt-batch.css?v=1", import.meta.url).href],
    ]);
    const jsonWidget = findWidget(node, "prompts_json");
    hideSerializableWidget(jsonWidget);

    const root = document.createElement("div");
    root.className = "wosai-pbatch";
    const toolbar = document.createElement("div");
    toolbar.className = "wosai-pbatch-toolbar";
    const label = document.createElement("span");
    label.textContent = t("nodes.promptBatch.count", "Prompts");
    const count = document.createElement("span");
    count.className = "wosai-pbatch-count";
    toolbar.append(label, count);

    const editor = document.createElement("textarea");
    editor.className = "wosai-pbatch-editor";
    editor.spellcheck = false;
    editor.placeholder = t("nodes.promptBatch.hint", "One prompt per line");

    const items = parsePromptItems(jsonWidget?.value || "[]");
    editor.value = items.join("\n");
    const render = () => {
        const current = parsePromptItems(jsonWidget?.value || "[]");
        count.textContent = String(current.length);
    };

    editor.addEventListener("input", () => {
        const lines = editor.value.split(/\r?\n/);
        const value = serializePromptItems(lines);
        if (jsonWidget) jsonWidget.value = value;
        render();
    });
    root.append(toolbar, editor);
    addSizedDOMWidget(node, "wosai_pbatch_ui", "div", root, {
        height: 128,
        getMinHeight: () => 72,
        getMaxHeight: () => 220,
    });
    render();

    node._wosaiPromptBatch = {
        syncFromWidget: () => {
            editor.value = parsePromptItems(jsonWidget?.value || "[]").join("\n");
            render();
        },
    };
}

api.addEventListener("executed", (event) => {
    const message = event?.detail ?? event;
    const node = app.graph?._nodes_by_id?.[message?.node];
    if (!node || node.type !== NODE_TYPE) return;
    const autoWidget = findWidget(node, "auto_increment");
    if (!autoWidget?.value) return;
    const output = message?.output?.wosai_prompt_batch?.[0] || message?.output;
    const total = Number(output?.total);
    const index = Number(output?.index);
    if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(index)) return;
    const indexWidget = findWidget(node, "index");
    if (!indexWidget) return;
    const next = nextBatchIndex(index, total);
    if (indexWidget.value !== next) {
        indexWidget.value = next;
        app.graph?.setDirtyCanvas?.(true, false);
    }
});

app.registerExtension({
    name: "WOSAI.PromptBatch",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            setupPromptBatchWidget(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiPromptBatch?.syncFromWidget();
            return result;
        };
    },
});
