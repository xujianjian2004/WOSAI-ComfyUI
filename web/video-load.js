import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { applyNodeDefTranslation, t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles, hideSerializableWidget } from "./shared/dom-widget.js";
import { showToast } from "./shared/toast.js";
import { clampInteger, VIDEO_UPLOAD_SUBFOLDER } from "./shared/ai-tools-core.js";

const NODE_TYPE = "WOSAI_LoadVideoUpload";
const VIDEO_ACCEPT = ".mp4,.mov,.webm,.mkv,.avi,.m4v,.gif,video/*";

function getWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function getNumber(node, name, fallback = 0) {
    const value = Number(getWidget(node, name)?.value);
    return Number.isFinite(value) ? value : fallback;
}

function setWidgetValue(node, name, value, { notify = true } = {}) {
    const widget = getWidget(node, name);
    if (!widget) return;
    widget.value = value;
    if (notify) widget.callback?.(value);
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

async function uploadVideo(file) {
    const body = new FormData();
    body.append("image", file, file.name);
    body.append("type", "input");
    body.append("subfolder", VIDEO_UPLOAD_SUBFOLDER);
    const response = await api.fetchApi("/upload/image", { method: "POST", body });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    const name = json?.name;
    if (!name) return "";
    return json?.subfolder ? `${json.subfolder}/${name}` : name;
}

function pickVideoFile() {
    return new Promise((resolve) => {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = VIDEO_ACCEPT;
        input.style.display = "none";
        document.body.appendChild(input);
        const finish = () => {
            const file = input.files?.[0] || null;
            input.remove();
            resolve(file);
        };
        input.addEventListener("change", finish, { once: true });
        input.addEventListener("cancel", finish, { once: true });
        input.click();
    });
}

function createButton(labelKey, fallback, extraClass = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `wosai-ai-btn${extraClass ? ` ${extraClass}` : ""}`;
    button.textContent = t(labelKey, fallback);
    return button;
}

function createVideoLoadUI(node) {
    ensureWosaiStyles([
        ["wosai-ai-tools-css", new URL("./styles/ai-tools.css?v=1", import.meta.url).href],
    ]);
    const videoWidget = getWidget(node, "video");
    const previewFpsWidget = getWidget(node, "preview_fps");
    hideSerializableWidget(previewFpsWidget);

    const root = document.createElement("div");
    root.className = "wosai-ai-panel";

    const drop = document.createElement("div");
    drop.className = "wosai-ai-drop";
    drop.textContent = t("nodes.videoLoad.dropHint", "Drop video here or click to upload");

    const videoWrap = document.createElement("div");
    videoWrap.className = "wosai-ai-video-wrap";
    const video = document.createElement("video");
    video.className = "wosai-ai-video";
    video.controls = false;
    video.preload = "metadata";
    video.playsInline = true;
    videoWrap.appendChild(video);

    const controls = document.createElement("div");
    controls.className = "wosai-ai-video-controls";
    const playBtn = createButton("nodes.videoLoad.playPause", "Play / Pause", "wosai-ai-play");
    const seek = document.createElement("input");
    seek.type = "range";
    seek.className = "wosai-ai-seek";
    seek.min = "0";
    seek.max = "0";
    seek.step = "1";
    seek.value = "0";
    const frameLabel = document.createElement("span");
    frameLabel.className = "wosai-ai-frame";
    controls.append(playBtn, seek, frameLabel);

    const rangeBar = document.createElement("div");
    rangeBar.className = "wosai-ai-toolbar";
    const startBtn = createButton("nodes.videoLoad.setStart", "Set Start");
    const endBtn = createButton("nodes.videoLoad.setEnd", "Set End");
    const resetBtn = createButton("nodes.videoLoad.resetRange", "Reset Range");
    rangeBar.append(startBtn, endBtn, resetBtn);

    const fileLine = document.createElement("div");
    fileLine.className = "wosai-ai-info";
    const metaLine = document.createElement("div");
    metaLine.className = "wosai-ai-info";
    const rangeLine = document.createElement("div");
    rangeLine.className = "wosai-ai-info";

    let meta = null;
    let metaRequest = 0;
    let currentSrc = "";

    const sourceFps = () => {
        const probed = Number(meta?.fps);
        if (Number.isFinite(probed) && probed > 0) return probed;
        const fallback = Number(previewFpsWidget?.value);
        return Number.isFinite(fallback) && fallback > 0 ? fallback : 24;
    };

    const displayFps = () => {
        const forceRate = getNumber(node, "force_rate", 0);
        if (forceRate > 0) return forceRate;
        return sourceFps();
    };

    const totalFrames = () => {
        const probed = Number(meta?.frame_count);
        const duration = Number(video.duration);
        const fps = sourceFps();
        const metaFrames =
            Number.isFinite(probed) && probed > 0
                ? probed
                : Number.isFinite(duration) && duration > 0
                  ? Math.round(duration * fps)
                  : 0;
        const ratio = displayFps() / fps;
        return Math.max(0, Math.round(metaFrames * ratio));
    };

    const rangeInfo = () => {
        const total = totalFrames();
        const start = clampInteger(getNumber(node, "skip_first_frames", 0), 0, Math.max(0, total));
        const cap = Math.max(0, Math.floor(getNumber(node, "frame_load_cap", 0)));
        const end = cap > 0 ? Math.min(total, start + cap) : total;
        return { start, end, total, loaded: Math.max(0, end - start) };
    };

    const outputSize = () => {
        const sourceWidth = Number(meta?.width) || Number(video.videoWidth) || 0;
        const sourceHeight = Number(meta?.height) || Number(video.videoHeight) || 0;
        const customWidth = Math.max(0, Math.floor(getNumber(node, "custom_width", 0)));
        const customHeight = Math.max(0, Math.floor(getNumber(node, "custom_height", 0)));
        if (!sourceWidth || !sourceHeight) return { width: 0, height: 0 };
        if (customWidth > 0 && customHeight > 0) {
            return { width: customWidth, height: customHeight };
        }
        if (customWidth > 0) {
            return { width: customWidth, height: Math.max(1, Math.round(sourceHeight * (customWidth / sourceWidth))) };
        }
        if (customHeight > 0) {
            return { width: Math.max(1, Math.round(sourceWidth * (customHeight / sourceHeight))), height: customHeight };
        }
        return { width: sourceWidth, height: sourceHeight };
    };

    const updateUI = () => {
        const filename = videoWidget?.value || "";
        fileLine.textContent = filename
            ? `${t("nodes.videoLoad.file", "File")}: ${filename}`
            : t("nodes.videoLoad.empty", "No video selected");
        const fps = sourceFps();
        const effectiveFps = displayFps();
        const size = outputSize();
        metaLine.textContent = `${t("nodes.videoLoad.output", "Output")}: ${size.width}x${size.height} | ${t("nodes.videoLoad.fps", "FPS")}: ${effectiveFps.toFixed(2)}`;
        const { start, end, total, loaded } = rangeInfo();
        rangeLine.textContent = `${t("nodes.videoLoad.range", "Range")}: ${start}-${end} / ${total} | ${t("nodes.videoLoad.frames", "Frames")}: ${loaded} (${fps.toFixed(2)} fps)`;
        seek.max = String(Math.max(1, total));
        const currentFrame = clampInteger(Math.floor((video.currentTime || 0) * effectiveFps), 0, Math.max(0, total));
        if (document.activeElement !== seek) seek.value = String(currentFrame);
        frameLabel.textContent = `${currentFrame} / ${total}`;

        const src = filename ? viewUrl(filename) : "";
        if (src !== currentSrc) {
            currentSrc = src;
            video.pause();
            if (src) {
                video.src = src;
                video.load();
            } else {
                video.removeAttribute("src");
                video.load();
            }
        }
    };

    const loadMetadata = async () => {
        const filename = videoWidget?.value || "";
        meta = null;
        const request = ++metaRequest;
        updateUI();
        if (!filename) return;
        try {
            const response = await api.fetchApi(
                `/wosai/video_metadata?filename=${encodeURIComponent(filename)}`,
            );
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const json = await response.json();
            if (request !== metaRequest) return;
            meta = json && typeof json === "object" ? json : null;
        } catch (error) {
            if (request !== metaRequest) return;
            console.warn("[WOSAI_LoadVideoUpload] metadata unavailable", error);
            meta = null;
        }
        updateUI();
    };

    const refresh = () => updateUI();

    const uploadFiles = async (files) => {
        const file = Array.from(files || []).find((item) => item && String(item.name || "").trim());
        if (!file) return;
        drop.textContent = t("nodes.videoLoad.uploading", "Uploading...");
        try {
            const name = await uploadVideo(file);
            if (!name) return;
            if (videoWidget) {
                const values = videoWidget.options?.values;
                if (Array.isArray(values) && !values.includes(name)) values.push(name);
                videoWidget.value = name;
                app.graph?.setDirtyCanvas?.(true, false);
            }
            await loadMetadata();
        } catch (error) {
            console.warn("[WOSAI_LoadVideoUpload] upload failed", error);
            showToast(t("nodes.videoLoad.uploadFailed", "Video upload failed"), { icon: "warning" });
        } finally {
            drop.textContent = t("nodes.videoLoad.dropHint", "Drop video here or click to upload");
        }
    };

    drop.addEventListener("click", async () => {
        const file = await pickVideoFile();
        if (file) await uploadFiles([file]);
    });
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
        await uploadFiles(Array.from(event.dataTransfer?.files || []));
    });

    playBtn.addEventListener("click", async () => {
        if (!video.src) return;
        if (video.paused) {
            try {
                await video.play();
            } catch (error) {
                console.warn("[WOSAI_LoadVideoUpload] play failed", error);
            }
        } else {
            video.pause();
        }
    });
    seek.addEventListener("input", () => {
        if (!video.src) return;
        const fps = displayFps();
        const target = Number(seek.value) / fps;
        if (Number.isFinite(target)) video.currentTime = Math.max(0, target);
    });
    video.addEventListener("timeupdate", () => {
        if (document.activeElement === seek) return;
        const total = totalFrames();
        const fps = displayFps();
        const current = clampInteger(Math.floor((video.currentTime || 0) * fps), 0, Math.max(0, total));
        seek.value = String(current);
        frameLabel.textContent = `${current} / ${total}`;
    });
    video.addEventListener("loadedmetadata", () => updateUI());

    startBtn.addEventListener("click", () => {
        const fps = displayFps();
        const { total } = rangeInfo();
        setWidgetValue(
            node,
            "skip_first_frames",
            clampInteger(Math.floor((video.currentTime || 0) * fps), 0, Math.max(0, total)),
        );
        refresh();
    });
    endBtn.addEventListener("click", () => {
        const fps = displayFps();
        const { start, total } = rangeInfo();
        const current = clampInteger(Math.floor((video.currentTime || 0) * fps), 0, Math.max(0, total));
        setWidgetValue(node, "frame_load_cap", Math.max(0, current - start));
        refresh();
    });
    resetBtn.addEventListener("click", () => {
        setWidgetValue(node, "skip_first_frames", 0);
        setWidgetValue(node, "frame_load_cap", 0);
        refresh();
    });

    for (const name of [
        "video",
        "force_rate",
        "custom_width",
        "custom_height",
        "frame_load_cap",
        "skip_first_frames",
        "select_every_nth",
        "preview_fps",
    ]) {
        const widget = getWidget(node, name);
        if (!widget) continue;
        const original = widget.callback;
        widget.callback = function (value) {
            const result = original?.call(this, value);
            if (name === "video") {
                loadMetadata();
            } else {
                refresh();
            }
            return result;
        };
    }

    const cleanup = () => {
        video.pause();
        video.removeAttribute("src");
        video.load();
        currentSrc = "";
    };

    root.append(drop, videoWrap, controls, rangeBar, fileLine, metaLine, rangeLine);
    addSizedDOMWidget(node, "wosai_video_load_ui", "customwidget", root, {
        height: 430,
        getMinHeight: () => 300,
        getMaxHeight: () => 560,
    });
    loadMetadata();
    return { refresh, cleanup, root };
}

app.registerExtension({
    name: "WOSAI.LoadVideoUpload",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        applyNodeDefTranslation(nodeData);
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            if (!this._wosaiVideoLoadUI) {
                this._wosaiVideoLoadUI = createVideoLoadUI(this);
            }
            this.setSize?.([Math.max(440, this.size?.[0] || 0), Math.max(560, this.size?.[1] || 0)]);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiVideoLoadUI?.refresh?.();
            return result;
        };
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wosaiVideoLoadUI?.cleanup?.();
            delete this._wosaiVideoLoadUI;
            return origRemoved?.apply(this, arguments);
        };
    },
});
