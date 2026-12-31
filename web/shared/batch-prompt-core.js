/**
 * Pure helpers for the WOSAI batch prompt nodes:
 * prompt parsing/limits, settings normalization and connected-line pruning.
 */

export const MAX_PROMPTS = 512;
export const MAX_PROMPT_LENGTH = 65536;
export const MAX_TASKS_DEFAULT = 100;
export const MAX_TASKS_MIN = 1;
export const MAX_TASKS_MAX = 10000;
export const MAX_INTERVAL_SECONDS = 86400;
export const MAX_START_NUMBER = 100000;
export const MIN_QUEUE_YIELD_MS = 80;
export const SCOPE_CURRENT_LINE = "current_line";
export const SCOPE_FULL_WORKFLOW = "full_workflow";
// 兼容旧版中文范围值的 unicode 转义，避免前端出现硬编码中文
export const LEGACY_SCOPE_CURRENT_LINE = "\u53ea\u6267\u884c\u5f53\u524d\u7ebf";
export const LEGACY_SCOPE_FULL_WORKFLOW = "\u6267\u884c\u6574\u4e2a\u5de5\u4f5c\u6d41";

const PROMPT_ITEM_KEYS = ["prompt", "text", "content"];
const FENCE_RE = /```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)```/;
const SEPARATOR_RE = /^\s*-{3,}\s*$/m;
const LINE_PREFIX_RE = /^\s*(?:[-*•]\s+|\d{1,4}[.)、）]\s*|[一二三四五六七八九十百]+[、.)）]\s*)/;

export function promptFromItem(item) {
    if (item == null) return "";
    if (typeof item === "object") {
        if (Array.isArray(item)) return "";
        for (const key of PROMPT_ITEM_KEYS) {
            if (item[key] != null) return String(item[key]).trim();
        }
        return "";
    }
    return String(item).trim();
}

export function sanitizePromptItems(input) {
    const list = Array.isArray(input) ? input : [];
    const items = [];
    let itemsTruncated = false;
    let textTruncated = false;
    for (const raw of list) {
        let text = String(raw ?? "").trim();
        if (!text) continue;
        if (text.length > MAX_PROMPT_LENGTH) {
            text = text.slice(0, MAX_PROMPT_LENGTH);
            textTruncated = true;
        }
        if (items.length >= MAX_PROMPTS) {
            itemsTruncated = true;
            break;
        }
        items.push(text);
    }
    return { items, itemsTruncated, textTruncated };
}

/** Keep card slots (including empty cards) while applying the safety caps. */
export function sanitizeCardItems(input) {
    const list = Array.isArray(input) ? input : [];
    const items = [];
    let itemsTruncated = false;
    let textTruncated = false;
    for (const raw of list) {
        let text = String(raw ?? "");
        if (text.length > MAX_PROMPT_LENGTH) {
            text = text.slice(0, MAX_PROMPT_LENGTH);
            textTruncated = true;
        }
        if (items.length >= MAX_PROMPTS) {
            itemsTruncated = true;
            break;
        }
        items.push(text);
    }
    return { items, itemsTruncated, textTruncated };
}

export function parseStoredPrompts(raw) {
    try {
        const data = JSON.parse(String(raw || "[]"));
        if (!Array.isArray(data)) return [];
        return sanitizeCardItems(data.map((item) => String(item ?? ""))).items;
    } catch {
        return [];
    }
}

export function serializePromptItems(items) {
    return JSON.stringify(sanitizeCardItems(items).items);
}

/** Map card indices to backend indices (backend ignores blank entries). */
export function buildBackendIndexMap(items) {
    const map = new Map();
    let backendIndex = 0;
    for (let index = 0; index < (items?.length || 0); index += 1) {
        if (String(items[index] ?? "").trim()) {
            map.set(index, backendIndex);
            backendIndex += 1;
        }
    }
    return map;
}

/** Parse pasted text: lines, numbered/bullet lists, ``---`` blocks or JSON. */
export function parsePromptText(input) {
    let text = String(input ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
    if (!text) return sanitizePromptItems([]);
    if (text.includes("```")) {
        const fenced = FENCE_RE.exec(text);
        if (fenced) {
            const inner = fenced[1].trim();
            if (inner) text = inner;
        } else {
            text = text.split("```", 1)[0].trim();
        }
        if (!text) return sanitizePromptItems([]);
    }
    try {
        const data = JSON.parse(text);
        if (Array.isArray(data)) {
            return sanitizePromptItems(data.map(promptFromItem));
        }
        if (data && typeof data === "object") {
            const candidate = data.prompts ?? data.items ?? data.data ?? data.list;
            if (Array.isArray(candidate)) {
                return sanitizePromptItems(candidate.map(promptFromItem));
            }
            if (typeof candidate === "string" && candidate.trim()) {
                return sanitizePromptItems([candidate]);
            }
        }
    } catch {
        /* 非 JSON 文本按分隔符与行解析 */
    }
    if (SEPARATOR_RE.test(text)) {
        return sanitizePromptItems(text.split(SEPARATOR_RE).map((block) => block.trim()));
    }
    const lines = text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.replace(LINE_PREFIX_RE, "").trim())
        .filter(Boolean);
    return sanitizePromptItems(lines);
}

export function splitTxtByLines(text) {
    return String(text || "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
}

export function isTxtFile(file) {
    const name = String(file?.name || file?.webkitRelativePath || "");
    const type = String(file?.type || "");
    return /\.txt$/i.test(name) || type.startsWith("text/");
}

export function parseBoolean(value) {
    if (value === true || value === false) return value;
    if (typeof value === "number") return value !== 0 && Number.isFinite(value);
    const text = String(value ?? "").trim().toLowerCase();
    return text === "1" || text === "true" || text === "yes" || text === "on";
}

export function normalizeMaxTasks(value, fallback = MAX_TASKS_DEFAULT) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        return fallback === undefined ? MAX_TASKS_DEFAULT : fallback;
    }
    return Math.max(MAX_TASKS_MIN, Math.min(MAX_TASKS_MAX, Math.floor(number)));
}

export function normalizeScope(value) {
    const text = String(value || "").trim();
    if (text === SCOPE_FULL_WORKFLOW || text === LEGACY_SCOPE_FULL_WORKFLOW) {
        return SCOPE_FULL_WORKFLOW;
    }
    return SCOPE_CURRENT_LINE;
}

export function normalizeBatchSettings(raw = {}, connected = false) {
    // 兼容中文范围值（只执行当前线 / 执行整个工作流）以及非法输入的安全兜底
    const interval = Number(raw?.interval_seconds);
    const start = Number(raw?.start_number);
    return {
        intervalSeconds: Number.isFinite(interval)
            ? Math.max(0, Math.min(MAX_INTERVAL_SECONDS, interval))
            : 0,
        startNumber: Number.isFinite(start)
            ? Math.max(1, Math.min(MAX_START_NUMBER, Math.floor(start)))
            : 1,
        random: parseBoolean(raw?.random_order),
        scope: normalizeScope(raw?.execution_scope),
        connected: Boolean(connected),
    };
}

export function shuffleArray(items, random = Math.random) {
    const result = Array.from(items || []);
    for (let index = result.length - 1; index > 0; index -= 1) {
        const pick = Math.floor(random() * (index + 1));
        [result[index], result[pick]] = [result[pick], result[index]];
    }
    return result;
}

export function isComfyLinkTuple(value, output) {
    try {
        if (!Array.isArray(value) || value.length !== 2) return false;
        const [sourceId, slot] = value;
        const key = String(sourceId);
        const validId = typeof sourceId === "number"
            || (typeof sourceId === "string" && /^\d+$/.test(sourceId));
        const validSlot = typeof slot === "number" && Number.isFinite(slot);
        return Boolean(validId && validSlot && (output?.[key] ?? output?.[Number(key)]));
    } catch {
        return false;
    }
}

export function collectLinkedSourceIds(value, output, target = new Set()) {
    if (isComfyLinkTuple(value, output)) {
        target.add(String(value[0]));
        return target;
    }
    if (Array.isArray(value)) {
        for (const item of value) collectLinkedSourceIds(item, output, target);
        return target;
    }
    if (value && typeof value === "object") {
        for (const item of Object.values(value)) collectLinkedSourceIds(item, output, target);
    }
    return target;
}

/**
 * Keep only the batch prompt node, its descendants and their ancestors when
 * the execution scope is the connected line.
 */
export function prunePromptToConnectedLine(prompt, node, options = {}) {
    const scope = options.scope ?? SCOPE_CURRENT_LINE;
    if (scope === SCOPE_FULL_WORKFLOW) return prompt;
    try {
        const outputs = prompt?.output;
        const sourceId = String(node?.id ?? "");
        if (!outputs || typeof outputs !== "object" || !sourceId) return prompt;
        if (!(outputs[sourceId] ?? outputs[Number(sourceId)])) return prompt;
        const sourcesByTarget = new Map();
        const dependentsBySource = new Map();
        const keys = Object.keys(outputs).map(String);
        for (const key of keys) {
            const linked = collectLinkedSourceIds(outputs[key]?.inputs || {}, outputs);
            for (const source of linked) {
                if (!sourcesByTarget.has(key)) sourcesByTarget.set(key, new Set());
                sourcesByTarget.get(key).add(source);
                if (!dependentsBySource.has(source)) dependentsBySource.set(source, new Set());
                dependentsBySource.get(source).add(key);
            }
        }
        const connected = new Set([sourceId]);
        const queue = [sourceId];
        while (queue.length) {
            const current = queue.shift();
            for (const dependent of dependentsBySource.get(current) || []) {
                if (!connected.has(dependent)) {
                    connected.add(dependent);
                    queue.push(dependent);
                }
            }
        }
        const kept = new Set();
        const visitAncestors = (key) => {
            if (kept.has(key)) return;
            kept.add(key);
            for (const source of sourcesByTarget.get(key) || []) visitAncestors(source);
        };
        for (const key of connected) visitAncestors(key);
        const filtered = {};
        for (const key of Object.keys(outputs)) {
            if (kept.has(String(key))) filtered[key] = outputs[key];
        }
        prompt.output = filtered;
        options.onInfo?.({
            label: options.label || "",
            sourceId,
            before: keys.length,
            after: Object.keys(filtered).length,
        });
    } catch (error) {
        options.onWarn?.(error);
    }
    return prompt;
}

export function extractPromptId(response) {
    return response?.prompt_id
        || response?.promptId
        || response?.data?.prompt_id
        || response?.data?.promptId
        || null;
}

export function deepClone(value) {
    if (typeof structuredClone === "function") {
        try {
            return structuredClone(value);
        } catch {
            /* 回退 JSON 深拷贝 */
        }
    }
    return JSON.parse(JSON.stringify(value));
}

export function getPromptNodeEntry(prompt, nodeId) {
    const key = String(nodeId);
    return prompt?.output?.[key] ?? prompt?.output?.[Number(key)] ?? null;
}
