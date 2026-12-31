import { app } from "../../../scripts/app.js";
import { applyNodeDefTranslation, onLangChange, t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles } from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";

const NODE_TYPE = "WOSAI_TextListDisplay";
const PANEL_INITIAL_HEIGHT = 112;
const PANEL_MIN_HEIGHT = 96;
const PANEL_MAX_HEIGHT = 420;
const MAX_PAYLOAD_ITEMS = 512;
const RENDER_CHUNK = 24;

const nodes = new Set();
let offLangChange = null;

async function copyText(text) {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        /* 回落 execCommand */
    }
    try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand("copy");
        ta.remove();
        return ok;
    } catch {
        return false;
    }
}

function createPanel(node) {
    ensureWosaiStyles([
        ["wosai-text-list-css", new URL("./styles/text-list-display.css?v=3", import.meta.url).href],
    ]);

    const root = document.createElement("div");
    root.className = "wosai-tld-panel";

    const toolbar = document.createElement("div");
    toolbar.className = "wosai-tld-toolbar";
    const countEl = document.createElement("span");
    countEl.className = "wosai-tld-count";
    const copyAllBtn = document.createElement("button");
    copyAllBtn.type = "button";
    copyAllBtn.className = "wosai-tld-btn";
    copyAllBtn.dataset.act = "copy-all";
    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "wosai-tld-btn";
    exportBtn.dataset.act = "export";
    toolbar.append(countEl, copyAllBtn, exportBtn);

    const list = document.createElement("div");
    list.className = "wosai-tld-list";
    root.append(toolbar, list);

    let items = [];
    let truncated = false;
    let destroyed = false;
    let targetHeight = PANEL_INITIAL_HEIGHT;
    let fitRaf = 0;
    let connectTries = 0;
    let fitting = false;
    let rendered = 0;
    let moreBtn = null;
    const feedbackTimers = new Set();

    // 列表滚动到底部附近时按块追加卡片，避免上百条文本一次性建满 DOM 卡顿
    list.addEventListener("scroll", () => {
        if (destroyed || rendered >= items.length) return;
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - 80) {
            renderChunk();
            scheduleRefit();
        }
    }, { passive: true });

    function copyAll() {
        if (!items.length) {
            showToast(t("nodes.textDisplay.copyEmpty", "Nothing to copy"), { type: "warning" });
            return;
        }
        copyText(items.map((item) => String(item.text ?? "")).join("\n\n")).then((ok) => {
            showToast(
                ok ? t("nodes.textDisplay.copiedAll", "Copied all") : t("nodes.textDisplay.copyFailed", "Copy failed"),
                { type: ok ? "success" : "error" },
            );
        });
    }

    function exportTxt() {
        if (!items.length) {
            showToast(t("nodes.textDisplay.exportEmpty", "Nothing to export"), { type: "warning" });
            return;
        }
        const blocks = items.map((item, i) => {
            const head = [`#${Number(item.index ?? i) + 1}`];
            if (item.frame != null) {
                head.push(`${t("nodes.textDisplay.frameLabel", "Frame")} ${item.frame}`);
            }
            if (item.filename) head.push(String(item.filename));
            return `${head.join(" | ")}\n${String(item.text ?? "")}`;
        });
        const blob = new Blob([blocks.join("\n\n")], { type: "text/plain;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `wosai-text-list-${node.id ?? "node"}.txt`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        showToast(t("nodes.textDisplay.exported", "Exported TXT"), { type: "success" });
    }

    copyAllBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        copyAll();
    });
    exportBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        exportTxt();
    });

    function buildCard(item, i) {
        const card = document.createElement("article");
        card.className = "wosai-tld-card";
        card.setAttribute("role", "listitem");
        const head = document.createElement("div");
        head.className = "wosai-tld-head";
        const indexEl = document.createElement("span");
        indexEl.className = "wosai-tld-index";
        indexEl.textContent = `#${Number(item.index ?? i) + 1}`;
        head.appendChild(indexEl);
        if (item.frame != null) {
            const frameEl = document.createElement("span");
            frameEl.className = "wosai-tld-tag";
            frameEl.textContent = `${t("nodes.textDisplay.frameLabel", "Frame")} ${item.frame}`;
            head.appendChild(frameEl);
        }
        if (item.filename) {
            const nameEl = document.createElement("span");
            nameEl.className = "wosai-tld-name";
            nameEl.textContent = String(item.filename);
            nameEl.title = String(item.filename);
            head.appendChild(nameEl);
        }
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "wosai-tld-copy";
        copyBtn.dataset.wosaiTldCopy = "1";
        copyBtn.textContent = t("nodes.textDisplay.copy", "Copy");
        copyBtn.title = t("nodes.textDisplay.copy", "Copy");
        copyBtn.addEventListener("click", async (event) => {
            event.stopPropagation();
            const ok = await copyText(String(item.text ?? ""));
            if (ok && !destroyed) {
                copyBtn.textContent = t("nodes.textDisplay.copied", "Copied");
                copyBtn.classList.add("is-copied");
                const timer = setTimeout(() => {
                    feedbackTimers.delete(timer);
                    if (copyBtn.isConnected) {
                        copyBtn.textContent = t("nodes.textDisplay.copy", "Copy");
                        copyBtn.classList.remove("is-copied");
                    }
                }, 1200);
                feedbackTimers.add(timer);
            }
            showToast(
                ok ? t("nodes.textDisplay.copied", "Copied") : t("nodes.textDisplay.copyFailed", "Copy failed"),
                { type: ok ? "success" : "error" },
            );
        });
        head.appendChild(copyBtn);
        const body = document.createElement("div");
        body.className = "wosai-tld-text";
        body.textContent = String(item.text ?? "");
        card.append(head, body);
        return card;
    }

    function updateMoreButton() {
        const rest = items.length - rendered;
        if (rest <= 0) {
            moreBtn?.remove();
            moreBtn = null;
            return;
        }
        if (!moreBtn) {
            moreBtn = document.createElement("button");
            moreBtn.type = "button";
            moreBtn.className = "wosai-tld-btn wosai-tld-more";
            moreBtn.dataset.act = "load-more";
            moreBtn.addEventListener("click", (event) => {
                event.stopPropagation();
                renderChunk();
                scheduleRefit();
            });
        }
        moreBtn.textContent = `${t("nodes.textDisplay.loadMore", "Load more")} (${rest})`;
        moreBtn.title = moreBtn.textContent;
        list.appendChild(moreBtn);
    }

    function renderChunk() {
        const end = Math.min(items.length, rendered + RENDER_CHUNK);
        for (let i = rendered; i < end; i += 1) {
            list.appendChild(buildCard(items[i], i));
        }
        rendered = end;
        updateMoreButton();
    }

    function renderList() {
        rendered = 0;
        moreBtn = null;
        list.replaceChildren();
        list.scrollTop = 0;
        list.classList.toggle("is-empty", !items.length);
        if (!items.length) {
            const empty = document.createElement("div");
            empty.className = "wosai-tld-empty";
            empty.textContent = t(
                "nodes.textDisplay.empty",
                "Connect a text output and run the workflow to see batch texts",
            );
            list.appendChild(empty);
            return;
        }
        if (truncated) {
            const note = document.createElement("div");
            note.className = "wosai-tld-note";
            note.textContent = t("nodes.textDisplay.truncated", "Content truncated");
            list.appendChild(note);
        }
        renderChunk();
    }

    function refreshLabels() {
        copyAllBtn.textContent = t("nodes.textDisplay.copyAll", "Copy all");
        exportBtn.textContent = t("nodes.textDisplay.exportTxt", "Export TXT");
        copyAllBtn.title = copyAllBtn.textContent;
        exportBtn.title = exportBtn.textContent;
        copyAllBtn.disabled = !items.length;
        exportBtn.disabled = !items.length;
        const unit = t("nodes.textDisplay.countUnit", "items");
        countEl.textContent = `${items.length} ${unit}`;
        renderList();
        scheduleRefit();
    }

    const getPanelHeight = () => targetHeight;

    function measureHeight() {
        if (!root.isConnected) return null;
        const rootStyle = getComputedStyle(root);
        const padY = (parseFloat(rootStyle.paddingTop) || 0) + (parseFloat(rootStyle.paddingBottom) || 0);
        const rootGap = parseFloat(rootStyle.rowGap) || 0;
        const toolbarH = toolbar.offsetHeight || 0;
        const children = [...list.children];
        if (!children.length) return Math.ceil(padY + toolbarH);
        const listGap = parseFloat(getComputedStyle(list).rowGap) || 0;
        const contentH = children.reduce((sum, child) => sum + child.offsetHeight, 0)
            + listGap * Math.max(0, children.length - 1);
        return Math.ceil(padY + toolbarH + rootGap + contentH);
    }

    // 面板高度贴合内容（空态紧凑、多条内容自动撑高，超过上限时内部滚动），
    // 避免固定高度导致节点下半部分出现大片空白。
    function fitNodeHeight() {
        if (fitting || typeof node.setSize !== "function") return;
        // Nodes 2.0 由宿主布局接管高度，不与其抢尺寸
        if (document.querySelector(`[data-node-id="${node.id}"]`)) return;
        const computed = node.computeSize?.();
        if (!Array.isArray(computed)) return;
        const curW = Number(node.size?.[0]) || 0;
        const curH = Number(node.size?.[1]) || 0;
        const width = Math.max(curW, Number(computed[0]) || 0);
        const height = Math.max(Number(computed[1]) || 0, 40);
        if (Math.abs(curW - width) < 1 && Math.abs(curH - height) < 1) return;
        fitting = true;
        try {
            node.setSize([width, height]);
        } finally {
            fitting = false;
        }
        node.setDirtyCanvas?.(true, true);
    }

    function refit() {
        const measured = measureHeight();
        targetHeight = measured == null
            ? PANEL_INITIAL_HEIGHT
            : Math.max(PANEL_MIN_HEIGHT, Math.min(PANEL_MAX_HEIGHT, measured));
        fitNodeHeight();
    }

    function scheduleRefit() {
        if (destroyed) return;
        if (fitRaf) cancelAnimationFrame(fitRaf);
        fitRaf = requestAnimationFrame(() => {
            fitRaf = 0;
            if (destroyed) return;
            // DOM 尚未挂载时短暂重试，挂载后立刻按内容定高
            if (!root.isConnected) {
                if (connectTries++ < 60) scheduleRefit();
                return;
            }
            connectTries = 0;
            refit();
        });
    }

    function apply(message) {
        const raw = message?.wosai_text_list;
        const payload = Array.isArray(raw) ? raw[0] : raw;
        if (!payload || typeof payload !== "object") return;
        const incoming = Array.isArray(payload.items) ? payload.items : [];
        // 后端已按 MAX_ITEMS 截断，前端再做一层防御，避免异常载荷撑爆 DOM
        items = incoming.slice(0, MAX_PAYLOAD_ITEMS);
        truncated = Boolean(payload.truncated) || incoming.length > MAX_PAYLOAD_ITEMS;
        refreshLabels();
        scheduleRefit();
        node.setDirtyCanvas?.(true, false);
    }

    renderList();
    refreshLabels();

    const domWidget = addSizedDOMWidget(node, "wosai_text_list_ui", "customwidget", root, {
        height: getPanelHeight,
        getMinHeight: () => PANEL_MIN_HEIGHT,
        getMaxHeight: () => PANEL_MAX_HEIGHT,
    });

    scheduleRefit();

    return {
        root,
        domWidget,
        apply,
        refreshLabels,
        getCount: () => items.length,
        onResized() {
            if (fitting) return;
            scheduleRefit();
        },
        destroy() {
            destroyed = true;
            if (fitRaf) cancelAnimationFrame(fitRaf);
            fitRaf = 0;
            for (const timer of feedbackTimers) clearTimeout(timer);
            feedbackTimers.clear();
        },
    };
}

function setupNode(node) {
    nodes.add(node);
    if (!node.__wosaiTldUI) node.__wosaiTldUI = createPanel(node);
    try {
        const outputs = app.nodeOutputs?.[node.id] ?? app.nodeOutputs?.[String(node.id)];
        if (outputs?.wosai_text_list) node.__wosaiTldUI.apply(outputs);
    } catch {
        /* 恢复历史输出失败不影响节点 */
    }
    node.__wosaiTldUI?.onResized?.();
}

function cleanupNode(node) {
    nodes.delete(node);
    node.__wosaiTldUI?.destroy?.();
    delete node.__wosaiTldUI;
}

app.registerExtension({
    name: "WOSAI.TextListDisplay",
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
            this.__wosaiTldUI?.apply(message);
            return result;
        };
        const origResize = nodeType.prototype.onResize;
        nodeType.prototype.onResize = function () {
            const result = origResize?.apply(this, arguments);
            this.__wosaiTldUI?.onResized?.();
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
            for (const node of nodes) node.__wosaiTldUI?.refreshLabels();
        });
    },
    remove() {
        offLangChange?.();
        offLangChange = null;
        for (const node of [...nodes]) cleanupNode(node);
    },
});
