/** Pure helpers for the WOSAI visual model browser. */

const INCLUDE = ["ckpt", "model", "lora", "vae", "unet", "controlnet", "checkpoint"];
const EXCLUDE = ["model_type"];

export function isModelWidget(widget) {
    const name = String(widget?.name || "").toLowerCase();
    if (!name || !widget?.options?.values) return false;
    if (EXCLUDE.some((token) => name.includes(token))) return false;
    return INCLUDE.some((token) => name.includes(token));
}

export function filterModels(models, query = "", baseModel = "", fpFormat = "", allowNsfw = true) {
    const needle = String(query || "").trim().toLowerCase();
    const base = String(baseModel || "").trim().toLowerCase();
    const fp = String(fpFormat || "").trim().toLowerCase();
    return (Array.isArray(models) ? models : []).filter((model) => {
        if (!allowNsfw && model.is_nsfw) return false;
        if (base && String(model.base_model || "").toLowerCase() !== base) return false;
        if (fp && String(model.fp_format || "").toLowerCase() !== fp) return false;
        if (needle) {
            const haystack = `${model.name || ""} ${model.name_cn || ""}`.toLowerCase();
            if (!haystack.includes(needle)) return false;
        }
        return true;
    });
}

export function uniqueValues(models, field) {
    const set = new Set();
    for (const model of Array.isArray(models) ? models : []) {
        const value = String(model?.[field] || "").trim();
        if (value) set.add(value);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
}

export function previewUrl(type, name) {
    const params = new URLSearchParams({ type: String(type || ""), name: String(name || "") });
    return `/api/wosai/model_preview?${params.toString()}`;
}

export function notesUrl(type, name) {
    const params = new URLSearchParams({ type: String(type || ""), name: String(name || "") });
    return `/api/wosai/model_notes?${params.toString()}`;
}

export function normalizeNotes(items) {
    if (!Array.isArray(items)) return [];
    return items.slice(0, 100).map((item) => ({
        title: String(item?.title || "").slice(0, 120),
        content: String(item?.content || "").slice(0, 2000),
    }));
}
