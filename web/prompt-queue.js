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
import { MAX_PROMPTS, MAX_PROMPT_LENGTH } from "./shared/batch-prompt-core.js";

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
        ["wosai-ai-tools-css", new URL("./styles/ai-tools.css?v=12", import.meta.url).href],
    ]);
    const jsonWidget = getWidget(node, "prompts_json");
    hideSerializableWidget(jsonWidget);

    const root = document.createElement("div");
    root.className = "wosai-ai-panel";

    const toolbar = document.createElement("div");
    toolbar.className = "wosai-ai-toolbar";
    const addBtn = createButton("nodes.promptQueue.add", "Add", "wosai-ai-btn--primary");
    const queueOneBtn = createButton("nodes.promptQueue.queueCurrent", "Queue Current", "wosai-ai-btn--primary");
    const queueAllBtn = createButton("nodes.promptQueue.queueAll", "Queue All");
    const importBtn = createButton("nodes.promptQueue.importMenu", "Import");
    importBtn.textContent = `${importBtn.textContent} ▾`;
    importBtn.classList.add("wosai-ai-menu-trigger");
    importBtn.setAttribute("aria-haspopup", "menu");
    importBtn.setAttribute("aria-expanded", "false");
    const clearBtn = createButton("nodes.promptQueue.clear", "Clear", "wosai-ai-btn--danger");
    const importSplitBtn = createButton("nodes.promptQueue.importSplit", "Import TXT");
    const importSingleBtn = createButton("nodes.promptQueue.importSingle", "Append TXT");
    const folderBtn = createButton("nodes.promptQueue.importFolder", "Import Folder");
    for (const item of [importSplitBtn, importSingleBtn, folderBtn]) {
        item.classList.add("wosai-ai-menu-item");
        item.setAttribute("role", "menuitem");
    }
    toolbar.append(addBtn, queueOneBtn, queueAllBtn, importBtn, clearBtn);

    const info = document.createElement("div");
    info.className = "wosai-ai-info";

    const drop = document.createElement("div");
    drop.className = "wosai-ai-drop";
    drop.textContent = t("nodes.promptQueue.dropHint", "Drop .txt files here");

    const list = document.createElement("div");
    list.className = "wosai-ai-list";

    const getItems = () => parsePromptList(jsonWidget?.value);
    let revision = 0;
    let removed = false;
    let queueBusy = false;

    const limitReached = () => {
        showToast(
            t("nodes.promptQueue.limitReached", "Up to {count} prompts").replace("{count}", String(MAX_PROMPTS)),
            { type: "warning" },
        );
    };

    const currentIndex = () => {
        const widget = getWidget(node, "index");
        const total = getItems().length;
        if (!total) return 0;
        const value = Math.floor(Number(widget?.value) || 0);
        return Math.max(0, Math.min(total - 1, value));
    };

    const updateInfo = () => {
        const total = getItems().length;
        const current = currentIndex();
        info.textContent = total
            ? `${t("nodes.promptQueue.count", "Prompts")}: ${total} · ${t("nodes.promptQueue.current", "Current")} #${current + 1}`
            : `${t("nodes.promptQueue.count", "Prompts")}: 0`;
    };

    const writeItems = (items) => {
        if (!jsonWidget) return;
        revision += 1;
        jsonWidget.value = formatPromptList(
            (items || []).slice(0, MAX_PROMPTS).map((item) =>
                String(item ?? "").slice(0, MAX_PROMPT_LENGTH),
            ),
        );
        app.graph?.setDirtyCanvas?.(true, false);
        updateInfo();
    };

    const finishImport = (all, previous, truncated, baseRevision) => {
        if (removed || revision !== baseRevision) return;
        writeItems(all);
        renderCards();
        const message = truncated
            ? t("nodes.promptQueue.importTruncated", "Too many prompts — truncated to {count}")
                .replace("{count}", String(all.length))
            : t("nodes.promptQueue.importDone", "Imported {count} prompts")
                .replace("{count}", String(all.length));
        showToast(message, {
            type: truncated ? "warning" : "success",
            action: previous.length
                ? {
                    label: t("nodes.promptQueue.undo", "Undo"),
                    onClick: () => {
                        writeItems(previous);
                        renderCards();
                    },
                }
                : undefined,
        });
    };

    const renderCards = () => {
        const items = getItems();
        list.replaceChildren();
        if (!items.length) {
            const empty = document.createElement("div");
            empty.className = "wosai-ai-empty";
            empty.textContent = t("nodes.promptQueue.emptyHint", "No prompts yet — click Add or drop .txt files");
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
            remove.title = t("nodes.promptQueue.delete", "Delete");
            remove.addEventListener("click", () => {
                const previous = getItems();
                const next = [...previous];
                next.splice(index, 1);
                writeItems(next);
                renderCards();
                showToast(
                    t("nodes.promptQueue.deletedOne", "Prompt deleted").replace("{index}", String(index + 1)),
                    {
                        type: "success",
                        action: {
                            label: t("nodes.promptQueue.undo", "Undo"),
                            onClick: () => {
                                writeItems(previous);
                                renderCards();
                            },
                        },
                    },
                );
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
        if (!normalized) return "empty";
        const next = getItems();
        if (next.length >= MAX_PROMPTS) {
            limitReached();
            return "limit";
        }
        next.push(normalized.slice(0, MAX_PROMPT_LENGTH));
        writeItems(next);
        renderCards();
        return "added";
    };

    const pushCapped = (all, items) => {
        let truncated = false;
        for (const item of items) {
            if (!item) continue;
            if (all.length >= MAX_PROMPTS) {
                truncated = true;
                break;
            }
            all.push(item.slice(0, MAX_PROMPT_LENGTH));
        }
        return truncated;
    };

    const importSplitFiles = async (files, baseRevision) => {
        const all = [];
        let truncated = false;
        for (const file of files) {
            const content = await readTxt(file);
            if (removed || revision !== baseRevision) return;
            truncated = pushCapped(all, splitPromptLines(content)) || truncated;
            if (truncated) break;
        }
        if (!all.length) {
            showToast(t("nodes.promptQueue.importEmpty", "No valid prompts found"), { type: "warning" });
            return;
        }
        finishImport(all, getItems(), truncated, baseRevision);
    };

    const importFolderFiles = async (files, baseRevision) => {
        const sorted = [...files].sort((a, b) =>
            (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name),
        );
        const all = [];
        let truncated = false;
        for (const file of sorted) {
            const content = await readTxt(file);
            if (removed || revision !== baseRevision) return;
            const normalized = String(content ?? "")
                .replace(/\r\n?/g, "\n")
                .trim();
            truncated = pushCapped(all, [normalized]) || truncated;
            if (truncated) break;
        }
        if (!all.length) {
            showToast(t("nodes.promptQueue.importEmpty", "No valid prompts found"), { type: "warning" });
            return;
        }
        finishImport(all, getItems(), truncated, baseRevision);
    };

    // ── 导入菜单：把三个导入入口收进一个弹出菜单，主工具栏只保留高频操作 ──
    let menuEl = null;
    let menuAbort = null;
    const closeImportMenu = () => {
        if (!menuEl) return;
        menuEl.remove();
        menuEl = null;
        menuAbort?.abort();
        menuAbort = null;
        importBtn.setAttribute("aria-expanded", "false");
    };
    const openImportMenu = () => {
        closeImportMenu();
        const menu = document.createElement("div");
        menu.className = "wosai-ai-menu";
        menu.setAttribute("role", "menu");
        menu.setAttribute("data-theme", document.documentElement.getAttribute("data-theme") || "dark");
        menu.append(importSplitBtn, importSingleBtn, folderBtn);
        document.body.appendChild(menu);
        const r = importBtn.getBoundingClientRect();
        const mw = menu.offsetWidth || 170;
        const mh = menu.offsetHeight || 120;
        const left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
        const top = r.bottom + 6 + mh > window.innerHeight
            ? Math.max(8, r.top - mh - 6)
            : r.bottom + 6;
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        menuEl = menu;
        importBtn.setAttribute("aria-expanded", "true");
        const abort = new AbortController();
        menuAbort = abort;
        window.addEventListener("pointerdown", (event) => {
            if (!menu.contains(event.target) && !importBtn.contains(event.target)) closeImportMenu();
        }, { capture: true, signal: abort.signal });
        window.addEventListener("keydown", (event) => {
            if (event.key === "Escape") closeImportMenu();
        }, { signal: abort.signal });
        window.addEventListener("resize", closeImportMenu, { signal: abort.signal });
    };
    importBtn.addEventListener("click", () => {
        if (menuEl) closeImportMenu();
        else openImportMenu();
    });

    addBtn.addEventListener("click", () => {
        const next = getItems();
        if (next.length >= MAX_PROMPTS) {
            limitReached();
            return;
        }
        next.push("");
        writeItems(next);
        renderCards();
        const textareas = list.querySelectorAll("textarea");
        textareas[textareas.length - 1]?.focus();
    });
    importSplitBtn.addEventListener("click", async () => {
        closeImportMenu();
        const baseRevision = revision;
        const files = await pickTxtFiles({ multiple: true });
        if (!files.length) return;
        try {
            await importSplitFiles(files, baseRevision);
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] import txt failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { type: "warning" });
        }
    });
    importSingleBtn.addEventListener("click", async () => {
        closeImportMenu();
        const baseRevision = revision;
        const files = await pickTxtFiles({ multiple: false });
        if (!files.length) return;
        try {
            const text = await readTxt(files[0]);
            if (removed || revision !== baseRevision) return;
            const state = appendSingle(text);
            if (state === "empty") {
                showToast(t("nodes.promptQueue.importEmpty", "No valid prompts found"), { type: "warning" });
            }
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] append txt failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { type: "warning" });
        }
    });
    folderBtn.addEventListener("click", async () => {
        closeImportMenu();
        const baseRevision = revision;
        const files = await pickTxtFiles({ directory: true, multiple: true });
        if (!files.length) return;
        try {
            await importFolderFiles(files, baseRevision);
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] import folder failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { type: "warning" });
        }
    });
    clearBtn.addEventListener("click", () => {
        const previous = getItems();
        if (!previous.length) return;
        writeItems([]);
        renderCards();
        showToast(
            t("nodes.promptQueue.clearDone", "Prompts cleared").replace("{count}", String(previous.length)),
            {
                type: "success",
                action: {
                    label: t("nodes.promptQueue.undo", "Undo"),
                    onClick: () => {
                        writeItems(previous);
                        renderCards();
                    },
                },
            },
        );
    });

    drop.addEventListener("click", () => openImportMenu());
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
        const baseRevision = revision;
        try {
            if (files.length === 1) {
                await importSplitFiles(files, baseRevision);
            } else {
                await importFolderFiles(files, baseRevision);
            }
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] drop import failed", error);
            showToast(t("nodes.promptQueue.importFailed", "Failed to read TXT files"), { type: "warning" });
        }
    });

    const setQueueBusy = (busy) => {
        queueBusy = busy;
        for (const btn of [queueAllBtn, queueOneBtn, addBtn, clearBtn]) btn.disabled = busy;
    };
    queueOneBtn.addEventListener("click", async () => {
        if (queueBusy) return;
        setQueueBusy(true);
        try {
            const prompt = await app.graphToPrompt();
            await api.queuePrompt(0, prompt);
            if (!removed) {
                showToast(
                    t("nodes.promptQueue.queuedOne", "Queued prompt #{index}").replace(
                        "{index}",
                        String(currentIndex() + 1),
                    ),
                    { type: "success" },
                );
            }
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] queue current failed", error);
            if (!removed) showToast(t("nodes.promptQueue.queueFailed", "Queue failed"), { type: "warning" });
        } finally {
            if (!removed) setQueueBusy(false);
        }
    });
    queueAllBtn.addEventListener("click", async () => {
        if (queueBusy) return;
        const indices = getItems()
            .map((text, index) => (String(text).trim() ? index : -1))
            .filter((index) => index >= 0);
        if (!indices.length) {
            showToast(t("nodes.promptQueue.empty", "No prompts yet"), { type: "warning" });
            return;
        }
        let done = 0;
        setQueueBusy(true);
        try {
            const basePrompt = await app.graphToPrompt();
            for (const index of indices) {
                if (removed) return;
                const prompt = patchPromptNodeInputs(basePrompt, node.id, { index });
                if (!prompt) continue;
                await api.queuePrompt(0, prompt);
                done += 1;
                info.textContent = t("nodes.promptQueue.queueProgress", "Queuing {done}/{total}...")
                    .replace("{done}", String(done))
                    .replace("{total}", String(indices.length));
            }
            if (!removed) {
                showToast(
                    t("nodes.promptQueue.queuedAll", "Queued {count} prompts").replace("{count}", String(done)),
                    { type: "success" },
                );
            }
        } catch (error) {
            console.warn("[WOSAI_PromptQueue] queue all failed", error);
            if (!removed) {
                showToast(
                    t("nodes.promptQueue.queueFailedPartial", "Queued {done}/{total} — check the queue and retry")
                        .replace("{done}", String(done))
                        .replace("{total}", String(indices.length)),
                    { type: "error" },
                );
            }
        } finally {
            if (!removed) {
                setQueueBusy(false);
                updateInfo();
            }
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
    return {
        redraw: renderCards,
        root,
        cleanup: () => {
            removed = true;
            closeImportMenu();
        },
    };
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
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wosaiPromptQueueUI?.cleanup?.();
            delete this._wosaiPromptQueueUI;
            return origRemoved?.apply(this, arguments);
        };
    },
});
