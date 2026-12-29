/** Pure helpers for the WOSAI batch image loader widget. */

const PATH_SEPARATORS = /[\\/]/;
const ALLOWED_TYPES = new Set(["input", "temp", "output"]);
const MAX_METAS = 256;

function hasControlChar(value) {
    for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        if (code < 0x20 || code === 0x7f) return true;
    }
    return false;
}

function validComponent(value) {
    return Boolean(value)
        && value !== "."
        && value !== ".."
        && !value.startsWith(".")
        && !value.includes("..")
        && !PATH_SEPARATORS.test(value)
        && !hasControlChar(value);
}

export function normalizeMetas(raw) {
    let items = raw;
    if (typeof raw === "string") {
        try {
            items = JSON.parse(raw || "[]");
        } catch {
            return [];
        }
    }
    if (!Array.isArray(items)) return [];
    const result = [];
    for (const item of items.slice(0, MAX_METAS)) {
        if (!item || typeof item !== "object") continue;
        const filename = String(item.filename || item.name || "").trim();
        const subfolder = String(item.subfolder || "").trim().replaceAll("\\", "/");
        const type = String(item.type || "input").trim().toLowerCase();
        if (!validComponent(filename)) continue;
        if (!ALLOWED_TYPES.has(type)) continue;
        if (subfolder && subfolder.split("/").some((part) => !validComponent(part))) continue;
        result.push({ filename, subfolder, type });
    }
    return result;
}

export function serializeMetas(metas) {
    return JSON.stringify(normalizeMetas(metas));
}

export function thumbUrl(meta) {
    const params = new URLSearchParams({
        filename: meta.filename,
        subfolder: meta.subfolder || "",
        type: meta.type || "temp",
        channel: "rgb",
    });
    return `/view?${params.toString()}`;
}

export function labelOf(meta) {
    return [meta.type, meta.subfolder, meta.filename].filter(Boolean).join("/");
}

export function resolveSelection(length, selectedIndex, batchStart, batchEnd) {
    if (length <= 0) return [];
    const selected = selectedIndex < 0 ? length - 1 : Math.min(selectedIndex, length - 1);
    if (batchStart < 0) return [selected];
    let start = Math.min(Math.max(0, batchStart), length - 1);
    let end = batchEnd < 0 ? length - 1 : Math.min(Math.max(0, batchEnd), length - 1);
    if (start > end) [start, end] = [end, start];
    return Array.from({ length: end - start + 1 }, (_, i) => start + i);
}
