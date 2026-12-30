/**
 * Pure helpers shared by the migrated AI tool node widgets.
 * Kept free of DOM / ComfyUI imports so node --test can cover them directly.
 */

export const VIDEO_UPLOAD_SUBFOLDER = "wosai_video_uploads";

export function parseImageList(value) {
    const text = Array.isArray(value) ? value.join("\n") : String(value ?? "");
    return text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
}

export function formatImageList(names) {
    return (names || [])
        .map((name) => String(name ?? "").trim())
        .filter(Boolean)
        .join("\n");
}

export function parsePromptList(value) {
    if (Array.isArray(value)) {
        return value.map((item) => (item == null ? "" : String(item)));
    }
    try {
        const parsed = JSON.parse(String(value ?? "[]"));
        if (!Array.isArray(parsed)) return [];
        return parsed.map((item) => (item == null ? "" : String(item)));
    } catch {
        return [];
    }
}

export function formatPromptList(items) {
    return JSON.stringify(
        (items || []).map((item) => (item == null ? "" : String(item))),
    );
}

export function splitPromptLines(text) {
    return String(text ?? "")
        .replace(/\r\n/g, "\n")
        .replace(/\r/g, "\n")
        .replace(/\u2028/g, "\n")
        .replace(/\u2029/g, "\n")
        .replace(/\u0085/g, "\n")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
}

export function clonePromptPayload(prompt) {
    if (typeof structuredClone === "function") return structuredClone(prompt);
    return JSON.parse(JSON.stringify(prompt));
}

export function patchPromptNodeInputs(basePrompt, nodeId, inputsPatch) {
    const prompt = clonePromptPayload(basePrompt);
    const key = String(nodeId);
    const apiNode = prompt?.output?.[key] ?? prompt?.output?.[Number(key)];
    if (!apiNode) return null;
    apiNode.inputs = apiNode.inputs || {};
    Object.assign(apiNode.inputs, inputsPatch || {});
    return prompt;
}

export function clampInteger(value, min, max) {
    const numeric = Math.floor(Number(value));
    if (!Number.isFinite(numeric)) return min;
    return Math.max(min, Math.min(max, numeric));
}
