import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, onLangChange, t } from "./shared/i18n.js";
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
    MAX_PROMPTS,
    MAX_PROMPT_LENGTH,
    MAX_TASKS_DEFAULT,
    MIN_QUEUE_YIELD_MS,
    SCOPE_CURRENT_LINE,
    SCOPE_FULL_WORKFLOW,
    buildBackendIndexMap,
    deepClone,
    extractPromptId,
    getPromptNodeEntry,
    isTxtFile,
    normalizeBatchSettings,
    normalizeMaxTasks,
    parsePromptText,
    parseStoredPrompts,
    prunePromptToConnectedLine,
    sanitizeCardItems,
    sanitizePromptItems,
    serializePromptItems,
    shuffleArray,
    splitTxtByLines,
} from "./shared/batch-prompt-core.js";

const NODE_TYPE_PROMPT = "WOSAI_BatchPrompt";
const NODE_TYPE_SETTINGS = "WOSAI_BatchEnhancedSettings";
const PROMPT_HIDDEN_WIDGETS = ["prompts_json", "index", "max_tasks"];
const SETTINGS_HIDDEN_WIDGETS = [
    "interval_seconds",
    "start_number",
    "random_order",
    "execution_scope",
];
const PROMPT_PANEL_MIN_HEIGHT = 330;
const PROMPT_PANEL_DEFAULT_HEIGHT = 460;
const PROMPT_PANEL_MAX_HEIGHT = 4000;
const PROMPT_NODE_MIN_WIDTH = 600;
const WIDGET_GUTTER = 16;
const SETTINGS_PANEL_HEIGHT = 168;
const SETTINGS_NODE_MIN_WIDTH = 360;
const CSS_URL = "./styles/batch-prompt.css?v=1";

const promptNodes = new Set();
const settingsNodes = new Set();
let offLangChange = null;

function tr(key, fallback, vars = null) {
    let text = t(key, fallback);
    if (vars) {
        for (const [name, value] of Object.entries(vars)) {
            text = text.replace(`{${name}}`, String(value));
        }
    }
    return text;
}

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setWidgetValue(node, name, value) {
    const widget = getWidget(node, name);
    if (!widget) return;
    widget.value = value;
    widget.callback?.(value);
    node.widgets_values = (node.widgets || []).map((item) => item.value);
    node.graph?.setDirtyCanvas?.(true, false);
}

function makeElement(tag, className, text = "") {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text) el.textContent = text;
    return el;
}

function setI18nLabel(el, key, fallback, attr = "textContent") {
    el.dataset.wosaiI18nKey = key;
    el.dataset.wosaiI18nFallback = fallback;
    if (attr !== "textContent") el.dataset.wosaiI18nAttr = attr;
    const value = t(key, fallback);
    if (attr === "textContent") el.textContent = value;
    else el.setAttribute(attr, value);
}

function refreshI18nLabels(root) {
    if (!root) return;
    for (const el of root.querySelectorAll("[data-wosai-i18n-key]")) {
        const value = t(el.dataset.wosaiI18nKey, el.dataset.wosaiI18nFallback || "");
        if (el.dataset.wosaiI18nAttr) el.setAttribute(el.dataset.wosaiI18nAttr, value);
        else el.textContent = value;
    }
}

function makeButton(className, key, fallback, onClick = null) {
    const button = makeElement("button", className);
    button.type = "button";
    setI18nLabel(button, key, fallback);
    if (onClick) button.addEventListener("click", onClick);
    return button;
}

function clampIndex(index, count) {
    if (count <= 0) return 0;
    const number = Number(index);
    const safe = Number.isFinite(number) ? Math.trunc(number) : 0;
    return Math.max(0, Math.min(count - 1, safe));
}

function readPrompts(node) {
    return parseStoredPrompts(getWidget(node, "prompts_json")?.value);
}

function writePrompts(node, items) {
    setWidgetValue(node, "prompts_json", serializePromptItems(items));
}

function readIndex(node) {
    const value = Number(getWidget(node, "index")?.value);
    return Number.isFinite(value) ? Math.trunc(value) : 0;
}

function writeIndex(node, index) {
    setWidgetValue(node, "index", Math.max(0, Math.trunc(Number(index) || 0)));
}

function readMaxTasks(node, fallback = MAX_TASKS_DEFAULT) {
    return normalizeMaxTasks(getWidget(node, "max_tasks")?.value, fallback);
}

function findLinkedNode(node, inputName) {
    const input = node?.inputs?.find((item) => item.name === inputName);
    const linkId = input?.link;
    if (linkId == null) return null;
    const graph = node.graph || app.graph;
    if (!graph) return null;
    let link = graph.links?.[linkId];
    if (!link && Array.isArray(graph.links)) {
        link = graph.links.find((item) => item?.id === linkId);
    }
    const originId = link?.origin_id ?? link?.originId ?? (Array.isArray(link) ? link[1] : null);
    if (originId == null) return null;
    return graph.getNodeById?.(Number(originId))
        || graph.getNodeById?.(originId)
        || (graph.links ? graph._nodes_by_id?.[originId] : null)
        || null;
}

function readBatchSettings(node) {
    const settingsNode = findLinkedNode(node, "enhanced_settings");
    if (!settingsNode) return normalizeBatchSettings({}, false);
    const value = (name, fallback) => getWidget(settingsNode, name)?.value ?? fallback;
    return normalizeBatchSettings(
        {
            interval_seconds: value("interval_seconds", 0),
            start_number: value("start_number", 1),
            random_order: value("random_order", false),
            execution_scope: value("execution_scope", SCOPE_CURRENT_LINE),
        },
        true,
    );
}

function sleepWithStop(node, milliseconds) {
    const total = Math.max(0, Number(milliseconds) || 0);
    return new Promise((resolve) => {
        const startedAt = Date.now();
        const tick = () => {
            if (node.__wosaiBatchStopRequested || Date.now() - startedAt >= total) {
                resolve();
                return;
            }
            setTimeout(tick, 50);
        };
        setTimeout(tick, Math.min(total, 50));
    });
}

async function deleteQueuedPromptIds(ids) {
    const response = await api.fetchApi("/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delete: ids }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
}

async function findPendingPromptIdsForNode(node) {
    const response = await api.fetchApi("/queue");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    const entries = [
        ...(Array.isArray(data?.queue_running) ? data.queue_running : []),
        ...(Array.isArray(data?.queue_pending) ? data.queue_pending : []),
    ];
    const key = String(node.id);
    const ids = [];
    for (const item of entries) {
        if (!Array.isArray(item) || item.length < 3) continue;
        const prompt = item[2];
        const outputs = prompt?.output && typeof prompt.output === "object"
            ? prompt.output
            : prompt;
        if (outputs && typeof outputs === "object" && key in outputs && item[1] != null) {
            ids.push(String(item[1]));
        }
    }
    return ids;
}

function logPruneInfo(info) {
    console.info("[WOSAI BatchPrompts] connected-line scope:", info);
}

function logPruneWarn(error) {
    console.warn("[WOSAI BatchPrompts] graph pruning skipped:", error);
}

function setupNode2PanelLayout(node, root, domWidget, getFallbackHeight) {
    let rafId = 0;
    let tries = 0;
    let observer = null;
    const apply = () => {
        rafId = 0;
        const host = document.querySelector(`[data-node-id="${node.id}"]`);
        if (host) {
            const computed = Number(domWidget?.computedHeight);
            const margin = Number(domWidget?.margin) || 0;
            const height = computed > margin * 2
                ? computed - margin * 2
                : getFallbackHeight();
            root.style.flex = "0 0 auto";
            root.style.height = `${height}px`;
            if (!(computed > margin * 2) && tries < 20) {
                tries += 1;
                rafId = requestAnimationFrame(apply);
            }
        } else {
            root.style.flex = "";
            root.style.height = `${getFallbackHeight()}px`;
        }
    };
    const schedule = () => {
        tries = 0;
        if (rafId) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(apply);
    };
    schedule();
    const host = document.querySelector(`[data-node-id="${node.id}"]`);
    if (host && typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver(schedule);
        observer.observe(host);
    }
    return {
        schedule,
        destroy() {
            if (rafId) cancelAnimationFrame(rafId);
            observer?.disconnect();
        },
    };
}

function createPromptUI(node) {
    ensureWosaiStyles([["wosai-batch-prompt-css", new URL(CSS_URL, import.meta.url).href]]);
    const hiddenWidgets = {};
    for (const name of PROMPT_HIDDEN_WIDGETS) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        hideSerializableWidget(widget);
        hiddenWidgets[name] = widget;
    }

    const root = makeElement("div", "wosai-bp-panel");
    root.setAttribute("data-wosai-batch-prompt", "1");
    for (const eventName of ["pointerdown", "mousedown", "dblclick"]) {
        root.addEventListener(eventName, (event) => event.stopPropagation(), { capture: true });
    }

    // 工具栏
    const toolbar = makeElement("div", "wosai-bp-row wosai-bp-bar");
    const batchBtn = makeButton("wosai-bp-btn wosai-bp-btn-primary", "nodes.batchPrompt.runBatch", "Run Batch");
    const singleBtn = makeButton("wosai-bp-btn wosai-bp-btn-success", "nodes.batchPrompt.runSingle", "Run Selected");
    const addBtn = makeButton("wosai-bp-btn", "nodes.batchPrompt.addCard", "Add Card");
    const importToggleBtn = makeButton("wosai-bp-btn", "nodes.batchPrompt.importToggle", "Import Text");
    const txtSplitBtn = makeButton("wosai-bp-btn", "nodes.batchPrompt.txtSplitImport", "Import Lines from TXT");
    const txtFolderBtn = makeButton("wosai-bp-btn", "nodes.batchPrompt.txtFolderImport", "Import TXT Folder");
    const clearBtn = makeButton("wosai-bp-btn wosai-bp-btn-danger", "nodes.batchPrompt.clear", "Clear");
    const stopBtn = makeButton("wosai-bp-btn wosai-bp-btn-warning", "nodes.batchPrompt.stop", "Stop");
    toolbar.append(
        batchBtn,
        singleBtn,
        addBtn,
        importToggleBtn,
        txtSplitBtn,
        txtFolderBtn,
        clearBtn,
        stopBtn,
    );

    // 导入文本区
    const importBox = makeElement("div", "wosai-bp-import-box wosai-bp-hidden");
    const importInput = makeElement("textarea", "wosai-bp-import-input");
    importInput.rows = 4;
    setI18nLabel(
        importInput,
        "nodes.batchPrompt.importPlaceholder",
        "Paste prompts: one per line, JSON array, or separate long prompts with ---",
        "placeholder",
    );
    const importActions = makeElement("div", "wosai-bp-row");
    const appendImportBtn = makeButton(
        "wosai-bp-btn wosai-bp-btn-small wosai-bp-btn-primary",
        "nodes.batchPrompt.appendImport",
        "Append Import",
    );
    const replaceImportBtn = makeButton(
        "wosai-bp-btn wosai-bp-btn-small",
        "nodes.batchPrompt.replaceImport",
        "Replace Import",
    );
    importActions.append(appendImportBtn, replaceImportBtn);
    importBox.append(importInput, importActions);

    // 最大任务数与计数
    const metaRow = makeElement("div", "wosai-bp-row");
    const limitWrap = makeElement("div", "wosai-bp-limit");
    const maxInput = makeElement("input", "wosai-bp-number");
    maxInput.type = "number";
    maxInput.min = "1";
    maxInput.max = "10000";
    maxInput.step = "1";
    maxInput.value = String(readMaxTasks(node));
    setI18nLabel(maxInput, "nodes.batchPrompt.maxTasksAria", "Max tasks", "aria-label");
    const maxLabel = makeElement("span");
    setI18nLabel(maxLabel, "nodes.batchPrompt.maxTasksLabel", "Max tasks");
    limitWrap.append(maxInput, maxLabel);
    const infoEl = makeElement("div", "wosai-bp-info");
    metaRow.append(limitWrap, infoEl);

    // 超限内联确认
    const confirmBox = makeElement("div", "wosai-bp-confirm wosai-bp-hidden");
    const confirmText = makeElement("div", "wosai-bp-confirm-text");
    const confirmActions = makeElement("div", "wosai-bp-row");
    const confirmContinueBtn = makeButton(
        "wosai-bp-btn wosai-bp-btn-small wosai-bp-btn-primary",
        "nodes.batchPrompt.confirmContinue",
        "Continue",
    );
    const confirmCancelBtn = makeButton(
        "wosai-bp-btn wosai-bp-btn-small",
        "nodes.batchPrompt.confirmCancel",
        "Cancel",
    );
    confirmActions.append(confirmContinueBtn, confirmCancelBtn);
    confirmBox.append(confirmText, confirmActions);

    const statusEl = makeElement("div", "wosai-bp-status");
    statusEl.setAttribute("role", "status");
    statusEl.setAttribute("aria-live", "polite");
    const grid = makeElement("div", "wosai-bp-grid");

    root.append(toolbar, importBox, metaRow, confirmBox, statusEl, grid);

    const state = {
        items: readPrompts(node),
        confirm: null,
        revision: 0,
    };
    if (state.items.length && readIndex(node) !== clampIndex(readIndex(node), state.items.length)) {
        writeIndex(node, clampIndex(readIndex(node), state.items.length));
    }

    const isRunning = () => Boolean(node.__wosaiBatchRunning);

    const setStatus = (message, tone = "") => {
        statusEl.textContent = String(message || "");
        if (tone) statusEl.dataset.tone = tone;
        else delete statusEl.dataset.tone;
    };

    const persist = () => {
        state.revision += 1;
        writePrompts(node, state.items);
    };

    const updateDisabled = () => {
        const running = isRunning();
        for (const button of [
            batchBtn,
            singleBtn,
            addBtn,
            importToggleBtn,
            txtSplitBtn,
            txtFolderBtn,
            clearBtn,
            appendImportBtn,
            replaceImportBtn,
        ]) {
            button.disabled = running;
        }
        maxInput.disabled = running;
        importInput.disabled = running;
        root.classList.toggle("is-running", running);
    };

    const hideConfirm = () => {
        state.confirm = null;
        confirmBox.classList.add("wosai-bp-hidden");
    };

    const showConfirm = (count, max, action) => {
        state.confirm = { count, max, action };
        confirmText.textContent = tr(
            "nodes.batchPrompt.confirmExceeded",
            "About to queue {count} tasks, exceeding Max tasks ({max}). Continue?",
            { count, max },
        );
        confirmBox.classList.remove("wosai-bp-hidden");
    };

    const refreshInfo = () => {
        const count = state.items.length;
        const current = count ? clampIndex(readIndex(node), count) + 1 : 0;
        infoEl.textContent = count
            ? tr(
                "nodes.batchPrompt.infoCount",
                "Total {count}, current #{current}",
                { count, current },
            )
            : tr("nodes.batchPrompt.infoCountEmpty", "Total 0, current #0");
    };

    const snapshotState = () => ({
        items: [...state.items],
        index: readIndex(node),
    });

    const restoreSnapshot = (snapshot) => {
        if (isRunning()) {
            const message = tr(
                "nodes.batchPrompt.runningBusy",
                "A batch is already running; stop it or wait for completion",
            );
            showToast(message, { type: "warning" });
            return;
        }
        state.items = [...snapshot.items];
        const target = clampIndex(snapshot.index, state.items.length);
        writeIndex(node, target);
        persist();
        hideConfirm();
        renderCards();
        setStatus(tr("nodes.batchPrompt.restored", "Restored"), "success");
    };

    const showTruncatedWarning = (result) => {
        if (!result?.itemsTruncated && !result?.textTruncated) return false;
        const message = tr(
            "nodes.batchPrompt.importedTruncated",
            "Content exceeded limits and was truncated to {items} items / {chars} chars",
            { items: MAX_PROMPTS, chars: MAX_PROMPT_LENGTH },
        );
        setStatus(message, "warning");
        showToast(message, { type: "warning" });
        return true;
    };

    const moveCard = (from, to) => {
        if (isRunning() || to < 0 || to >= state.items.length || from === to) return;
        const [moved] = state.items.splice(from, 1);
        state.items.splice(to, 0, moved);
        writeIndex(node, to);
        persist();
        hideConfirm();
        renderCards();
    };

    const deleteCard = (index) => {
        if (isRunning()) return;
        const count = state.items.length;
        if (index < 0 || index >= count) return;
        const snapshot = snapshotState();
        const current = clampIndex(readIndex(node), count);
        state.items.splice(index, 1);
        let next = current;
        if (index < current) next = current - 1;
        next = clampIndex(next, state.items.length);
        writeIndex(node, next);
        persist();
        hideConfirm();
        renderCards();
        const message = tr("nodes.batchPrompt.deleted", "Deleted prompt #{index}", {
            index: index + 1,
        });
        setStatus(message, "");
        showToast(message, {
            type: "warning",
            action: {
                label: tr("nodes.batchPrompt.undo", "Undo"),
                onClick: () => restoreSnapshot(snapshot),
            },
        });
    };

    const updateCardText = (index, value) => {
        if (isRunning() || index < 0 || index >= state.items.length) return null;
        state.items[index] = String(value ?? "");
        const saved = sanitizeCardItems(state.items);
        state.items = saved.items;
        persist();
        return saved;
    };

    function renderCards() {
        const count = state.items.length;
        const current = count ? clampIndex(readIndex(node), count) : 0;
        if (count && readIndex(node) !== current) writeIndex(node, current);
        refreshInfo();
        grid.replaceChildren();
        if (!count) {
            const empty = makeElement("div", "wosai-bp-empty");
            empty.textContent = t(
                "nodes.batchPrompt.emptyHint",
                "No prompts yet. Click Add Card or Import Text",
            );
            grid.appendChild(empty);
            return;
        }
        for (let index = 0; index < count; index += 1) {
            const card = makeElement(
                "div",
                `wosai-bp-card${index === current ? " is-active" : ""}`,
            );
            card.dataset.cardIndex = String(index);
            const head = makeElement("div", "wosai-bp-card-head");
            const indexEl = makeElement("span", "wosai-bp-index", `#${String(index + 1).padStart(2, "0")}`);
            const selectBtn = makeButton(
                "wosai-bp-btn wosai-bp-btn-small wosai-bp-btn-primary",
                "nodes.batchPrompt.selectCard",
                "Select",
                () => {
                    if (isRunning()) return;
                    writeIndex(node, index);
                    renderCards();
                    setStatus(
                        tr(
                            "nodes.batchPrompt.selectSingle",
                            "Selected #{index}; click Run Selected to queue it",
                            { index: index + 1 },
                        ),
                        "",
                    );
                },
            );
            const upBtn = makeButton(
                "wosai-bp-btn wosai-bp-btn-small wosai-bp-arrow",
                "nodes.batchPrompt.moveUpGlyph",
                "↑",
                () => moveCard(index, index - 1),
            );
            upBtn.title = t("nodes.batchPrompt.moveUpAria", "Move up");
            const downBtn = makeButton(
                "wosai-bp-btn wosai-bp-btn-small wosai-bp-arrow",
                "nodes.batchPrompt.moveDownGlyph",
                "↓",
                () => moveCard(index, index + 1),
            );
            downBtn.title = t("nodes.batchPrompt.moveDownAria", "Move down");
            upBtn.disabled = index === 0;
            downBtn.disabled = index === count - 1;
            const deleteBtn = makeButton(
                "wosai-bp-btn wosai-bp-btn-small wosai-bp-btn-danger",
                "nodes.batchPrompt.deleteCard",
                "Del",
                () => deleteCard(index),
            );
            deleteBtn.title = t("nodes.batchPrompt.deleteAria", "Delete");
            head.append(indexEl, selectBtn, upBtn, downBtn, deleteBtn);

            const textarea = makeElement("textarea", "wosai-bp-textarea");
            textarea.rows = 4;
            textarea.value = state.items[index] ?? "";
            textarea.dataset.wosaiCardTextarea = String(index);
            textarea.setAttribute(
                "aria-label",
                tr("nodes.batchPrompt.cardLabel", "Prompt #{index}", { index: index + 1 }),
            );
            textarea.addEventListener("change", () => {
                if (isRunning()) {
                    textarea.value = state.items[index] ?? "";
                    return;
                }
                const saved = updateCardText(index, textarea.value);
                if (saved) {
                    textarea.value = state.items[index] ?? "";
                    showTruncatedWarning(saved);
                }
                renderCards();
            });
            card.append(head, textarea);
            grid.appendChild(card);
        }
    }

    const queueOne = async (cardIndex, backendIndex, settings) => {
        node.__wosaiBatchRunning = true;
        updateDisabled();
        try {
            const prompt = await app.graphToPrompt();
            const promptNode = getPromptNodeEntry(prompt, node.id);
            if (!promptNode) throw new Error("Batch prompt node missing from graph");
            promptNode.inputs = promptNode.inputs || {};
            promptNode.inputs.index = backendIndex;
            prunePromptToConnectedLine(prompt, node, {
                scope: settings.scope,
                label: "prompt-single",
                onInfo: logPruneInfo,
                onWarn: logPruneWarn,
            });
            await api.queuePrompt(0, prompt);
            const message = tr(
                "nodes.batchPrompt.queuedSingle",
                "Queued prompt #{index}",
                { index: cardIndex + 1 },
            );
            setStatus(message, "success");
            showToast(message, { type: "success" });
        } catch (error) {
            console.warn("[WOSAI BatchPrompt] single queue failed", error);
            const message = tr(
                "nodes.batchPrompt.queuedSingleFailed",
                "Failed to queue prompt #{index}",
                { index: cardIndex + 1 },
            );
            setStatus(message, "error");
            showToast(message, { type: "error" });
        } finally {
            node.__wosaiBatchRunning = false;
            updateDisabled();
        }
    };

    const runSingle = async () => {
        if (isRunning()) {
            const message = tr(
                "nodes.batchPrompt.runningBusy",
                "A batch is already running; stop it or wait for completion",
            );
            showToast(message, { type: "warning" });
            return;
        }
        hideConfirm();
        const count = state.items.length;
        if (!count) {
            const message = tr("nodes.batchPrompt.noExecutable", "No executable prompts");
            setStatus(message, "warning");
            showToast(message, { type: "warning" });
            return;
        }
        const cardIndex = clampIndex(readIndex(node), count);
        if (!String(state.items[cardIndex] ?? "").trim()) {
            const message = tr(
                "nodes.batchPrompt.cardEmpty",
                "Card #{index} is empty and cannot be queued",
                { index: cardIndex + 1 },
            );
            setStatus(message, "warning");
            showToast(message, { type: "warning" });
            return;
        }
        const backendIndex = buildBackendIndexMap(state.items).get(cardIndex);
        if (backendIndex === undefined) {
            const message = tr("nodes.batchPrompt.noExecutable", "No executable prompts");
            setStatus(message, "warning");
            showToast(message, { type: "warning" });
            return;
        }
        await queueOne(cardIndex, backendIndex, readBatchSettings(node));
    };

    const runBatch = async (indices, settings) => {
        if (isRunning()) return;
        node.__wosaiBatchRunning = true;
        node.__wosaiBatchStopRequested = false;
        node.__wosaiBatchRemoved = false;
        node.__wosaiSubmittedPromptIds = [];
        updateDisabled();
        const indexMap = buildBackendIndexMap(state.items);
        let done = 0;
        let stopped = false;
        let failed = false;
        try {
            const basePrompt = await app.graphToPrompt();
            for (let position = 0; position < indices.length; position += 1) {
                if (node.__wosaiBatchStopRequested) {
                    stopped = true;
                    break;
                }
                const backendIndex = indexMap.get(indices[position]);
                if (backendIndex === undefined) continue;
                const prompt = deepClone(basePrompt);
                const promptNode = getPromptNodeEntry(prompt, node.id);
                if (!promptNode) throw new Error("Batch prompt node missing from graph");
                promptNode.inputs = promptNode.inputs || {};
                promptNode.inputs.index = backendIndex;
                prunePromptToConnectedLine(prompt, node, {
                    scope: settings.scope,
                    label: "prompt-batch",
                    onInfo: logPruneInfo,
                    onWarn: logPruneWarn,
                });
                const response = await api.queuePrompt(0, prompt);
                const promptId = extractPromptId(response);
                if (promptId) {
                    if (!Array.isArray(node.__wosaiSubmittedPromptIds)) {
                        node.__wosaiSubmittedPromptIds = [];
                    }
                    node.__wosaiSubmittedPromptIds.push(String(promptId));
                }
                done += 1;
                if (!node.__wosaiBatchRemoved) setStatus(
                    settings.intervalSeconds > 0
                        ? tr(
                            "nodes.batchPrompt.queueProgressInterval",
                            "Queued {done}/{total}, interval {interval}s",
                            {
                                done,
                                total: indices.length,
                                interval: settings.intervalSeconds,
                            },
                        )
                        : tr(
                            "nodes.batchPrompt.queueProgress",
                            "Queued {done}/{total}",
                            { done, total: indices.length },
                        ),
                    "",
                );
                if (node.__wosaiBatchStopRequested) {
                    if (promptId) {
                        try {
                            await deleteQueuedPromptIds([String(promptId)]);
                        } catch (error) {
                            console.warn("[WOSAI BatchPrompt] delete queued prompt failed", error);
                        }
                    }
                    stopped = true;
                    break;
                }
                if (position < indices.length - 1) {
                    await sleepWithStop(
                        node,
                        settings.intervalSeconds > 0
                            ? settings.intervalSeconds * 1000
                            : MIN_QUEUE_YIELD_MS,
                    );
                    if (node.__wosaiBatchStopRequested) {
                        stopped = true;
                        break;
                    }
                }
            }
        } catch (error) {
            failed = true;
            console.warn("[WOSAI BatchPrompt] batch queue failed", error);
        } finally {
            node.__wosaiBatchRunning = false;
            if (node.__wosaiBatchRemoved) {
                delete node.__wosaiBatchRunning;
                delete node.__wosaiBatchStopRequested;
                delete node.__wosaiBatchRemoved;
                delete node.__wosaiSubmittedPromptIds;
            } else {
                updateDisabled();
                if (failed) {
                    const message = tr(
                        "nodes.batchPrompt.batchFailed",
                        "Queue failed after {done}/{total} submissions",
                        { done, total: indices.length },
                    );
                    setStatus(message, "error");
                    showToast(message, { type: "error" });
                } else if (stopped) {
                    const message = tr(
                        "nodes.batchPrompt.batchStopped",
                        "Stopped after queuing {done}/{total}",
                        { done, total: indices.length },
                    );
                    setStatus(message, "warning");
                    showToast(message, { type: "warning" });
                } else {
                    const message = tr(
                        "nodes.batchPrompt.batchCompleted",
                        "Finished queuing {done}/{total}",
                        { done, total: indices.length },
                    );
                    setStatus(message, "success");
                    showToast(
                        tr("nodes.batchPrompt.batchQueuedToast", "Queued {count} tasks", {
                            count: done,
                        }),
                        { type: "success" },
                    );
                }
            }
        }
    };

    const handleBatchClick = async () => {
        if (isRunning()) {
            const message = tr(
                "nodes.batchPrompt.runningBusy",
                "A batch is already running; stop it or wait for completion",
            );
            showToast(message, { type: "warning" });
            return;
        }
        hideConfirm();
        const maxTasks = normalizeMaxTasks(maxInput.value, readMaxTasks(node));
        maxInput.value = String(maxTasks);
        setWidgetValue(node, "max_tasks", maxTasks);
        const settings = readBatchSettings(node);
        const candidates = [];
        for (let index = 0; index < state.items.length; index += 1) {
            if (!String(state.items[index] ?? "").trim()) continue;
            if (index + 1 < settings.startNumber) continue;
            candidates.push(index);
        }
        const indices = settings.random ? shuffleArray(candidates) : candidates;
        if (!indices.length) {
            const message = settings.startNumber > 1
                ? tr(
                    "nodes.batchPrompt.noExecutableFromStart",
                    "No executable prompts from #{start}",
                    { start: settings.startNumber },
                )
                : tr("nodes.batchPrompt.noExecutable", "No executable prompts");
            setStatus(message, "warning");
            showToast(message, { type: "warning" });
            return;
        }
        if (indices.length > maxTasks) {
            showConfirm(indices.length, maxTasks, () => {
                hideConfirm();
                void runBatch(indices, settings);
            });
            return;
        }
        await runBatch(indices, settings);
    };

    const handleStopClick = async () => {
        node.__wosaiBatchStopRequested = true;
        try {
            const pending = await findPendingPromptIdsForNode(node);
            const submitted = Array.isArray(node.__wosaiSubmittedPromptIds)
                ? node.__wosaiSubmittedPromptIds
                : [];
            const ids = Array.from(new Set([...submitted, ...pending]));
            if (!ids.length) {
                const message = tr(
                    "nodes.batchPrompt.stopRequestedNoQueue",
                    "Stop requested; no pending queue items found",
                );
                setStatus(message, "warning");
                showToast(message, { type: "warning" });
                return;
            }
            setStatus(
                tr(
                    "nodes.batchPrompt.stoppingPending",
                    "Stopping and removing {count} pending tasks...",
                    { count: ids.length },
                ),
                "warning",
            );
            await deleteQueuedPromptIds(ids);
            node.__wosaiSubmittedPromptIds = [];
            const message = tr(
                "nodes.batchPrompt.stoppedCleaned",
                "Stopped; pending tasks removed",
            );
            setStatus(message, "success");
            showToast(message, { type: "success" });
        } catch (error) {
            console.warn("[WOSAI BatchPrompt] stop failed", error);
            const message = tr(
                "nodes.batchPrompt.stopCleaningFailed",
                "Stop requested, but clearing the queue failed",
            );
            setStatus(message, "error");
            showToast(message, { type: "warning" });
        }
    };

    const handleClear = () => {
        if (isRunning()) return;
        hideConfirm();
        if (!state.items.length) {
            setStatus(tr("nodes.batchPrompt.clearedAlready", "Prompts are already empty"), "");
            return;
        }
        const snapshot = snapshotState();
        const count = state.items.length;
        state.items = [];
        writeIndex(node, 0);
        persist();
        renderCards();
        const message = tr("nodes.batchPrompt.cleared", "Cleared {count} prompts", { count });
        setStatus(message, "");
        showToast(message, {
            type: "warning",
            action: {
                label: tr("nodes.batchPrompt.undo", "Undo"),
                onClick: () => restoreSnapshot(snapshot),
            },
        });
    };

    const handleImport = (replace) => {
        if (isRunning()) return;
        const parsed = parsePromptText(importInput.value);
        if (!parsed.items.length) {
            const message = tr("nodes.batchPrompt.importNoValid", "No valid prompts imported");
            setStatus(message, "warning");
            showToast(message, { type: "warning" });
            return;
        }
        const snapshot = snapshotState();
        if (replace) {
            state.items = [...parsed.items];
            writeIndex(node, 0);
        } else {
            state.items = [...state.items, ...parsed.items];
        }
        const saved = sanitizeCardItems(state.items);
        state.items = saved.items;
        persist();
        hideConfirm();
        renderCards();
        const truncated = showTruncatedWarning(saved) || showTruncatedWarning(parsed);
        if (!truncated) {
            const message = replace
                ? tr(
                    "nodes.batchPrompt.importReplaced",
                    "Replaced with {count} prompts",
                    { count: parsed.items.length },
                )
                : tr(
                    "nodes.batchPrompt.importAppended",
                    "Appended {count} prompts",
                    { count: parsed.items.length },
                );
            setStatus(message, "success");
            showToast(message, {
                type: "success",
                action: replace && snapshot.items.some((item) => String(item).trim())
                    ? {
                        label: tr("nodes.batchPrompt.undo", "Undo"),
                        onClick: () => restoreSnapshot(snapshot),
                    }
                    : undefined,
            });
        }
    };

    const importTxtFiles = async (files, { splitLines, folder }) => {
        if (isRunning()) return;
        setStatus(
            folder
                ? tr("nodes.batchPrompt.importingTxtFolder", "Importing TXT folder...")
                : tr("nodes.batchPrompt.importingTxtSplit", "Splitting TXT by lines..."),
            "",
        );
        try {
            const txtFiles = files
                .filter(isTxtFile)
                .sort((left, right) => String(
                    left.webkitRelativePath || left.name,
                ).localeCompare(String(right.webkitRelativePath || right.name), "zh-Hans-CN"));
            if (!txtFiles.length) {
                const message = tr("nodes.batchPrompt.importNoValid", "No valid prompts imported");
                setStatus(message, "warning");
                showToast(message, { type: "warning" });
                return;
            }
            const collected = [];
            const revision = state.revision;
            for (const file of txtFiles) {
                let text = "";
                try {
                    text = await file.text();
                } catch (error) {
                    console.warn("[WOSAI BatchPrompt] read txt failed", error);
                    continue;
                }
                if (isRunning() || state.revision !== revision) {
                    setStatus("");
                    return;
                }
                if (splitLines) {
                    collected.push(...splitTxtByLines(text));
                } else {
                    const single = String(text || "").trim();
                    if (single) collected.push(single);
                }
            }
            const parsed = sanitizePromptItems(collected);
            if (!parsed.items.length) {
                const message = tr("nodes.batchPrompt.importNoValid", "No valid prompts imported");
                setStatus(message, "warning");
                showToast(message, { type: "warning" });
                return;
            }
            const before = state.items.length;
            state.items = [...state.items, ...parsed.items];
            const saved = sanitizeCardItems(state.items);
            state.items = saved.items;
            if (before === 0) writeIndex(node, 0);
            persist();
            hideConfirm();
            renderCards();
            const truncated = showTruncatedWarning(saved) || showTruncatedWarning(parsed);
            if (!truncated) {
                const message = folder
                    ? tr(
                        "nodes.batchPrompt.importTxtFolderDone",
                        "Imported {count} prompts from TXT folder",
                        { count: parsed.items.length },
                    )
                    : tr(
                        "nodes.batchPrompt.importTxtSplitDone",
                        "Imported {count} lines from TXT",
                        { count: parsed.items.length },
                    );
                setStatus(message, "success");
                showToast(message, { type: "success" });
            }
        } catch (error) {
            console.warn("[WOSAI BatchPrompt] txt import failed", error);
            const message = tr("nodes.batchPrompt.importReadFailed", "Failed to read TXT files");
            setStatus(message, "error");
            showToast(message, { type: "error" });
        }
    };

    const pickTxt = (directory) => {
        if (isRunning()) return;
        const chooser = document.createElement("input");
        chooser.type = "file";
        chooser.accept = ".txt,text/plain";
        chooser.className = "wosai-bp-hidden";
        chooser.dataset.wosaiTxtPicker = directory ? "folder" : "split";
        if (directory) {
            chooser.webkitdirectory = true;
            chooser.setAttribute("directory", "");
        } else {
            chooser.multiple = true;
        }
        chooser.addEventListener("change", () => {
            const files = Array.from(chooser.files || []);
            chooser.remove();
            if (files.length) {
                void importTxtFiles(files, { splitLines: !directory, folder: directory });
            }
        });
        root.appendChild(chooser);
        chooser.click();
    };

    maxInput.addEventListener("change", () => {
        const value = normalizeMaxTasks(maxInput.value, readMaxTasks(node));
        maxInput.value = String(value);
        setWidgetValue(node, "max_tasks", value);
        hideConfirm();
    });
    batchBtn.addEventListener("click", () => { void handleBatchClick(); });
    singleBtn.addEventListener("click", () => { void runSingle(); });
    addBtn.addEventListener("click", () => {
        if (isRunning()) return;
        if (state.items.length >= MAX_PROMPTS) {
            const message = tr(
                "nodes.batchPrompt.importedTruncated",
                "Content exceeded limits and was truncated to {items} items / {chars} chars",
                { items: MAX_PROMPTS, chars: MAX_PROMPT_LENGTH },
            );
            setStatus(message, "warning");
            showToast(message, { type: "warning" });
            return;
        }
        state.items.push("");
        writeIndex(node, state.items.length - 1);
        persist();
        hideConfirm();
        renderCards();
        grid.scrollTop = grid.scrollHeight;
    });
    importToggleBtn.addEventListener("click", () => {
        importBox.classList.toggle("wosai-bp-hidden");
        if (!importBox.classList.contains("wosai-bp-hidden")) importInput.focus();
    });
    appendImportBtn.addEventListener("click", () => handleImport(false));
    replaceImportBtn.addEventListener("click", () => handleImport(true));
    txtSplitBtn.addEventListener("click", () => pickTxt(false));
    txtFolderBtn.addEventListener("click", () => pickTxt(true));
    clearBtn.addEventListener("click", handleClear);
    stopBtn.addEventListener("click", () => { void handleStopClick(); });
    confirmContinueBtn.addEventListener("click", () => {
        const pending = state.confirm;
        hideConfirm();
        pending?.action?.();
    });
    confirmCancelBtn.addEventListener("click", () => {
        hideConfirm();
        setStatus(tr("nodes.batchPrompt.confirmCancelled", "Batch submission cancelled"), "warning");
    });

    const mountCleanup = mountNode2HiddenWidgets(node, root, hiddenWidgets);

    let chrome = 0;
    const contentHeight = () => {
        if (!chrome) return PROMPT_PANEL_DEFAULT_HEIGHT;
        const raw = (Number(node.size?.[1]) || 0) - chrome - WIDGET_GUTTER;
        return Math.max(
            PROMPT_PANEL_MIN_HEIGHT,
            Math.min(PROMPT_PANEL_MAX_HEIGHT, Math.round(raw || PROMPT_PANEL_DEFAULT_HEIGHT)),
        );
    };
    const domWidget = addSizedDOMWidget(node, "wosai_batch_prompt_ui", "customwidget", root, {
        getMinHeight: () => PROMPT_PANEL_MIN_HEIGHT,
        getMaxHeight: () => PROMPT_PANEL_MAX_HEIGHT,
        getHeight: () => contentHeight(),
    });
    const originalComputeSize = node.computeSize;
    const originalSetSize = node.setSize;
    const classicWidgetComputeSize = domWidget?.computeSize;
    const measuredTotal = Number(node.computeSize?.()?.[1]) || 0;
    const measuredWidget = Number(domWidget?.getHeight?.()) || 0;
    chrome = Math.max(0, measuredTotal - measuredWidget);
    const minNodeHeight = chrome + PROMPT_PANEL_MIN_HEIGHT + WIDGET_GUTTER;
    const defaultNodeHeight = chrome + PROMPT_PANEL_DEFAULT_HEIGHT + WIDGET_GUTTER;

    let node2Layout = null;
    let layoutFrame = 0;
    let layoutAttempts = 0;
    let layoutDestroyed = false;

    const syncLayoutMode = () => {
        layoutFrame = 0;
        if (layoutDestroyed) return;
        const host = document.querySelector(`[data-node-id="${node.id}"]`);
        if (host) {
            // Nodes 2.0：由原生布局分配 computedHeight，DOM 面板跟随该高度伸缩
            if (domWidget) domWidget.computeSize = undefined;
            if (!node2Layout) {
                node2Layout = setupNode2PanelLayout(
                    node,
                    root,
                    domWidget,
                    () => contentHeight(),
                );
            } else {
                node2Layout.schedule();
            }
            return;
        }
        // Classic：保留 computeSize，按节点尺寸计算面板高度
        if (domWidget) domWidget.computeSize = classicWidgetComputeSize;
        root.style.flex = "";
        root.style.height = `${contentHeight()}px`;
        if (layoutAttempts < 20) {
            layoutAttempts += 1;
            layoutFrame = requestAnimationFrame(syncLayoutMode);
        }
    };
    const scheduleLayout = () => {
        if (layoutFrame) cancelAnimationFrame(layoutFrame);
        layoutFrame = requestAnimationFrame(syncLayoutMode);
    };

    node.computeSize = function computeSizePatched(...args) {
        try {
            const result = originalComputeSize?.apply(this, args) || [PROMPT_NODE_MIN_WIDTH, minNodeHeight];
            return [
                Math.max(PROMPT_NODE_MIN_WIDTH, Number(result?.[0]) || 0),
                Math.max(minNodeHeight, Number(result?.[1]) || 0),
            ];
        } catch {
            return [PROMPT_NODE_MIN_WIDTH, minNodeHeight];
        }
    };
    node.setSize = function setSizePatched(size, ...rest) {
        const width = Math.max(PROMPT_NODE_MIN_WIDTH, Number(size?.[0]) || 0);
        const height = Math.max(minNodeHeight, Number(size?.[1]) || 0);
        const result = originalSetSize?.call(this, [width, height], ...rest);
        scheduleLayout();
        return result;
    };

    ensureNodeMinSize(node, PROMPT_NODE_MIN_WIDTH, defaultNodeHeight);
    renderCards();
    setStatus(tr("nodes.batchPrompt.statusReady", "Ready"), "");
    updateDisabled();
    scheduleLayout();

    return {
        root,
        domWidget,
        contentHeight,
        refreshLabels() {
            refreshI18nLabels(root);
            if (state.confirm) {
                confirmText.textContent = tr(
                    "nodes.batchPrompt.confirmExceeded",
                    "About to queue {count} tasks, exceeding Max tasks ({max}). Continue?",
                    { count: state.confirm.count, max: state.confirm.max },
                );
            }
            renderCards();
            node.setDirtyCanvas?.(true, true);
        },
        syncFromWidgets() {
            if (isRunning()) return;
            state.items = readPrompts(node);
            const count = state.items.length;
            const index = count ? clampIndex(readIndex(node), count) : 0;
            if (count && readIndex(node) !== index) writeIndex(node, index);
            maxInput.value = String(readMaxTasks(node));
            hideConfirm();
            renderCards();
            updateDisabled();
            scheduleLayout();
            node.setDirtyCanvas?.(true, true);
        },
        destroy() {
            layoutDestroyed = true;
            if (layoutFrame) cancelAnimationFrame(layoutFrame);
            node2Layout?.destroy?.();
            node2Layout = null;
            mountCleanup?.();
            if (domWidget) domWidget.computeSize = classicWidgetComputeSize;
            if (originalComputeSize) node.computeSize = originalComputeSize;
            if (originalSetSize) node.setSize = originalSetSize;
            root.remove();
        },
    };
}

function createSettingsUI(node) {
    ensureWosaiStyles([["wosai-batch-prompt-css", new URL(CSS_URL, import.meta.url).href]]);
    const hiddenWidgets = {};
    for (const name of SETTINGS_HIDDEN_WIDGETS) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        hideSerializableWidget(widget);
        hiddenWidgets[name] = widget;
    }

    const root = makeElement("div", "wosai-bp-settings-panel");
    root.setAttribute("data-wosai-batch-settings", "1");
    for (const eventName of ["pointerdown", "mousedown", "dblclick"]) {
        root.addEventListener(eventName, (event) => event.stopPropagation(), { capture: true });
    }

    const readRaw = () => ({
        interval_seconds: getWidget(node, "interval_seconds")?.value ?? 0,
        start_number: getWidget(node, "start_number")?.value ?? 1,
        random_order: getWidget(node, "random_order")?.value ?? false,
        execution_scope: getWidget(node, "execution_scope")?.value ?? SCOPE_CURRENT_LINE,
    });
    const initial = normalizeBatchSettings(readRaw());

    const intervalRow = makeElement("div", "wosai-bp-setting-row");
    const intervalLabel = makeElement("label", "wosai-bp-setting-label");
    setI18nLabel(intervalLabel, "nodes.batchSettings.intervalLabel", "Interval (s)");
    const intervalInput = makeElement("input", "wosai-bp-number");
    intervalInput.type = "number";
    intervalInput.min = "0";
    intervalInput.max = "86400";
    intervalInput.step = "0.1";
    intervalInput.value = String(initial.intervalSeconds);
    setI18nLabel(intervalInput, "nodes.batchSettings.intervalAria", "Interval (s)", "aria-label");
    intervalRow.append(intervalLabel, intervalInput);

    const startRow = makeElement("div", "wosai-bp-setting-row");
    const startLabel = makeElement("label", "wosai-bp-setting-label");
    setI18nLabel(startLabel, "nodes.batchSettings.startLabel", "Start number");
    const startInput = makeElement("input", "wosai-bp-number");
    startInput.type = "number";
    startInput.min = "1";
    startInput.max = "100000";
    startInput.step = "1";
    startInput.value = String(initial.startNumber);
    setI18nLabel(startInput, "nodes.batchSettings.startAria", "Start number", "aria-label");
    startRow.append(startLabel, startInput);

    const randomRow = makeElement("div", "wosai-bp-setting-row");
    const randomLabel = makeElement("label", "wosai-bp-setting-label");
    setI18nLabel(randomLabel, "nodes.batchSettings.randomLabel", "Random order");
    const randomWrap = makeElement("label", "wosai-bp-checkbox-wrap");
    const randomInput = makeElement("input", "wosai-bp-checkbox");
    randomInput.type = "checkbox";
    randomInput.checked = initial.random;
    setI18nLabel(randomInput, "nodes.batchSettings.randomAria", "Random order", "aria-label");
    randomWrap.append(randomInput);
    randomRow.append(randomLabel, randomWrap);

    const scopeRow = makeElement("div", "wosai-bp-setting-row");
    const scopeLabel = makeElement("span", "wosai-bp-setting-label");
    setI18nLabel(scopeLabel, "nodes.batchSettings.scopeLabel", "Execution scope");
    const segmented = makeElement("div", "wosai-bp-segmented");
    segmented.setAttribute("role", "group");
    const currentLineBtn = makeButton(
        "wosai-bp-segment",
        "nodes.batchSettings.scopeCurrentLine",
        "Current line only",
    );
    const fullWorkflowBtn = makeButton(
        "wosai-bp-segment",
        "nodes.batchSettings.scopeFullWorkflow",
        "Whole workflow",
    );
    currentLineBtn.dataset.scopeValue = SCOPE_CURRENT_LINE;
    fullWorkflowBtn.dataset.scopeValue = SCOPE_FULL_WORKFLOW;
    segmented.append(currentLineBtn, fullWorkflowBtn);
    scopeRow.append(scopeLabel, segmented);

    root.append(intervalRow, startRow, randomRow, scopeRow);

    const writeSettings = (patch) => {
        for (const [name, value] of Object.entries(patch)) {
            setWidgetValue(node, name, value);
        }
    };

    const syncScope = (value) => {
        const active = String(value || "") === SCOPE_FULL_WORKFLOW
            ? SCOPE_FULL_WORKFLOW
            : SCOPE_CURRENT_LINE;
        for (const button of [currentLineBtn, fullWorkflowBtn]) {
            const isActive = button.dataset.scopeValue === active;
            button.classList.toggle("is-active", isActive);
            button.setAttribute("aria-pressed", isActive ? "true" : "false");
        }
    };

    intervalInput.addEventListener("change", () => {
        const normalized = normalizeBatchSettings({ interval_seconds: intervalInput.value });
        intervalInput.value = String(normalized.intervalSeconds);
        writeSettings({ interval_seconds: normalized.intervalSeconds });
    });
    startInput.addEventListener("change", () => {
        const normalized = normalizeBatchSettings({ start_number: startInput.value });
        startInput.value = String(normalized.startNumber);
        writeSettings({ start_number: normalized.startNumber });
    });
    randomInput.addEventListener("change", () => {
        writeSettings({ random_order: Boolean(randomInput.checked) });
    });
    currentLineBtn.addEventListener("click", () => {
        writeSettings({ execution_scope: SCOPE_CURRENT_LINE });
        syncScope(SCOPE_CURRENT_LINE);
    });
    fullWorkflowBtn.addEventListener("click", () => {
        writeSettings({ execution_scope: SCOPE_FULL_WORKFLOW });
        syncScope(SCOPE_FULL_WORKFLOW);
    });
    syncScope(initial.scope);
    // 把旧的中文范围值或非法值归一化回隐藏控件，保持工作流语言无关
    if (getWidget(node, "execution_scope")?.value !== initial.scope) {
        setWidgetValue(node, "execution_scope", initial.scope);
    }

    const mountCleanup = mountNode2HiddenWidgets(node, root, hiddenWidgets);
    const domWidget = addSizedDOMWidget(node, "wosai_batch_enhanced_settings_ui", "customwidget", root, {
        getMinHeight: () => SETTINGS_PANEL_HEIGHT,
        getMaxHeight: () => SETTINGS_PANEL_HEIGHT,
        getHeight: () => SETTINGS_PANEL_HEIGHT,
    });
    compactNodeToContent(node, SETTINGS_NODE_MIN_WIDTH, 0, { preserveWidth: false });
    ensureNodeMinSize(node, SETTINGS_NODE_MIN_WIDTH, 0);
    const classicWidgetComputeSize = domWidget?.computeSize;
    let node2Layout = null;
    let layoutFrame = 0;
    let layoutAttempts = 0;
    let layoutDestroyed = false;
    const syncLayoutMode = () => {
        layoutFrame = 0;
        if (layoutDestroyed) return;
        const host = document.querySelector(`[data-node-id="${node.id}"]`);
        if (host) {
            if (domWidget) domWidget.computeSize = undefined;
            if (!node2Layout) {
                node2Layout = setupNode2PanelLayout(
                    node,
                    root,
                    domWidget,
                    () => SETTINGS_PANEL_HEIGHT,
                );
            } else {
                node2Layout.schedule();
            }
            return;
        }
        if (domWidget) domWidget.computeSize = classicWidgetComputeSize;
        root.style.flex = "";
        root.style.height = `${SETTINGS_PANEL_HEIGHT}px`;
        if (layoutAttempts < 20) {
            layoutAttempts += 1;
            layoutFrame = requestAnimationFrame(syncLayoutMode);
        }
    };
    const scheduleLayout = () => {
        if (layoutFrame) cancelAnimationFrame(layoutFrame);
        layoutFrame = requestAnimationFrame(syncLayoutMode);
    };
    root.style.height = `${SETTINGS_PANEL_HEIGHT}px`;
    scheduleLayout();

    return {
        root,
        domWidget,
        refreshLabels() {
            refreshI18nLabels(root);
            node.setDirtyCanvas?.(true, true);
        },
        syncFromWidgets() {
            const raw = readRaw();
            const current = normalizeBatchSettings(raw);
            intervalInput.value = String(current.intervalSeconds);
            startInput.value = String(current.startNumber);
            randomInput.checked = current.random;
            syncScope(current.scope);
            // 反序列化得到旧中文范围值或越界数值时，归一化回隐藏控件以保持工作流语言无关
            const normalizedWidgets = {
                interval_seconds: current.intervalSeconds,
                start_number: current.startNumber,
                random_order: current.random,
                execution_scope: current.scope,
            };
            for (const [name, value] of Object.entries(normalizedWidgets)) {
                if (getWidget(node, name)?.value !== value) setWidgetValue(node, name, value);
            }
        },
        destroy() {
            layoutDestroyed = true;
            if (layoutFrame) cancelAnimationFrame(layoutFrame);
            node2Layout?.destroy?.();
            node2Layout = null;
            mountCleanup?.();
            if (domWidget) domWidget.computeSize = classicWidgetComputeSize;
            root.remove();
        },
    };
}

function setupPromptNode(node) {
    promptNodes.add(node);
    if (!node.__wosaiBatchPromptUI) node.__wosaiBatchPromptUI = createPromptUI(node);
    node.__wosaiBatchPromptUI.syncFromWidgets?.();
    node.setDirtyCanvas?.(true, true);
}

function setupSettingsNode(node) {
    settingsNodes.add(node);
    if (!node.__wosaiBatchSettingsUI) node.__wosaiBatchSettingsUI = createSettingsUI(node);
    node.__wosaiBatchSettingsUI.syncFromWidgets?.();
    node.setDirtyCanvas?.(true, true);
}

function cleanupPromptNode(node) {
    node.__wosaiBatchStopRequested = true;
    node.__wosaiBatchRemoved = true;
    promptNodes.delete(node);
    node.__wosaiBatchPromptUI?.destroy?.();
    delete node.__wosaiBatchPromptUI;
    if (!node.__wosaiBatchRunning) {
        delete node.__wosaiBatchRunning;
        delete node.__wosaiBatchStopRequested;
        delete node.__wosaiBatchRemoved;
        delete node.__wosaiSubmittedPromptIds;
    }
}

function cleanupSettingsNode(node) {
    settingsNodes.delete(node);
    node.__wosaiBatchSettingsUI?.destroy?.();
    delete node.__wosaiBatchSettingsUI;
}

function hookLifecycle(nodeType, setupNode, cleanupNode) {
    const origCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function onCreateWrapped() {
        const result = origCreated?.apply(this, arguments);
        setupNode(this);
        return result;
    };
    const origConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function onConfigureWrapped() {
        const result = origConfigure?.apply(this, arguments);
        setupNode(this);
        return result;
    };
    const origRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function onRemovedWrapped() {
        cleanupNode(this);
        return origRemoved?.apply(this, arguments);
    };
}

app.registerExtension({
    name: "WOSAI.BatchPrompt",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name === NODE_TYPE_PROMPT) {
            applyNodeDefTranslation(nodeData);
            hookLifecycle(nodeType, setupPromptNode, cleanupPromptNode);
        } else if (nodeData.name === NODE_TYPE_SETTINGS) {
            applyNodeDefTranslation(nodeData);
            hookLifecycle(nodeType, setupSettingsNode, cleanupSettingsNode);
        }
    },
    setup() {
        offLangChange ??= onLangChange(() => {
            for (const node of promptNodes) node.__wosaiBatchPromptUI?.refreshLabels?.();
            for (const node of settingsNodes) node.__wosaiBatchSettingsUI?.refreshLabels?.();
        });
    },
    remove() {
        offLangChange?.();
        offLangChange = null;
        for (const node of [...promptNodes]) cleanupPromptNode(node);
        for (const node of [...settingsNodes]) cleanupSettingsNode(node);
    },
});
