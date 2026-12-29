import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles } from "./shared/dom-widget.js";
import { isVideoFile, safeVideoRelative } from "./shared/text-video-core.js";

const NODE_TYPE = "WOSAI_VideoUpload";

function findWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

function setupVideoWidget(node) {
    ensureWosaiStyles([
        ["wosai-video-css", new URL("./styles/video-upload.css?v=1", import.meta.url).href],
    ]);

    const input = document.createElement("input");
    input.type = "file";
    input.accept = "video/*";
    input.hidden = true;
    document.body.appendChild(input);

    const root = document.createElement("div");
    root.className = "wosai-video";
    const drop = document.createElement("button");
    drop.type = "button";
    drop.className = "wosai-video-drop";
    drop.textContent = t("nodes.videoUpload.select", "Select / Drop Video");
    const status = document.createElement("div");
    status.className = "wosai-video-status";
    root.append(drop, status);

    const currentName = () => findWidget(node, "video")?.value || "";
    status.textContent = currentName();

    const upload = async (files) => {
        const file = Array.from(files || []).find((candidate) => isVideoFile(candidate.name));
        if (!file) {
            status.textContent = t("nodes.videoUpload.unsupported", "Unsupported video format");
            return;
        }
        status.textContent = t("nodes.videoUpload.uploading", "Uploading...");
        const form = new FormData();
        form.append("video", file, file.name);
        try {
            const response = await api.fetchApi("/wosai/video_upload", { method: "POST", body: form });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                status.textContent = data.error || t("nodes.videoUpload.failed", "Upload failed");
                return;
            }
            const relative = safeVideoRelative(data.path);
            if (!relative) {
                status.textContent = t("nodes.videoUpload.failed", "Upload failed");
                return;
            }
            const widget = findWidget(node, "video");
            if (widget) {
                const values = Array.isArray(widget.options?.values) ? widget.options.values : [];
                if (!values.includes(relative)) values.push(relative);
                if (widget.options) widget.options.values = values;
                widget.value = relative;
            }
            status.textContent = relative;
            app.graph?.setDirtyCanvas?.(true, true);
        } catch (error) {
            console.error("[WOSAI] video upload failed", error);
            status.textContent = t("nodes.videoUpload.failed", "Upload failed");
        }
    };

    drop.addEventListener("click", () => input.click());
    input.addEventListener("change", () => {
        upload(input.files);
        input.value = "";
    });
    root.addEventListener("dragover", (event) => {
        event.preventDefault();
        event.stopPropagation();
        root.classList.add("is-over");
    });
    root.addEventListener("dragleave", (event) => {
        event.preventDefault();
        event.stopPropagation();
        root.classList.remove("is-over");
    });
    root.addEventListener("drop", (event) => {
        event.preventDefault();
        event.stopPropagation();
        root.classList.remove("is-over");
        upload(event.dataTransfer?.files);
    });

    addSizedDOMWidget(node, "wosai_video_ui", "div", root, {
        height: 88,
        getMinHeight: () => 64,
        getMaxHeight: () => 140,
    });

    node._wosaiVideo = {
        syncFromWidget: () => {
            status.textContent = currentName();
        },
        cleanup: () => input.remove(),
    };
}

app.registerExtension({
    name: "WOSAI.VideoUpload",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            setupVideoWidget(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiVideo?.syncFromWidget();
            return result;
        };
        const origRemoved = nodeType.prototype.onRemoved;
        nodeType.prototype.onRemoved = function () {
            this._wosaiVideo?.cleanup();
            return origRemoved?.apply(this, arguments);
        };
    },
});
