/**
 * 文件夹路径拖拽识别：从 DataTransfer 中提取本地绝对路径。
 *
 * 浏览器出于安全限制通常不暴露拖入文件的完整路径，这里尽量兼容：
 * - text/uri-list / text/plain 中的 file:// URL 或绝对路径文本
 * - Electron 注入的文件路径（file.path / getPathForFile）
 * - 拖入图片文件时回退到其所在文件夹
 */

const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"];
const MAX_DROPPED_FILES = 3000;
const MAX_DROPPED_DEPTH = 20;
const MAX_DROPPED_VISITED = 24000;

export function isAbsoluteLocalPath(path) {
    const text = String(path || "");
    return /^[A-Za-z]:\//.test(text) || text.startsWith("//") || text.startsWith("/");
}

export function pathFromFileUri(uri) {
    const text = String(uri || "").trim();
    if (!/^file:/i.test(text)) return "";
    try {
        const url = new URL(text);
        if (url.protocol !== "file:") return "";
        let pathname = decodeURIComponent(url.pathname || "");
        if (url.hostname && url.hostname.toLowerCase() !== "localhost") {
            pathname = `//${decodeURIComponent(url.hostname)}${pathname}`;
        } else if (/^\/[A-Za-z]:/.test(pathname)) {
            pathname = pathname.slice(1);
        }
        return pathname;
    } catch {
        const match = /^file:\/{2,3}(.*)$/i.exec(text);
        if (!match) return "";
        let rest = match[1];
        try {
            rest = decodeURIComponent(rest);
        } catch {
            /* 保留原始文本 */
        }
        if (/^[A-Za-z]:\//.test(rest)) return rest;
        return rest ? `/${rest.replace(/^\/+/, "")}` : "";
    }
}

export function normalizeLocalPath(raw) {
    let text = String(raw ?? "").trim();
    if (!text) return "";
    if (text.length >= 2) {
        const quoted = (text.startsWith('"') && text.endsWith('"'))
            || (text.startsWith("'") && text.endsWith("'"));
        if (quoted) text = text.slice(1, -1).trim();
    }
    if (
        !text
        || text.length > 1024
        || [...text].some((char) => char.charCodeAt(0) < 32)
    ) {
        return "";
    }
    if (/^file:/i.test(text)) {
        text = pathFromFileUri(text);
        if (!text) return "";
    }
    let normalized = text.replace(/\\/g, "/");
    if (normalized.startsWith("//")) {
        normalized = `//${normalized.slice(2).replace(/\/+/g, "/")}`;
    } else {
        normalized = normalized.replace(/\/+/g, "/");
    }
    if (/^[A-Za-z]:$/.test(normalized)) normalized += "/";
    while (
        normalized.length > 1
        && normalized.endsWith("/")
        && !/^[A-Za-z]:\/$/.test(normalized)
    ) {
        normalized = normalized.slice(0, -1);
    }
    if (!normalized || normalized === "." || normalized === "..") return "";
    if (normalized.split("/").some((part) => part === ".." || part === ".")) return "";
    return normalized;
}

export function parentDirectory(path) {
    const normalized = normalizeLocalPath(path);
    if (!normalized) return "";
    if (normalized === "/" || /^[A-Za-z]:\/$/.test(normalized)) return normalized;
    const trimmed = normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
    const index = trimmed.lastIndexOf("/");
    if (index < 0) return "";
    if (index === 0) return "/";
    const parent = trimmed.slice(0, index);
    if (/^[A-Za-z]:$/.test(parent)) return `${parent}/`;
    if (parent.startsWith("//") && parent.split("/").filter(Boolean).length < 2) {
        return normalized;
    }
    return parent;
}

/** 拖入图片文件时取所在目录，否则视为文件夹路径本身。 */
export function pathToFolderPath(path) {
    const normalized = normalizeLocalPath(path);
    if (!normalized) return "";
    const name = normalized.split("/").filter(Boolean).pop() || "";
    const lower = name.toLowerCase();
    if (IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        return parentDirectory(normalized) || normalized;
    }
    return normalized;
}

export function parseDroppedPathText(text) {
    for (const rawLine of String(text || "").split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        if (/^file:/i.test(line)) {
            const fromUri = normalizeLocalPath(line);
            if (fromUri) return fromUri;
            continue;
        }
        const normalized = normalizeLocalPath(line);
        if (normalized && isAbsoluteLocalPath(normalized)) return normalized;
    }
    return "";
}

export function getDroppedFilePath(file, win = globalThis) {
    if (!file) return "";
    if (typeof file.path === "string" && file.path.trim()) return file.path.trim();
    const bridges = [
        win?.electronAPI,
        win?.electronAPI?.webUtils,
        win?.electronAPI?.api,
        win?.electronAPI?.fileUtils,
        win?.comfyAPI?.electron,
        win?.comfyAPI?.electronAPI,
        win?.comfyDesktopAPI,
        win?.comfyDesktop?.electronAPI,
        win?.desktopAPI,
    ];
    for (const bridge of bridges) {
        const getter = bridge?.getPathForFile;
        if (typeof getter !== "function") continue;
        try {
            const value = getter.call(bridge, file);
            if (typeof value === "string" && value.trim()) return value.trim();
        } catch {
            /* 非 Electron 桥接忽略 */
        }
    }
    return "";
}

export function extractDroppedFolderPath(dataTransfer, win = globalThis) {
    if (!dataTransfer) return "";
    const readData = (type) => {
        try {
            return dataTransfer.getData?.(type) || "";
        } catch {
            return "";
        }
    };
    for (const text of [readData("text/uri-list"), readData("text/plain")]) {
        const parsed = parseDroppedPathText(text);
        if (parsed) return pathToFolderPath(parsed);
    }
    let files = [];
    try {
        files = Array.from(dataTransfer.files || []);
    } catch {
        /* 忽略不可读的 files 列表 */
    }
    for (const file of files) {
        const raw = getDroppedFilePath(file, win);
        if (!raw) continue;
        const folder = pathToFolderPath(raw);
        if (folder) return folder;
    }
    return "";
}

export function droppedFolderName(dataTransfer) {
    const items = Array.from(dataTransfer?.items || []);
    for (const item of items) {
        if (item?.kind !== "file") continue;
        try {
            const entry = item.webkitGetAsEntry?.();
            if (entry?.isDirectory && entry.name) return String(entry.name);
        } catch {
            /* ignore */
        }
        try {
            const file = item.getAsFile?.();
            if (
                file
                && file.size === 0
                && !file.type
                && file.name
                && !/\.[^./\\]+$/.test(file.name)
            ) {
                return String(file.name);
            }
        } catch {
            /* ignore */
        }
    }
    const files = Array.from(dataTransfer?.files || []);
    for (const file of files) {
        if (
            file
            && file.size === 0
            && !file.type
            && file.name
            && !/\.[^./\\]+$/.test(file.name)
        ) {
            return String(file.name);
        }
    }
    return "";
}

export function droppedContainsDirectory(dataTransfer) {
    const items = Array.from(dataTransfer?.items || []);
    for (const item of items) {
        if (item?.kind !== "file") continue;
        try {
            const entry = item.webkitGetAsEntry?.();
            if (entry?.isDirectory) return true;
        } catch {
            /* 不支持 webkitGetAsEntry 时忽略 */
        }
        try {
            const file = item.getAsFile?.();
            if (
                file
                && file.size === 0
                && !file.type
                && !/\.[^./\\]+$/.test(file.name || "")
            ) {
                return true;
            }
        } catch {
            /* ignore */
        }
    }
    return false;
}

function readDirectoryBatch(reader) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (entries) => {
            if (settled) return;
            settled = true;
            resolve(Array.isArray(entries) ? entries : []);
        };
        try {
            const maybe = reader.readEntries(finish, () => finish([]));
            if (maybe && typeof maybe.then === "function") {
                maybe.then(finish).catch(() => finish([]));
            }
        } catch {
            finish([]);
        }
    });
}

async function readAllDirectoryEntries(reader, limit = MAX_DROPPED_VISITED) {
    const all = [];
    for (;;) {
        const batch = await readDirectoryBatch(reader);
        if (!batch.length) break;
        all.push(...batch);
        if (all.length >= limit) break;
    }
    return all;
}

function readEntryFile(entry) {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (file) => {
            if (settled) return;
            settled = true;
            resolve(file || null);
        };
        try {
            const maybe = entry.file(finish, () => finish(null));
            if (maybe && typeof maybe.then === "function") {
                maybe.then(finish).catch(() => finish(null));
            }
        } catch {
            finish(null);
        }
    });
}

/**
 * 浏览器拖入文件夹时无法读取绝对路径，但可通过 FileSystemEntry 递归读取内容。
 * 返回带相对路径（含顶层文件夹名）的文件记录，供前端复制到输入目录后加载。
 */
export async function collectDroppedFiles(dataTransfer, options = {}) {
    const maxFiles = Math.max(1, Number(options.maxFiles) || MAX_DROPPED_FILES);
    const maxVisited = Math.max(1, Number(options.maxVisited) || MAX_DROPPED_VISITED);
    const accept = typeof options.accept === "function" ? options.accept : () => true;
    const records = [];
    let hadEntries = false;
    let truncated = false;
    let visited = 0;

    const walkEntry = async (entry, relativePath, depth) => {
        if (!entry || depth > MAX_DROPPED_DEPTH) return;
        visited += 1;
        if (visited > maxVisited) {
            truncated = true;
            return;
        }
        if (entry.isDirectory) {
            hadEntries = true;
            if (records.length >= maxFiles) {
                truncated = true;
                return;
            }
            let reader = null;
            try {
                reader = entry.createReader?.();
            } catch {
                /* 无法读取目录时按空目录处理 */
            }
            if (!reader) return;
            const children = await readAllDirectoryEntries(reader, maxVisited);
            for (const child of children) {
                const name = String(child?.name || "");
                if (!name || name.startsWith(".")) continue;
                await walkEntry(child, `${relativePath}/${name}`, depth + 1);
                if (records.length >= maxFiles || visited >= maxVisited) {
                    truncated = true;
                    return;
                }
            }
            return;
        }
        const file = await readEntryFile(entry);
        if (!file) return;
        if (!accept(file, relativePath)) return;
        if (records.length >= maxFiles) {
            truncated = true;
            return;
        }
        records.push({ file, relativePath });
    };

    const items = Array.from(dataTransfer?.items || []);
    for (const item of items) {
        if (item?.kind !== "file") continue;
        let entry = null;
        try {
            entry = item.webkitGetAsEntry?.();
        } catch {
            /* 非 Chromium 拖拽项没有目录入口 */
        }
        if (!entry) continue;
        const name = String(entry.name || "pictures");
        if (name.startsWith(".")) continue;
        await walkEntry(entry, name, 0);
        if (records.length >= maxFiles || visited >= maxVisited) {
            truncated = true;
            break;
        }
    }
    return { records, hadEntries, truncated };
}
