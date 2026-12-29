import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { t } from "./shared/i18n.js";
import { addSizedDOMWidget, ensureWosaiStyles } from "./shared/dom-widget.js";
import {
    clampSeed,
    normalizeSeedBounds,
    pushSeedHistory,
    randomSeed,
    stepSeed,
} from "./shared/p3-core.js";

const NODE_TYPE = "WOSAI_SeedVault";

function findWidget(node, name) {
    return node?.widgets?.find((widget) => widget.name === name);
}

/**
 * ComfyUI auto-attaches a `control_after_generate` widget to INT inputs named
 * `seed` (frontends that ignore the spec flag still do). Its afterQueued hook
 * rewrites the seed after every run, replacing the value SeedVault writes back
 * from `executed` (increment/decrement) or overwriting the random draw. Drop the
 * widget and the linked reference so only the node's own `mode` drives stepping.
 */
function removeHostSeedControl(node) {
    const widgets = node?.widgets;
    if (!Array.isArray(widgets)) return;
    for (let index = widgets.length - 1; index >= 0; index -= 1) {
        const name = String(widgets[index]?.name || "");
        // Prefixed variants (control_prefix) still end with the same suffix.
        if (name.endsWith("control_after_generate")) {
            widgets.splice(index, 1);
        }
    }
    const seedWidget = findWidget(node, "seed");
    if (seedWidget?.linkedWidgets?.length) {
        seedWidget.linkedWidgets = undefined;
    }
}

function setupSeedWidget(node) {
    ensureWosaiStyles([
        ["wosai-p3-css", new URL("./styles/p3-tools.css?v=1", import.meta.url).href],
    ]);
    removeHostSeedControl(node);
    const seedWidget = findWidget(node, "seed");
    const minWidget = findWidget(node, "min");
    const maxWidget = findWidget(node, "max");

    const root = document.createElement("div");
    root.className = "wosai-seed";
    const toolbar = document.createElement("div");
    toolbar.className = "wosai-seed-toolbar";
    const history = document.createElement("div");
    history.className = "wosai-seed-history";

    const makeButton = (key, fallback, action) => {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = t(key, fallback);
        button.addEventListener("click", action);
        return button;
    };

    const applySeed = (value) => {
        const bounds = normalizeSeedBounds(minWidget?.value, maxWidget?.value);
        const seed = clampSeed(value, bounds.low, bounds.high);
        if (seedWidget) seedWidget.value = seed;
        node.properties = node.properties || {};
        node.properties.wosai_seed_history = pushSeedHistory(
            node.properties.wosai_seed_history || [],
            seed,
        );
        render();
        app.graph?.setDirtyCanvas?.(true, false);
    };

    const randomButton = makeButton("nodes.seedVault.random", "Random", () => {
        const bounds = normalizeSeedBounds(minWidget?.value, maxWidget?.value);
        applySeed(randomSeed(bounds.low, bounds.high, seedWidget?.value));
    });
    const prevButton = makeButton("nodes.seedVault.prev", "-1", () => {
        const bounds = normalizeSeedBounds(minWidget?.value, maxWidget?.value);
        applySeed(stepSeed(seedWidget?.value, bounds.low, bounds.high, -1));
    });
    const nextButton = makeButton("nodes.seedVault.next", "+1", () => {
        const bounds = normalizeSeedBounds(minWidget?.value, maxWidget?.value);
        applySeed(stepSeed(seedWidget?.value, bounds.low, bounds.high, 1));
    });
    const queueButton = makeButton("nodes.seedVault.queue", "Queue", () => {
        app.queuePrompt?.(0);
    });
    toolbar.append(randomButton, prevButton, nextButton, queueButton);

    const render = () => {
        history.replaceChildren();
        const seeds = node.properties?.wosai_seed_history || [];
        for (const value of seeds) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "wosai-seed-chip";
            chip.textContent = String(value);
            chip.addEventListener("click", () => applySeed(value));
            history.appendChild(chip);
        }
    };

    root.append(toolbar, history);
    addSizedDOMWidget(node, "wosai_seed_ui", "div", root, {
        height: 88,
        getMinHeight: () => 64,
        getMaxHeight: () => 140,
    });

    node._wosaiSeed = {
        syncFromWidget: () => {
            node.properties = node.properties || {};
            node.properties.wosai_seed_history = pushSeedHistory(
                node.properties.wosai_seed_history || [],
                seedWidget?.value ?? 0,
            );
            render();
        },
        render,
    };
    node._wosaiSeed.syncFromWidget();
}

api.addEventListener("executed", (event) => {
    const message = event?.detail ?? event;
    const node = app.graph?._nodes_by_id?.[message?.node];
    if (!node || node.type !== NODE_TYPE) return;
    const payload = message?.output?.wosai_seed_vault?.[0] || message?.output;
    const seed = payload?.seed ?? payload?.display_seed;
    if (seed == null || !Number.isFinite(Number(seed))) return;
    const modeWidget = findWidget(node, "mode");
    const seedWidget = findWidget(node, "seed");
    if (modeWidget && modeWidget.value !== "manual" && seedWidget) {
        // Write the effective seed back so increment/decrement advance on the next run.
        seedWidget.value = Number(seed);
    }
    node.properties = node.properties || {};
    node.properties.wosai_seed_history = pushSeedHistory(
        node.properties.wosai_seed_history || [],
        Number(seed),
    );
    // Re-render only: syncFromWidget would re-push the (possibly stale) widget
    // value on top of the executed seed, polluting history in manual mode.
    node._wosaiSeed?.render?.();
});

app.registerExtension({
    name: "WOSAI.SeedVault",
    async beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== NODE_TYPE) return;
        const origCreated = nodeType.prototype.onNodeCreated;
        nodeType.prototype.onNodeCreated = function () {
            const result = origCreated?.apply(this, arguments);
            setupSeedWidget(this);
            return result;
        };
        const origConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function () {
            const result = origConfigure?.apply(this, arguments);
            this._wosaiSeed?.syncFromWidget();
            return result;
        };
    },
});
