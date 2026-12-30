import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";
import {
    formatPromptList,
    parsePromptList,
    patchPromptNodeInputs,
    splitPromptLines,
} from "./shared/ai-tools-core.js";

const NODE_TYPE = "WOSAI_PromptQueue";

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function createButton(labelKey, fallback, extraClass = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `wosai-ai-btn${extraClass ? ` ${extraClass}` : ""}`;
    button.textContent = t(labelKey, fallback);
    return button;
}

function pickTxtFiles({ directory = false, multiple = true } = {}) {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".txt,text/plain";
        input.multiple = multiple;
        input.style.display = "none";
        if (directory) {
            input.webkitdirectory = true;
            input.directory = true;
        }
        document.body.appendChild(input);
        const finish = () => {
            const files = Array.from(input.files || []).filter(
                (file) => !file.name || file.name.toLowerCase().endsWith(".txt"),
            );
            input.remove();
            resolve(files);
        };
        input.addEventListener("change", finish, { once: true });
        input.addEventListener("cancel", finish, { once: true });
        input.click();
    });
}

async function readTxt(file) {
    try {
        return await file.text();
    } catch {
        return "";
    }
}

function createPromptQueueUI(node) {
    ensureWosaiStyles([
        ["wosai-ai-tools-css", new URL("./styles/ai-tools.css?v=9", import.meta.url).href],
    ]);
    const jsonWidget = getWidget(node, "prompts_json");
    hideSerializableWidget(jsonWidget);

    const root = document.createElement("div");
    root.className = "wosai-ai-panel";

    const toolbar = document.createElement("div");
    toolbar.className = "wosai-ai-toolbar";
    const addBtn = createButton("nodes.promptQueue.add", "Add");
    const importSplitBtn = createButton("nodes.promptQueue.importSplit", "Import TXT");
    const importSingleBtn = createButton("nodes.promptQueue.importSingle", "Append TXT");
    const folderBtn = createButton("nodes.promptQueue.importFolder", "Import Folder");
    const queueAllBtn = createButton("nodes.promptQueue.queueAll", "Queue All");
    const queueOneBtn = createButton("nodes.promptQueue.queueCurrent", "Queue Current");
    const clearBtn = createButton("nodes.promptQueue.clear", "Clear", "wosai-ai-btn--danger");
    toolbar.append(
        addBtn,
        importSplitBtn,
        importSingleBtn,
        folderBtn,
        queueAllBtn,
        queueOneBtn,
        clearBtn,
    );

    const info = document.createElement("div");
    info.className = "wosai-ai-info";

    const drop = document.createElement("div");
    drop.className = "wosai-ai-drop";
    drop.textContent = t("nodes.promptQueue.dropHint", "Drop .txt files here");

    const list = document.createElement("div");
    list.className = "wosai-ai-list";

    const getItems = () => parsePromptList(jsonWidget?.value);

    const updateInfo = () => {
        info.textContent = `${t("nodes.promptQueue.count", "Prompts")}: ${getItems().length}`;
    };

    const writeItems = (items) => {
        if (!jsonWidget) return;
        jsonWidget.value = formatPromptList(items);
        app.graph?.setDirtyCanvas?.(true, false);
        updateInfo();
    };

    const renderCards = () => {
        const items = getItems();
        list.replaceChildren();
        if (!items.length) {
            const empty = document.createElement("div");
            empty.className = "wosai-ai-empty";
            empty.textContent = t("nodes.promptQueue.empty", "No prompts yet");
            list.appendChild(empty);
            updateInfo();
            return;
        }
        const fragment = document.createDocumentFragment();
        items.forEach((text, index) => {
            const card = document.createElement("div");
            card.className = "wosai-ai-card";

            const head = document.createElement("div");
            head.className = "wosai-ai-card-head";
            const label = document.createElement("span");
            label.className = "wosai-ai-index";
            label.textContent = `#${index + 1}`;
            const remove = createButton("nodes.promptQueue.delete", "Delete", "wosai-ai-btn--danger");
            remove.addEventListener("click", () => {
                const next = getItems();
                next.splice(index, 1);
                writeItems(next);
                renderCards();
            });
            head.append(label, remove);

            const textarea = document.createElement("textarea");
            textarea.className = "wosai-ai-textarea";
            textarea.value = text;
            textarea.placeholder = `${t("nodes.promptQueue.placeholder", "Prompt")} #${index + 1}`;
            textarea.addEventListener("input", () => {
                const next = getItems();
                next[index] = textarea.value;
                writeItems(next);
            });

            card.append(head, textarea);
            fragment.appendChild(card);
        });
        list.appendChild(fragment);
        updateInfo();
    };

    const appendSingle = (text) => {
        const normalized = String(text ?? "")
            .replace(/\r\n?/g, "\n")
            .trimEnd();
        if (!normalized) return;
        const next = getItems();
        next.push(normalized);
        writeItems(next);
        renderCards();
    };

    const importSplitFiles = async (files) => {
        const all = [];
        for (const file of files) {
            const content = await readTxt(file);
            all.push(...splitPromptLines(content));
        }
        if (!all.length) return;
        writeItems(all);
        renderCards();
    };

    const importFolderFiles = async (files) => {
        const sorted = [...files].sort((a, b) =>
            (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name),
        );
        const all = [];
        for (const file of sorted) {
            const content = await readTxt(file);
            const normalized = String(content ?? "")
                .replace(/\r\n?/g, "\n")
                .trim();
            if (normalized) all.push(normalized);
        }
        if (!all.length) return;
        writeItems(all);
        renderCards();
    };

    addBtn.addEventListener("click", () => {
        const next = getItems();
        next.push("");
        writeItems(next);
        renderCards();
        const textareas = list.querySelectorAll("textarea");
        textareas[textareas.length - 1]?.focus();
    });
    importSplitBtn.addEventListener("click", async () => {
        const files = await pickTxtFiles({ multiple: true });
        if (!files.length) return;
        try {
            await importSplitFiles(files);
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] import txt failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { icon: "warning" });
        }
    });
    importSingleBtn.addEventListener("click", async () => {
        const files = await pickTxtFiles({ multiple: false });
        if (!files.length) return;
        try {
            appendSingle(await readTxt(files[0]));
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] append txt failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { icon: "warning" });
        }
    });
    folderBtn.addEventListener("click", async () => {
        const files = await pickTxtFiles({ directory: true, multiple: true });
        if (!files.length) return;
        try {
            await importFolderFiles(files);
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] import folder failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { icon: "warning" });
        }
    });
    clearBtn.addEventListener("click", () => {
        writeItems([]);
        renderCards();
    });

    drop.addEventListener("click", () => importSplitBtn.click());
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
        const files = Array.from(event.dataTransfer?.files || []).filter((file) =>
            String(file.name || "").toLowerCase().endsWith(".txt"),
        );
        if (!files.length) return;
        if (files.length === 1) {
            await importSplitFiles(files);
        } else {
            await importFolderFiles(files);
        }
    });

    queueOneBtn.addEventListener("click", async () => {
        try {
            const prompt = await app.graphToPrompt();
            await api.queuePrompt(0, prompt);
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] queue current failed", error);
            showToast(t("nodes.promptQueue.queueFailed", "Queue failed"), { icon: "warning" });
        }
    });
    queueAllBtn.addEventListener("click", async () => {
        const indices = getItems()
            .map((text, index) => (String(text).trim() ? index : -1))
            .filter((index) => index >= 0);
        if (!indices.length) {
            showToast(t("nodes.promptQueue.empty", "No prompts yet"), { icon: "warning" });
            return;
        }
        try {
            const basePrompt = await app.graphToPrompt();
            for (const index of indices) {
                const prompt = patchPromptNodeInputs(basePrompt, node.id, { index });
                if (!prompt) continue;
                await api.queuePrompt(0, prompt);
            }
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] queue all failed", error);
            showToast(t("nodes.promptQueue.queueFailed", "Queue failed"), { icon: "warning" });
        }
    });

    if (jsonWidget) {
        const origJsonCallback = jsonWidget.callback;
        jsonWidget.callback = function (value) {
            const result = origJsonCallback?.call(this, value);
            renderCards();
            return result;
        };
    }
    const indexWidget = getWidget(node, "index");
    if (indexWidget) {
        const origIndexCallback = indexWidget.callback;
        indexWidget.callback = function (value) {
            const result = origIndexCallback?.call(this, value);
            updateInfo();
            return result;
        };
    }

    root.append(toolbar, info, drop, list);
    addSizedDOMWidget(node, "wosai_prompt_queue_ui", "customwidget", root, {
        height: 360,
        getMinHeight: () => 220,
        getMaxHeight: () => 520,
    });
    renderCards();
    return { redraw: renderCards, root };
}

app.registerExtension({
    name: "WOSAI.PromptQueue",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        applyNodeDefTranslation(nodeData);
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            this._wosaiPromptQueueUI = createPromptQueueUI(this);
            this.setSize?.([Math.max(460, this.size?.[0] || 0), Math.max(480, this.size?.[1] || 0)]);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiPromptQueueUI?.redraw?.();
            return result;
        };
    },
});
