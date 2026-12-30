import { app } from "../../scripts/app.js";
import { t } from "./shared/i18n.js";
import { DIRECTION_PRESETS, normalizeDirections, slotGeometry } from "./shared/p3-core.js";

const NODE_TYPE = "WOSAI_Reroute";

function applyDirections(node, inputDir, outputDir) {
    const directions = normalizeDirections(inputDir, outputDir);
    node.properties = node.properties || {};
    node.properties.wosaiDirIn = directions.input;
    node.properties.wosaiDirOut = directions.output;
    const width = node.size?.[0] || 48;
    const height = node.size?.[1] || 48;
    const inGeo = slotGeometry(directions.input, width, height, height / 2);
    const outGeo = slotGeometry(directions.output, width, height, height / 2);
    if (node.inputs?.[0]) {
        node.inputs[0].dir = inGeo.dir;
        node.inputs[0].pos = [inGeo.x, inGeo.y];
    }
    if (node.outputs?.[0]) {
        node.outputs[0].dir = outGeo.dir;
        node.outputs[0].pos = [outGeo.x, outGeo.y];
    }
    app.graph?.setDirtyCanvas?.(true, true);
}

function upstreamType(node) {
    const visited = new Set();
    let current = node;
    while (current && !visited.has(current.id)) {
        visited.add(current.id);
        const linkId = current.inputs?.[0]?.link;
        if (linkId == null) return null;
        const link = app.graph?.links?.[linkId];
        if (!link) return null;
        const origin = app.graph.getNodeById?.(link.origin_id);
        if (!origin) return null;
        if (origin.type === NODE_TYPE) {
            current = origin;
            continue;
        }
        return origin.outputs?.[link.origin_slot]?.type ?? null;
    }
    return null;
}

function propagateType(node) {
    // Reset to the wildcard when nothing valid is upstream so a disconnected
    // reroute does not stay locked to the previous connection's type.
    const type = upstreamType(node) || "*";
    if (node.inputs?.[0]) node.inputs[0].type = type;
    if (node.outputs?.[0]) node.outputs[0].type = type;
}

app.registerExtension({
    name: "WOSAI.DirectionalReroute",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            this.resizable = false;
            applyDirections(this, "LEFT", "RIGHT");
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            applyDirections(
                this,
                this.properties?.wosaiDirIn || "LEFT",
                this.properties?.wosaiDirOut || "RIGHT",
            );
            propagateType(this);
            return result;
        };
        const origConnectionsChange = nodeType.prototype.onConnectionsChange;
        nodeType.prototype.onConnectionsChange = function () {
            const result = origConnectionsChange?.apply(this, arguments);
            propagateType(this);
            return result;
        };
        const origMenu = nodeType.prototype.getExtraMenuOptions;
        nodeType.prototype.getExtraMenuOptions = function (canvas, args) {
            const options = origMenu?.apply(this, arguments) || [];
            const node = this;
            options.push({
                content: t("nodes.reroute.directions", "Port directions"),
                submenu: DIRECTION_PRESETS.map((preset) => ({
                    content: preset.label,
                    callback: () => applyDirections(node, preset.input, preset.output),
                })),
            });
            return options;
        };
    },
});
