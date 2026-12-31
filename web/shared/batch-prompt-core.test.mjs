import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
    MAX_PROMPTS,
    MAX_PROMPT_LENGTH,
    SCOPE_CURRENT_LINE,
    SCOPE_FULL_WORKFLOW,
    buildBackendIndexMap,
    collectLinkedSourceIds,
    deepClone,
    extractPromptId,
    getPromptNodeEntry,
    isComfyLinkTuple,
    normalizeBatchSettings,
    normalizeMaxTasks,
    normalizeScope,
    parsePromptText,
    parseStoredPrompts,
    prunePromptToConnectedLine,
    sanitizeCardItems,
    sanitizePromptItems,
    serializePromptItems,
    shuffleArray,
    splitTxtByLines,
} from "./batch-prompt-core.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative) => readFile(path.join(ROOT, relative), "utf8");

test("parsePromptText handles lines, numbering, bullets, separators and JSON", () => {
    assert.deepEqual(parsePromptText("a\nb\n\n c ").items, ["a", "b", "c"]);
    assert.deepEqual(parsePromptText("- a\n- b\n* c\n• d").items, ["a", "b", "c", "d"]);
    assert.deepEqual(
        parsePromptText("1. one\n2) two\n3、three\n一、yi\n二）er").items,
        ["one", "two", "three", "yi", "er"],
    );
    assert.deepEqual(parsePromptText("a\n---\nb\n---\nc").items, ["a", "b", "c"]);
    assert.deepEqual(parsePromptText("1. a\n---\n2. b").items, ["1. a", "2. b"]);
    assert.deepEqual(parsePromptText('["a", " b ", ""]').items, ["a", "b"]);
    assert.deepEqual(
        parsePromptText('[{"prompt":"p"},{"text":"t"},{"content":"c"},{"x":1}]').items,
        ["p", "t", "c"],
    );
    assert.deepEqual(parsePromptText('{"prompts":["x","y"]}').items, ["x", "y"]);
    assert.deepEqual(parsePromptText('{"items":"single"}').items, ["single"]);
    assert.deepEqual(parsePromptText("[1, 2, null]").items, ["1", "2"]);
    assert.deepEqual(parsePromptText("```json\n[\"j1\",\"j2\"]\n```").items, ["j1", "j2"]);
    assert.deepEqual(parsePromptText("   ").items, []);
});

test("prompt limits and card slots", () => {
    const many = Array.from({ length: MAX_PROMPTS + 5 }, (_, index) => `p${index}`);
    const capped = sanitizePromptItems(many);
    assert.equal(capped.items.length, MAX_PROMPTS);
    assert.equal(capped.itemsTruncated, true);
    const long = sanitizePromptItems(["x".repeat(MAX_PROMPT_LENGTH + 10)]);
    assert.equal(long.items[0].length, MAX_PROMPT_LENGTH);
    assert.equal(long.textTruncated, true);
    const parsed = parsePromptText(many.join("\n"));
    assert.equal(parsed.itemsTruncated, true);

    // 卡片保留空位，不丢空卡片
    assert.deepEqual(parseStoredPrompts('["a","","b"]'), ["a", "", "b"]);
    assert.equal(serializePromptItems(["a", "", "b"]), '["a","","b"]');
    assert.deepEqual(sanitizeCardItems(["", "a"]).items, ["", "a"]);
    assert.deepEqual(parseStoredPrompts("bad"), []);
    assert.deepEqual(parseStoredPrompts('{"a":1}'), []);

    const map = buildBackendIndexMap(["", "a", " ", "b"]);
    assert.equal(map.get(0), undefined);
    assert.equal(map.get(1), 0);
    assert.equal(map.get(2), undefined);
    assert.equal(map.get(3), 1);
});

test("settings normalization keeps English ids and legacy aliases", () => {
    const defaults = normalizeBatchSettings({}, false);
    assert.deepEqual(defaults, {
        intervalSeconds: 0,
        startNumber: 1,
        random: false,
        scope: SCOPE_CURRENT_LINE,
        connected: false,
    });
    const full = normalizeBatchSettings(
        {
            interval_seconds: "2.5",
            start_number: "3",
            random_order: "True",
            execution_scope: SCOPE_FULL_WORKFLOW,
        },
        true,
    );
    assert.equal(full.intervalSeconds, 2.5);
    assert.equal(full.startNumber, 3);
    assert.equal(full.random, true);
    assert.equal(full.scope, SCOPE_FULL_WORKFLOW);
    assert.equal(full.connected, true);

    const sanitized = normalizeBatchSettings({
        interval_seconds: -9,
        start_number: 0,
        random_order: "false",
        execution_scope: "bad",
    });
    assert.equal(sanitized.intervalSeconds, 0);
    assert.equal(sanitized.startNumber, 1);
    assert.equal(sanitized.random, false);
    assert.equal(sanitized.scope, SCOPE_CURRENT_LINE);
    assert.equal(
        normalizeScope("\u6267\u884c\u6574\u4e2a\u5de5\u4f5c\u6d41"),
        SCOPE_FULL_WORKFLOW,
    );
    assert.equal(normalizeScope("\u53ea\u6267\u884c\u5f53\u524d\u7ebf"), SCOPE_CURRENT_LINE);
    assert.equal(normalizeMaxTasks("0"), 1);
    assert.equal(normalizeMaxTasks("99999"), 10000);
    assert.equal(normalizeMaxTasks("bad"), 100);
    assert.equal(normalizeMaxTasks("bad", 7), 7);
});

test("txt splitting and shuffle helpers", () => {
    assert.deepEqual(splitTxtByLines(" a\r\n\r\nb \nc"), ["a", "b", "c"]);
    const source = [1, 2, 3, 4];
    const shuffled = shuffleArray(source, () => 0.5);
    assert.deepEqual(source, [1, 2, 3, 4]);
    assert.equal(shuffled.length, 4);
    assert.deepEqual([...shuffled].sort(), [1, 2, 3, 4]);
});

test("connected-line pruning keeps node, descendants and their ancestors", () => {
    const prompt = {
        output: {
            1: { inputs: { text: ["2", 0] } },
            2: { inputs: { prompt: "hi" } },
            3: { inputs: {} },
            4: { inputs: { image: ["1", 0] } },
            5: { inputs: { text: ["6", 0] } },
            6: { inputs: {} },
        },
    };
    const node = { id: 1 };
    const pruned = prunePromptToConnectedLine(deepClone(prompt), node, {
        scope: SCOPE_CURRENT_LINE,
    });
    assert.deepEqual(Object.keys(pruned.output).sort(), ["1", "2", "4"]);
    assert.equal(pruned.output["5"], undefined);
    assert.equal(prompt.output["5"].inputs.text[0], "6");

    const full = deepClone(prompt);
    prunePromptToConnectedLine(full, node, { scope: SCOPE_FULL_WORKFLOW });
    assert.equal(Object.keys(full.output).length, 6);

    // 无节点输出或异常数据时保持原样
    const untouched = deepClone(prompt);
    prunePromptToConnectedLine(untouched, { id: 99 }, { scope: SCOPE_CURRENT_LINE });
    assert.equal(Object.keys(untouched.output).length, 6);
    const broken = { output: { 1: { inputs: { bad: ["x"] } } } };
    assert.doesNotThrow(() => prunePromptToConnectedLine(broken, node, {
        scope: SCOPE_CURRENT_LINE,
    }));
});

test("link helpers and response extraction", () => {
    const output = { 2: {}, 3: {} };
    assert.equal(isComfyLinkTuple(["2", 0], output), true);
    assert.equal(isComfyLinkTuple([2, 0], output), true);
    assert.equal(isComfyLinkTuple([9, 0], output), false);
    assert.equal(isComfyLinkTuple(["2"], output), false);
    const ids = collectLinkedSourceIds({ a: [2, 0], b: { c: [3, 1], d: [0, 2] } }, output);
    assert.deepEqual([...ids].sort(), ["2", "3"]);
    assert.equal(extractPromptId({ prompt_id: "p1" }), "p1");
    assert.equal(extractPromptId({ promptId: "p2" }), "p2");
    assert.equal(extractPromptId({ data: { prompt_id: "p3" } }), "p3");
    assert.equal(extractPromptId(null), null);
    assert.equal(getPromptNodeEntry({ output: { 7: {} } }, 7) instanceof Object, true);
    assert.equal(getPromptNodeEntry({ output: { 7: {} } }, 8), null);
});

test("batch prompt extension follows WOSAI frontend rules", async () => {
    const source = await read("web/batch-prompt.js");
    assert.match(source, /from "\.\/shared\/batch-prompt-core\.js"/);
    assert.match(source, /api\.queuePrompt\(0, prompt\)/);
    assert.match(source, /api\.fetchApi\("\/queue"/);
    assert.match(source, /prunePromptToConnectedLine/);
    assert.match(source, /NODE_TYPE_PROMPT = "WOSAI_BatchPrompt"/);
    assert.match(source, /NODE_TYPE_SETTINGS = "WOSAI_BatchEnhancedSettings"/);
    assert.match(source, /buildBackendIndexMap/);
    assert.match(source, /ResizeObserver/);
    assert.doesNotMatch(source, /window\.confirm\(/);
    assert.doesNotMatch(source, /\balert\(/);
    assert.doesNotMatch(source, /\bconfirm\(/);
    assert.doesNotMatch(source, /\bfetch\(/);
    assert.doesNotMatch(source, /console\.log\(/);

    for (const lang of ["zh", "en"]) {
        const nodes = JSON.parse(await read(`web/locales/${lang}/nodes.json`));
        for (const key of [
            "runBatch", "runSingle", "addCard", "importToggle", "txtSplitImport",
            "txtFolderImport", "clear", "stop", "confirmExceeded", "importedTruncated",
        ]) {
            assert.equal(typeof nodes.batchPrompt?.[key], "string", `${lang} 缺少 batchPrompt.${key}`);
        }
        for (const key of [
            "intervalLabel", "startLabel", "randomLabel", "scopeLabel",
            "scopeCurrentLine", "scopeFullWorkflow",
        ]) {
            assert.equal(typeof nodes.batchSettings?.[key], "string", `${lang} 缺少 batchSettings.${key}`);
        }
        const defs = JSON.parse(await read(`web/locales/${lang}/nodeDefs.json`));
        for (const nodeName of ["WOSAI_BatchPrompt", "WOSAI_BatchEnhancedSettings"]) {
            assert.ok(defs[nodeName], `${lang} nodeDefs 缺少 ${nodeName}`);
            assert.equal(typeof defs[nodeName].display_name, "string");
            assert.equal(typeof defs[nodeName].description, "string");
        }
        const promptDef = defs.WOSAI_BatchPrompt;
        assert.deepEqual(Object.keys(promptDef.inputs).sort(), [
            "enhanced_settings", "index", "max_tasks", "prompts", "prompts_json",
        ]);
        assert.deepEqual(Object.keys(promptDef.outputs).sort(), ["index_label", "prompt"]);
        const settingsDef = defs.WOSAI_BatchEnhancedSettings;
        assert.deepEqual(Object.keys(settingsDef.inputs).sort(), [
            "execution_scope", "interval_seconds", "random_order", "start_number",
        ]);
        assert.deepEqual(Object.keys(settingsDef.outputs), ["settings"]);
    }

    const ui = JSON.parse(await read("extension.json"));
    assert.ok(ui.js.some((entry) => entry.startsWith("web/batch-prompt.js?v=")));
    assert.ok(ui.css.some((entry) => entry.startsWith("web/styles/batch-prompt.css?v=")));
    const jsVersion = ui.js.find((entry) => entry.startsWith("web/batch-prompt.js?v=")).split("?v=")[1];
    const cssVersion = ui.css
        .find((entry) => entry.startsWith("web/styles/batch-prompt.css?v=")).split("?v=")[1];
    assert.match(source, new RegExp(`batch-prompt\\.css\\?v=${cssVersion}`));
    assert.match(jsVersion, /^\d+$/);

    const python = await read("nodes/batch_prompt.py");
    assert.match(python, /"WOSAI_BatchPrompt": WOSAI_BatchPrompt/);
    assert.match(python, /RETURN_TYPES = \("STRING", "STRING"\)/);
    assert.match(python, /RETURN_NAMES = \("prompt", "index_label"\)/);
    const settingsPython = await read("nodes/batch_enhanced_settings.py");
    assert.match(settingsPython, /"WOSAI_BatchEnhancedSettings": WOSAI_BatchEnhancedSettings/);
    assert.match(settingsPython, /RETURN_TYPES = \(SETTINGS_TYPE,\)/);
});
