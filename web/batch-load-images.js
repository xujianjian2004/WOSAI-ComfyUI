import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";
import {
    formatImageList,
    parseImageList,
    patchPromptNodeInputs,
} from "./shared/ai-tools-core.js";

const NODE_TYPE = "WOSAI_BatchLoadImages";
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tif", ".tiff"];
const GALLERY_STEP = 300;
const COPY_LIMIT = 3000;

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setWidgetValue(node, name, value) {
    const widget = getWidget(node, name);
    if (!widget) return;
    widget.value = value;
    widget.callback?.(value);
    app.graph?.setDirtyCanvas?.(true, false);
}

function viewUrl(filename) {
    const normalized = String(filename || "").replace(/\\/g, "/");
    const parts = normalized.split("/");
    const basename = parts.pop() || "";
    const subfolder = parts.join("/");
    const query = new URLSearchParams({ filename: basename, type: "input" });
    if (subfolder) query.set("subfolder", subfolder);
    const preview = app.getPreviewFormatParam?.() || "";
    const rand = app.getRandParam?.() || "";
    return api.apiURL(`/view?${query.toString()}${preview}${rand}`);
}

function thumbUrl({ name, v, source }) {
    const query = new URLSearchParams({ name, source: source || "input", size: "160" });
    if (v) query.set("v", String(v));
    // v doubles as a browser cache-busting token; the route itself hashes file state.
    return api.apiURL(`/wosai/batch_images/thumb?${query.toString()}`);
}

async function uploadImage(file, subfolder = "") {
    const body = new FormData();
    body.append("image", file, file.name);
    body.append("type", "input");
    if (subfolder) {
        body.append("subfolder", subfolder);
        body.append("overwrite", "true");
    }
    const response = await api.fetchApi("/upload/image", { method: "POST", body });
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    const json = await response.json();
    const name = json?.name;
    if (!name) return "";
    return json?.subfolder ? `${json.subfolder}/${name}` : name;
}

async function fetchFolderPictures(folder, filter, subfolders, sort, source) {
    const query = new URLSearchParams({
        folder,
        filter,
        subfolders: subfolders ? "1" : "0",
        sort,
        source: source || "input",
    });
    const response = await api.fetchApi(`/wosai/batch_images/list?${query.toString()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (Array.isArray(json?.pictures)) {
        return json.pictures
            .filter((item) => item && typeof item.name === "string" && item.name)
            .map((item) => ({ name: item.name, v: String(item.v ?? "") }));
    }
    return Array.isArray(json?.images)
        ? json.images
            .filter((name) => typeof name === "string" && name)
            .map((name) => ({ name, v: "" }))
        : [];
}

async function fetchSubfolders(source, folder) {
    const query = new URLSearchParams({ source: source || "input", folder });
    const response = await api.fetchApi(`/wosai/batch_images/folders?${query.toString()}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    return Array.isArray(json?.folders)
        ? json.folders.filter((name) => typeof name === "string" && name)
        : [];
}

function pickFiles({ directory = false, multiple = true } = {}) {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = "image/*";
        input.multiple = multiple;
        input.style.display = "none";
        if (directory) {
            input.webkitdirectory = true;
            input.directory = true;
        }
        document.body.appendChild(input);
        const finish = () => {
            const files = Array.from(input.files || []);
            input.remove();
            resolve(files);
        };
        input.addEventListener("change", finish, { once: true });
        input.addEventListener("cancel", finish, { once: true });
        input.click();
    });
}

function hasImageExtension(file) {
    const name = String(file?.name || "").toLowerCase();
    return IMAGE_EXTENSIONS.some((ext) => name.endsWith(ext));
}

function folderName(name) {
    const cleaned = String(name ?? "")
        .replace(/[\\/:*?"<>|]+/g, "_")
        .replace(/^\.+/, "")
        .trim();
    return cleaned || "pictures";
}

function createButton(labelKey, fallback, extraClass = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `wosai-ai-btn${extraClass ? ` ${extraClass}` : ""}`;
    button.textContent = t(labelKey, fallback);
    return button;
}

function parsePicked(text) {
    const raw = String(text ?? "").trim();
    if (!raw) return null;
    try {
        const value = JSON.parse(raw);
        if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
            return null;
        }
        return [...new Set(value.map((item) => item.replaceAll("\\", "/")))];
    } catch {
        return null;
    }
}

function pickedNames(picked, names) {
    if (picked === null) return [...names];
    const wanted = new Set(picked);
    return names.filter((name) => wanted.has(name));
}

function isPicked(picked, name) {
    return picked === null || picked.includes(name);
}

function settlePicked(list, names) {
    const kept = pickedNames(list, names);
    return kept.length === names.length && names.length > 0 ? null : kept;
}

function togglePick(picked, names, name) {
    if (!names.includes(name)) return picked;
    const current = pickedNames(picked, names);
    const next = current.includes(name)
        ? current.filter((item) => item !== name)
        : [...current, name];
    return settlePicked(next, names);
}

function pickRange(picked, names, from, to, on) {
    const a = names.indexOf(from);
    const b = names.indexOf(to);
    if (a < 0 || b < 0) return picked;
    const span = new Set(names.slice(Math.min(a, b), Math.max(a, b) + 1));
    const current = pickedNames(picked, names);
    const next = on
        ? [...new Set([...current, ...span])]
        : current.filter((name) => !span.has(name));
    return settlePicked(next, names);
}

function serializePicked(picked, names) {
    if (picked === null) return "";
    return JSON.stringify(pickedNames(picked, names));
}

function parentOf(folder) {
    const parts = String(folder ?? "").split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
}

function childOf(folder, name) {
    return [...String(folder ?? "").split("/").filter(Boolean), name].join("/");
}

function createBatchLoadImagesUI(node) {
    ensureWosaiStyles([
        ["wosai-ai-tools-css", new URL("./styles/ai-tools.css?v=3", import.meta.url).href],
    ]);
    const listWidget = getWidget(node, "image_list");
    const picturesWidget = getWidget(node, "pictures");
    hideSerializableWidget(listWidget);
    hideSerializableWidget(picturesWidget);

    const root = document.createElement("div");
    root.className = "wosai-ai-panel";

    const toolbar = document.createElement("div");
    toolbar.className = "wosai-ai-toolbar";
    const selectBtn = createButton("nodes.batchLoadImages.selectImages", "Select Images");
    const addBtn = createButton("nodes.batchLoadImages.addImages", "Add Images");
    const folderBtn = createButton("nodes.batchLoadImages.selectFolder", "Select Folder");
    const browseBtn = createButton("nodes.batchLoadImages.browseFolder", "Browse");
    const pickAllBtn = createButton("nodes.batchLoadImages.pickAll", "All");
    const pickNoneBtn = createButton("nodes.batchLoadImages.pickNone", "None");
    const reloadBtn = createButton("nodes.batchLoadImages.reload", "Reload");
    const queueAllBtn = createButton("nodes.batchLoadImages.queueAll", "Queue All");
    const queueOneBtn = createButton("nodes.batchLoadImages.queueCurrent", "Queue Current");
    const clearBtn = createButton("nodes.batchLoadImages.clear", "Clear", "wosai-ai-btn--danger");
    toolbar.append(
        selectBtn,
        addBtn,
        folderBtn,
        browseBtn,
        pickAllBtn,
        pickNoneBtn,
        reloadBtn,
        queueAllBtn,
        queueOneBtn,
        clearBtn,
    );

    const info = document.createElement("div");
    info.className = "wosai-ai-info";

    const drop = document.createElement("div");
    drop.className = "wosai-ai-drop";
    drop.textContent = t("nodes.batchLoadImages.dropHint", "Drop images here or use the buttons above");

    const grid = document.createElement("div");
    grid.className = "wosai-ai-grid";

    let folderPictures = [];
    let folderError = false;
    let folderRequest = 0;
    let folderTimer = null;
    let galleryLimit = GALLERY_STEP;
    let lastPickedName = null;
    let browseEl = null;
    let browseAbort = null;

    const getNames = () => parseImageList(listWidget?.value);
    const getFolderPath = () => String(getWidget(node, "folder_path")?.value || "").trim();
    const getSource = () => String(getWidget(node, "source")?.value || "input");
    const getFilter = () => String(getWidget(node, "image_filter")?.value || "All");
    const getSort = () => String(getWidget(node, "sort")?.value || "name");
    const getMode = () => String(getWidget(node, "mode")?.value || "batch");
    const getScanSubfolders = () => getWidget(node, "scan_subfolders")?.value !== false;
    const getIndex = () => {
        const value = Math.floor(Number(getWidget(node, "index")?.value) || 0);
        return Math.max(0, Number.isFinite(value) ? value : 0);
    };
    const getPicked = () => parsePicked(picturesWidget?.value);
    const folderNames = () => folderPictures.map((picture) => picture.name);

    const writeNames = (names, { notify = true } = {}) => {
        if (!listWidget) return;
        listWidget.value = formatImageList(names);
        if (notify) listWidget.callback?.(listWidget.value);
        app.graph?.setDirtyCanvas?.(true, false);
    };

    const writePicked = (picked, names) => {
        if (!picturesWidget) return;
        const value = serializePicked(picked, names);
        if (picturesWidget.value === value) return;
        picturesWidget.value = value;
        picturesWidget.callback?.(value);
        app.graph?.setDirtyCanvas?.(true, false);
    };

    const isFolderMode = () => getNames().length === 0 && Boolean(getFolderPath());

    const currentFolderName = (chosen) => {
        if (!chosen.length || getMode() === "batch") return null;
        return chosen[Math.min(getIndex(), chosen.length - 1)] || null;
    };

    const updateModeUi = () => {
        const showFolderTools = isFolderMode();
        const display = showFolderTools ? "" : "none";
        pickAllBtn.style.display = display;
        pickNoneBtn.style.display = display;
        reloadBtn.style.display = display;
    };

    const updateInfo = () => {
        const uploadNames = getNames();
        if (uploadNames.length) {
            info.textContent = `${t("nodes.batchLoadImages.selected", "Images")}: ${uploadNames.length}`;
            return;
        }
        const folder = getFolderPath();
        if (folder) {
            const names = folderNames();
            const count = pickedNames(getPicked(), names).length;
            info.textContent = `${t("nodes.batchLoadImages.folderSource", "Folder")}: ${getSource()}/${folder} · ${t("nodes.batchLoadImages.picked", "Picked")}: ${count} / ${t("nodes.batchLoadImages.total", "Total")}: ${names.length}`;
            return;
        }
        info.textContent = `${t("nodes.batchLoadImages.selected", "Images")}: 0`;
    };

    const repaintStates = () => {
        const cards = grid.querySelectorAll(".wosai-ai-card");
        if (!isFolderMode()) {
            const selected = getIndex();
            cards.forEach((card, index) => {
                card.classList.remove("is-dimmed", "is-current");
                card.classList.toggle("is-selected", index === selected);
            });
            updateInfo();
            return;
        }
        const picked = getPicked();
        const names = folderNames();
        const chosen = pickedNames(picked, names);
        const current = currentFolderName(chosen);
        cards.forEach((card) => {
            const name = card.dataset.name || "";
            const on = isPicked(picked, name);
            card.classList.toggle("is-dimmed", !on);
            card.classList.toggle("is-selected", on);
            card.classList.toggle("is-current", name === current);
        });
        updateInfo();
    };

    const redraw = () => {
        const uploadNames = getNames();
        const folder = getFolderPath();
        const usingFolder = uploadNames.length === 0 && Boolean(folder);
        const entries = usingFolder
            ? folderPictures
            : uploadNames.map((name) => ({ name, v: "" }));
        const picked = usingFolder ? getPicked() : null;
        const names = usingFolder ? entries.map((entry) => entry.name) : [];
        const chosen = pickedNames(picked, names);
        const current = usingFolder ? currentFolderName(chosen) : null;
        const selectedIndex = getIndex();
        updateModeUi();
        grid.replaceChildren();
        if (!entries.length) {
            const empty = document.createElement("div");
            empty.className = "wosai-ai-empty";
            if (usingFolder) {
                empty.textContent = folderError
                    ? t("nodes.batchLoadImages.invalidFolder", "Invalid folder path or unreadable directory")
                    : t("nodes.batchLoadImages.noFolderImages", "No matching images");
            } else {
                empty.textContent = t("nodes.batchLoadImages.empty", "No images selected");
            }
            grid.appendChild(empty);
            updateInfo();
            return;
        }
        const visible = usingFolder ? entries.slice(0, galleryLimit) : entries;
        const fragment = document.createDocumentFragment();
        visible.forEach((entry, index) => {
            const name = entry.name;
            const card = document.createElement("div");
            const on = usingFolder ? isPicked(picked, name) : index === selectedIndex;
            const classes = ["wosai-ai-card"];
            if (usingFolder && !on) classes.push("is-dimmed");
            if (on) classes.push("is-selected");
            if (usingFolder && name === current) classes.push("is-current");
            card.className = classes.join(" ");
            card.dataset.name = name;
            card.title = name;
            card.addEventListener("click", (event) => {
                if (!usingFolder) {
                    setWidgetValue(node, "index", index);
                    repaintStates();
                    return;
                }
                const namesNow = folderNames();
                const pickedNow = getPicked();
                const turningOn = !isPicked(pickedNow, name);
                const next = event.shiftKey && lastPickedName && lastPickedName !== name
                    ? pickRange(pickedNow, namesNow, lastPickedName, name, turningOn)
                    : togglePick(pickedNow, namesNow, name);
                lastPickedName = name;
                writePicked(next, namesNow);
                repaintStates();
            });
            card.addEventListener("dblclick", (event) => {
                if (!usingFolder) return;
                event.preventDefault();
                const namesNow = folderNames();
                let pickedNow = getPicked();
                if (!isPicked(pickedNow, name)) {
                    pickedNow = togglePick(pickedNow, namesNow, name);
                    writePicked(pickedNow, namesNow);
                }
                const chosenNow = pickedNames(getPicked(), namesNow);
                const position = chosenNow.indexOf(name);
                if (position >= 0) setWidgetValue(node, "index", position);
                repaintStates();
            });

            const thumb = document.createElement("div");
            thumb.className = "wosai-ai-thumb";
            const image = document.createElement("img");
            image.src = usingFolder
                ? thumbUrl({ name, v: entry.v, source: getSource() })
                : viewUrl(name);
            image.alt = name;
            image.decoding = "async";
            image.loading = "lazy";
            thumb.appendChild(image);
            if (!usingFolder) {
                const remove = document.createElement("button");
                remove.type = "button";
                remove.className = "wosai-ai-del";
                remove.textContent = "×";
                remove.title = t("nodes.batchLoadImages.delete", "Remove");
                remove.addEventListener("click", (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const next = getNames();
                    next.splice(index, 1);
                    writeNames(next);
                    void refreshSource();
                });
                thumb.appendChild(remove);
            }

            const label = document.createElement("div");
            label.className = "wosai-ai-label";
            label.textContent = name;
            label.title = name;

            card.append(thumb, label);
            fragment.appendChild(card);
        });
        if (usingFolder && entries.length > visible.length) {
            const more = document.createElement("button");
            more.type = "button";
            more.className = "wosai-ai-btn wosai-ai-more";
            more.textContent = `${t("nodes.batchLoadImages.showMore", "Show more")} (${entries.length - visible.length})`;
            more.addEventListener("click", () => {
                galleryLimit += GALLERY_STEP;
                redraw();
            });
            fragment.appendChild(more);
        }
        grid.appendChild(fragment);
        updateInfo();
    };

    const refreshSource = async () => {
        if (getNames().length) {
            folderRequest += 1;
            folderError = false;
            redraw();
            return;
        }
        const folder = getFolderPath();
        if (!folder) {
            folderRequest += 1;
            folderPictures = [];
            folderError = false;
            galleryLimit = GALLERY_STEP;
            redraw();
            return;
        }
        const request = ++folderRequest;
        try {
            const pictures = await fetchFolderPictures(
                folder,
                getFilter(),
                getScanSubfolders(),
                getSort(),
                getSource(),
            );
            if (request !== folderRequest) return;
            folderPictures = pictures;
            folderError = false;
        } catch (error) {
            if (request !== folderRequest) return;
            console.warn("[WOSAI_BatchLoadImages] folder scan failed", error);
            folderPictures = [];
            folderError = true;
        }
        galleryLimit = GALLERY_STEP;
        redraw();
    };

    const scheduleRefresh = () => {
        if (folderTimer) clearTimeout(folderTimer);
        folderTimer = setTimeout(() => {
            folderTimer = null;
            void refreshSource();
        }, 200);
    };

    const resetPickedAndRefresh = () => {
        folderRequest += 1;
        writePicked(null, []);
        lastPickedName = null;
        scheduleRefresh();
    };

    const uploadFiles = async (files, { replace = false } = {}) => {
        const images = Array.from(files || []).filter((file) => {
            if (!file) return false;
            if (file.type) return file.type.startsWith("image/");
            return hasImageExtension(file);
        });
        if (!images.length) return;
        const uploaded = [];
        try {
            for (const file of images) {
                const name = await uploadImage(file);
                if (name) uploaded.push(name);
            }
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] upload failed", error);
            showToast(t("nodes.batchLoadImages.uploadFailed", "Image upload failed"), { icon: "warning" });
        }
        if (!uploaded.length) return;
        const existing = replace ? [] : getNames();
        writeNames(existing.concat(uploaded));
        void refreshSource();
    };

    const copyLocalFolder = async () => {
        const files = await pickFiles({ directory: true, multiple: true });
        const images = files.filter((file) => {
            if (!hasImageExtension(file) || String(file.name).startsWith(".")) return false;
            const parts = String(file.webkitRelativePath || file.name).split("/").filter(Boolean);
            return !parts.some((part) => part.startsWith("."));
        });
        if (!images.length) {
            showToast(t("nodes.batchLoadImages.noFolderImages", "No matching images"), { icon: "warning" });
            return;
        }
        const rows = images.slice(0, COPY_LIMIT).map((file) => {
            const parts = String(file.webkitRelativePath || file.name).split("/").filter(Boolean);
            const top = folderName(parts.length > 1 ? parts[0] : "pictures");
            const subdir = parts.slice(1, -1).join("/");
            return { file, subfolder: subdir ? `${top}/${subdir}` : top, top };
        });
        let copied = 0;
        try {
            for (const row of rows) {
                const name = await uploadImage(row.file, row.subfolder);
                if (name) copied += 1;
            }
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] folder copy failed", error);
            showToast(t("nodes.batchLoadImages.uploadFailed", "Image upload failed"), { icon: "warning" });
        }
        if (!copied) return;
        const target = rows[0].top;
        if (getNames().length) writeNames([]);
        setWidgetValue(node, "source", "input");
        setWidgetValue(node, "folder_path", target);
        writePicked(null, []);
        lastPickedName = null;
        galleryLimit = GALLERY_STEP;
        await refreshSource();
        showToast(t("nodes.batchLoadImages.folderCopied", "Folder copied into the input directory"));
        if (images.length > COPY_LIMIT) {
            showToast(
                t("nodes.batchLoadImages.folderCopyTruncated", "Too many images; only the first 3000 were copied"),
                { icon: "warning" },
            );
        }
    };

    const closeBrowse = () => {
        if (!browseEl) return;
        browseAbort?.abort();
        browseEl.remove();
        browseEl = null;
        browseAbort = null;
    };

    const openBrowse = async () => {
        closeBrowse();
        const panel = document.createElement("div");
        panel.className = "wosai-ai-browse";
        const path = document.createElement("div");
        path.className = "wosai-ai-browse-path";
        const list = document.createElement("div");
        list.className = "wosai-ai-browse-list";
        const foot = document.createElement("div");
        foot.className = "wosai-ai-browse-foot";
        const cancel = createButton("nodes.batchLoadImages.cancel", "Cancel");
        const use = createButton("nodes.batchLoadImages.useFolder", "Use this folder");
        foot.append(cancel, use);
        panel.append(path, list, foot);
        const abort = new AbortController();
        browseEl = panel;
        browseAbort = abort;
        let at = getFolderPath();
        let browseToken = 0;

        const show = async (folder) => {
            const token = ++browseToken;
            let subfolders = [];
            try {
                subfolders = await fetchSubfolders(getSource(), folder);
            } catch (error) {
                if (folder) {
                    if (browseEl !== panel || token !== browseToken) return;
                    await show("");
                    return;
                }
                console.warn("[WOSAI_BatchLoadImages] folder browse failed", error);
            }
            if (browseEl !== panel || token !== browseToken) return;
            at = folder;
            path.textContent = `${getSource()} / ${at || "(root)"}`;
            list.replaceChildren();
            if (at) {
                const up = document.createElement("button");
                up.type = "button";
                up.className = "wosai-ai-browse-row is-up";
                up.textContent = `↑ ${t("nodes.batchLoadImages.upFolder", "Up")}`;
                up.addEventListener("click", () => {
                    void show(parentOf(at));
                });
                list.appendChild(up);
            }
            if (!subfolders.length) {
                const empty = document.createElement("div");
                empty.className = "wosai-ai-browse-empty";
                empty.textContent = t("nodes.batchLoadImages.browseEmpty", "No subfolders");
                list.appendChild(empty);
            }
            for (const name of subfolders) {
                const row = document.createElement("button");
                row.type = "button";
                row.className = "wosai-ai-browse-row";
                row.textContent = name;
                row.title = name;
                row.addEventListener("click", () => {
                    void show(childOf(at, name));
                });
                list.appendChild(row);
            }
        };

        cancel.addEventListener("click", closeBrowse);
        use.addEventListener("click", () => {
            closeBrowse();
            if (getNames().length) writeNames([]);
            setWidgetValue(node, "folder_path", at);
            writePicked(null, []);
            lastPickedName = null;
            galleryLimit = GALLERY_STEP;
            void refreshSource();
        });
        document.body.appendChild(panel);
        const box = browseBtn.getBoundingClientRect();
        panel.style.left = `${Math.max(8, Math.min(window.innerWidth - 278, box.left))}px`;
        panel.style.top = `${Math.max(8, Math.min(window.innerHeight - 338, box.bottom + 4))}px`;
        window.addEventListener("pointerdown", (event) => {
            if (!panel.contains(event.target)) closeBrowse();
        }, { capture: true, signal: abort.signal });
        window.addEventListener("keydown", (event) => {
            if (event.key === "Escape") closeBrowse();
        }, { signal: abort.signal });
        panel.addEventListener("wheel", (event) => event.stopPropagation(), { signal: abort.signal });
        await show(at);
    };

    selectBtn.addEventListener("click", async () => {
        const files = await pickFiles({ multiple: true });
        await uploadFiles(files, { replace: true });
    });
    addBtn.addEventListener("click", async () => {
        const files = await pickFiles({ multiple: true });
        await uploadFiles(files, { replace: false });
    });
    folderBtn.addEventListener("click", () => {
        void copyLocalFolder();
    });
    browseBtn.addEventListener("click", () => {
        void openBrowse();
    });
    pickAllBtn.addEventListener("click", () => {
        writePicked(null, folderNames());
        repaintStates();
    });
    pickNoneBtn.addEventListener("click", () => {
        writePicked([], folderNames());
        repaintStates();
    });
    reloadBtn.addEventListener("click", () => {
        void refreshSource();
    });
    clearBtn.addEventListener("click", () => {
        if (getNames().length) {
            writeNames([]);
        } else if (getFolderPath()) {
            setWidgetValue(node, "folder_path", "");
        }
        folderPictures = [];
        folderError = false;
        writePicked(null, []);
        void refreshSource();
    });
    drop.addEventListener("click", () => selectBtn.click());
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
        await uploadFiles(Array.from(event.dataTransfer?.files || []), { replace: false });
    });

    queueOneBtn.addEventListener("click", async () => {
        try {
            const prompt = await app.graphToPrompt();
            await api.queuePrompt(0, prompt);
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] queue current failed", error);
        }
    });
    queueAllBtn.addEventListener("click", async () => {
        const maxWidget = getWidget(node, "max_images");
        const maxImages = Number(maxWidget?.value) || 0;
        let entries = getNames();
        if (!entries.length && getFolderPath()) {
            try {
                folderPictures = await fetchFolderPictures(
                    getFolderPath(),
                    getFilter(),
                    getScanSubfolders(),
                    getSort(),
                    getSource(),
                );
                folderError = false;
                const names = folderNames();
                entries = pickedNames(getPicked(), names);
                redraw();
            } catch (error) {
                console.warn("[WOSAI_BatchLoadImages] folder scan failed", error);
                folderError = true;
                folderPictures = [];
                redraw();
                showToast(
                    t("nodes.batchLoadImages.invalidFolder", "Invalid folder path or unreadable directory"),
                    { icon: "warning" },
                );
                return;
            }
            if (!entries.length) {
                showToast(
                    t("nodes.batchLoadImages.nonePicked", "Pick at least one image"),
                    { icon: "warning" },
                );
                return;
            }
        }
        if (maxImages > 0) entries = entries.slice(0, maxImages);
        if (!entries.length) {
            showToast(
                t(
                    getFolderPath()
                        ? "nodes.batchLoadImages.noFolderImages"
                        : "nodes.batchLoadImages.empty",
                    getFolderPath() ? "No matching images" : "No images selected",
                ),
                { icon: "warning" },
            );
            return;
        }
        try {
            const basePrompt = await app.graphToPrompt();
            const hasMode = Boolean(getWidget(node, "mode"));
            for (let index = 0; index < entries.length; index += 1) {
                const patch = hasMode ? { mode: "single", index } : { index };
                const prompt = patchPromptNodeInputs(basePrompt, node.id, patch);
                if (!prompt) continue;
                await api.queuePrompt(0, prompt);
            }
        } catch (error) {
            console.warn("[WOSAI_BatchLoadImages] queue all failed", error);
        }
    });

    const origListCallback = listWidget?.callback;
    if (listWidget) {
        listWidget.callback = function (value) {
            const result = origListCallback?.call(this, value);
            void refreshSource();
            return result;
        };
    }
    if (picturesWidget) {
        const origPicturesCallback = picturesWidget.callback;
        picturesWidget.callback = function (value) {
            const result = origPicturesCallback?.call(this, value);
            repaintStates();
            return result;
        };
    }
    const indexWidget = getWidget(node, "index");
    if (indexWidget) {
        const origIndexCallback = indexWidget.callback;
        indexWidget.callback = function (value) {
            const result = origIndexCallback?.call(this, value);
            repaintStates();
            return result;
        };
    }
    const modeWidget = getWidget(node, "mode");
    if (modeWidget) {
        const origModeCallback = modeWidget.callback;
        modeWidget.callback = function (value) {
            const result = origModeCallback?.call(this, value);
            repaintStates();
            return result;
        };
    }
    for (const name of ["folder_path", "source", "scan_subfolders", "image_filter", "sort"]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const original = widget.callback;
        widget.callback = function (value) {
            const result = original?.call(this, value);
            resetPickedAndRefresh();
            return result;
        };
    }

    const cleanup = () => {
        if (folderTimer) clearTimeout(folderTimer);
        folderTimer = null;
        folderRequest += 1;
        closeBrowse();
    };

    root.append(toolbar, info, drop, grid);
    addSizedDOMWidget(node, "wosai_batch_load_images_ui", "customwidget", root, {
        height: 400,
        getMinHeight: () => 240,
        getMaxHeight: () => 560,
    });
    void refreshSource();
    return { redraw, refreshSource, cleanup, root };
}

app.registerExtension({
    name: "WOSAI.BatchLoadImages",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        applyNodeDefTranslation(nodeData);
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            this._wosaiBatchLoadImagesUI = createBatchLoadImagesUI(this);
            this.setSize?.([Math.max(440, this.size?.[0] || 0), Math.max(460, this.size?.[1] || 0)]);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiBatchLoadImagesUI?.refreshSource?.();
            return result;
        };
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wosaiBatchLoadImagesUI?.cleanup?.();
            delete this._wosaiBatchLoadImagesUI;
            return origRemoved?.apply(this, arguments);
        };
    },
});
