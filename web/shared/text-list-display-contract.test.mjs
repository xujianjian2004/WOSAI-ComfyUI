import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative) => readFile(path.join(ROOT, relative), "utf8");

test("text list display module is registered and wired to the node lifecycle", async () => {
    const manifest = JSON.parse(await read("extension.json"));
    assert.ok(
        manifest.js.some((entry) => entry.startsWith("web/text-list-display.js?v=")),
        "extension.json 应注册 web/text-list-display.js",
    );
    assert.ok(
        manifest.css.some((entry) => entry.startsWith("web/styles/text-list-display.css?v=")),
        "extension.json 应注册 text-list-display.css",
    );

    const source = await read("web/text-list-display.js");
    assert.match(source, /const NODE_TYPE = "WOSAI_TextListDisplay";/);
    assert.match(source, /applyNodeDefTranslation\(nodeData\);/);
    assert.match(source, /ensureWosaiStyles\(/);
    assert.match(source, /addSizedDOMWidget\(/);
    assert.match(source, /nodeType\.prototype\.onExecuted = function/);
    assert.match(source, /nodeType\.prototype\.onNodeCreated = function/);
    assert.match(source, /nodeType\.prototype\.onConfigure = function/);
    assert.match(source, /nodeType\.prototype\.onRemoved = function/);
    assert.match(source, /offLangChange \?\?= onLangChange\(/);
    assert.match(source, /wosai_text_list/);
    // 外部文本必须走 textContent，禁止 innerHTML
    assert.ok(!/innerHTML/.test(source), "文本内容必须使用 textContent，禁止 innerHTML");
    assert.match(source, /copyText\(/);
    assert.match(source, /nodes\.textDisplay\.copyAll/);
    assert.match(source, /nodes\.textDisplay\.exportTxt/);
    // 大列表分块渲染 + 前端条目上限防御，避免成百上千条撑爆 DOM
    assert.match(source, /const MAX_PAYLOAD_ITEMS = 512;/);
    assert.match(source, /const RENDER_CHUNK = /);
    assert.match(source, /nodes\.textDisplay\.loadMore/);
    assert.match(source, /incoming\.slice\(0, MAX_PAYLOAD_ITEMS\)/);
});

test("text list display i18n keys exist in both languages and are consumed", async () => {
    const source = await read("web/text-list-display.js");
    const used = new Set([...source.matchAll(/t\("(nodes\.textDisplay\.[a-zA-Z0-9]+)"/g)].map((m) => m[1]));
    assert.ok(used.size >= 10, `应至少引用 10 个 nodes.textDisplay 键，实际 ${used.size}`);

    for (const lang of ["zh", "en"]) {
        const nodes = JSON.parse(await read(`web/locales/${lang}/nodes.json`));
        for (const fullKey of used) {
            const key = fullKey.slice("nodes.textDisplay.".length);
            assert.equal(typeof nodes.textDisplay?.[key], "string", `${lang} nodes.json 缺少 textDisplay.${key}`);
        }
        const defs = JSON.parse(await read(`web/locales/${lang}/nodeDefs.json`));
        const def = defs.WOSAI_TextListDisplay;
        assert.ok(def, `${lang} nodeDefs.json 缺少 WOSAI_TextListDisplay`);
        assert.equal(typeof def.display_name, "string");
        assert.equal(typeof def.description, "string");
        for (const port of ["text", "filenames", "auto_split"]) {
            assert.ok(def.inputs?.[port], `${lang} nodeDefs 缺少输入 ${port}`);
        }
        assert.ok(def.outputs?.text, `${lang} nodeDefs 缺少输出 text`);
    }
});

test("text list display backend exposes list semantics and bounded payload", async () => {
    const py = await read("nodes/text_list_display.py");
    assert.match(py, /"WOSAI_TextListDisplay": WOSAI_TextListDisplay/);
    assert.match(py, /INPUT_IS_LIST = True/);
    assert.match(py, /OUTPUT_NODE = True/);
    assert.match(py, /"wosai_text_list": \[payload\]/);
    assert.match(py, /def build_text_items\(/);
    assert.match(py, /_FRAME_HEADER_RE/);
    const css = await read("web/styles/text-list-display.css");
    assert.match(css, /\.wosai-tld-panel/);
    assert.match(css, /white-space: pre-wrap/);
    assert.match(css, /overflow-wrap: anywhere/);
});
