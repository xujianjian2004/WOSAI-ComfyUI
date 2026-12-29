/**
 * Pure helpers shared by WOSAI prompt batch and video upload widgets.
 * Kept free of DOM/ComfyUI globals so the contract can be unit tested.
 */

export const VIDEO_EXTENSIONS = Object.freeze([
    ".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v",
]);

export function isVideoFile(name) {
    if (typeof name !== "string") return false;
    const lower = name.toLowerCase();
    return VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function sanitizeVideoName(name) {
    if (typeof name !== "string") return null;
    if (name.includes("..") || name.includes("/") || name.includes("\\")) return null;
    const base = name.trim();
    if (!base || base.startsWith(".")) return null;
    const dot = base.lastIndexOf(".");
    if (dot < 0) return null;
    const stem = base.slice(0, dot).replace(/[^A-Za-z0-9._\- ]/g, "_").trim(" .");
    const ext = base.slice(dot).toLowerCase();
    if (!stem || !VIDEO_EXTENSIONS.includes(ext)) return null;
    return `${stem.slice(0, 160)}${ext}`;
}

export function safeVideoRelative(relative) {
    if (typeof relative !== "string" || !relative.trim()) return null;
    const clean = relative.replace(/\\/g, "/").trim();
    if (clean.startsWith("/") || clean.split("/").includes("..")) return null;
    if (!isVideoFile(clean)) return null;
    return clean;
}

export function nextBatchIndex(index, total) {
    const count = Math.max(0, Math.floor(Number(total) || 0));
    if (count === 0) return 0;
    const current = Math.max(0, Math.floor(Number(index) || 0));
    return (current + 1) % count;
}

export function parsePromptItems(raw) {
    if (raw == null) return [];
    if (Array.isArray(raw)) return raw.map((item) => String(item ?? ""));
    try {
        const parsed = JSON.parse(String(raw));
        if (!Array.isArray(parsed)) return [];
        return parsed.map((item) => String(item ?? ""));
    } catch {
        return [];
    }
}

export function serializePromptItems(items) {
    return JSON.stringify((Array.isArray(items) ? items : []).map((item) => String(item ?? "")));
}

export function formatVideoMeta(info) {
    const fps = Number(info?.fps) || 0;
    const frames = Number(info?.frame_count) || 0;
    const width = Number(info?.width) || 0;
    const height = Number(info?.height) || 0;
    const duration = Number(info?.duration) || 0;
    return `${width}x${height} · ${fps} fps · ${frames} frames · ${duration}s`;
}
