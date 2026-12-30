/**
 * Pure helpers for WOSAI SeedVault, OmniSlider 2D, and directional reroute.
 * No DOM or ComfyUI globals so contracts stay unit testable.
 */

export const DIRECTIONS = Object.freeze(["LEFT", "RIGHT", "UP", "DOWN"]);
export const DIRECTION_PRESETS = Object.freeze([
    { input: "LEFT", output: "RIGHT", label: "→" },
    { input: "RIGHT", output: "LEFT", label: "←" },
    { input: "LEFT", output: "UP", label: "↥" },
    { input: "LEFT", output: "DOWN", label: "↧" },
    { input: "UP", output: "RIGHT", label: "⤵" },
    { input: "DOWN", output: "RIGHT", label: "⤴" },
    { input: "RIGHT", output: "UP", label: "⤒" },
    { input: "RIGHT", output: "DOWN", label: "⤓" },
    { input: "UP", output: "LEFT", label: "↰" },
    { input: "DOWN", output: "LEFT", label: "↱" },
    { input: "UP", output: "DOWN", label: "↓" },
    { input: "DOWN", output: "UP", label: "↑" },
]);

export const MAX_SEED = 4294967295;

function seedBound(value, fallback) {
    if (value === null || value === undefined || value === "") return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    return Math.min(Math.max(0, Math.floor(number)), MAX_SEED);
}

export function normalizeSeedBounds(min, max) {
    // Match wosai_core.seed_vault.normalize_bounds: an absent min defaults to
    // 0 and an absent/invalid max defaults to MAX_SEED (not 0).
    const low = seedBound(min, 0);
    let high = seedBound(max, MAX_SEED);
    if (high < low) high = low;
    return { low, high };
}

export function clampSeed(value, low, high) {
    const seed = Math.floor(Number(value) || 0);
    return Math.min(Math.max(seed, low), high);
}

export function randomSeed(low, high, exclude = null) {
    const { low: min, high: max } = normalizeSeedBounds(low, high);
    if (min === max) return min;
    let picked = min + Math.floor(Math.random() * (max - min + 1));
    if (picked === exclude) picked = picked < max ? picked + 1 : picked - 1;
    return picked;
}

export function stepSeed(value, low, high, delta) {
    const { low: min, high: max } = normalizeSeedBounds(low, high);
    const current = clampSeed(value, min, max);
    const next = current + delta;
    if (next < min) return max;
    if (next > max) return min;
    return next;
}

export function pushSeedHistory(history, seed, limit = 5) {
    const current = clampSeed(seed, 0, MAX_SEED);
    const result = (Array.isArray(history) ? history : [])
        .map((item) => Number(item))
        .filter((item) => Number.isFinite(item))
        .filter((item) => item !== current);
    result.unshift(current);
    return result.slice(0, Math.min(Math.max(1, limit), 5));
}

export function normalizeDirections(input, output) {
    const fallback = { input: "LEFT", output: "RIGHT" };
    const inDir = DIRECTIONS.includes(input) ? input : fallback.input;
    let outDir = DIRECTIONS.includes(output) ? output : fallback.output;
    if (outDir === inDir) {
        outDir = inDir === "RIGHT" ? "LEFT" : "RIGHT";
    }
    return { input: inDir, output: outDir };
}

export function slotGeometry(direction, width, height, sideOffset) {
    const w = Math.max(Number(width) || 0, 1);
    const h = Math.max(Number(height) || 0, 1);
    const mid = sideOffset || 0;
    switch (direction) {
        case "RIGHT": return { x: w, y: mid, dir: "RIGHT" };
        case "UP": return { x: w / 2, y: 0, dir: "UP" };
        case "DOWN": return { x: w / 2, y: h, dir: "DOWN" };
        default: return { x: 0, y: mid, dir: "LEFT" };
    }
}

export function quantizeAxis(value, min, max, step, snap = true) {
    const low = Number(min) || 0;
    let high = Number(max) || 0;
    if (high <= low) high = low + 1;
    const clamped = Math.min(Math.max(Number(value) || 0, low), high);
    const size = Math.max(Number(step) || 0, 0);
    if (!snap || size <= 0) return clamped;
    const snapped = low + Math.round((clamped - low) / size) * size;
    return Math.min(Math.max(snapped, low), high);
}

export function padToAxes(nx, ny, config) {
    const x = quantizeAxis(
        (Number(nx) || 0) * (config.maxX - config.minX) + config.minX,
        config.minX, config.maxX, config.stepX, config.snap,
    );
    const y = quantizeAxis(
        (Number(ny) || 0) * (config.maxY - config.minY) + config.minY,
        config.minY, config.maxY, config.stepY, config.snap,
    );
    return { x, y };
}
