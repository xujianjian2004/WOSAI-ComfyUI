import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative) => readFile(path.join(ROOT, relative), "utf8");

test("batch save module is registered and wired to the node lifecycle", async () => {
    const manifest = JSON.parse(await read("extension.json"));
    assert.ok(
        manifest.js.some((entry) => entry.startsWith("web/batch-save-images.js?v=")),
        "extension.json 应注册 web/batch-save-images.js",
    );
    assert.ok(
        manifest.css.some((entry) => entry.startsWith("web/styles/batch-save.css?v=")),
        "extension.json 应注册 batch-save.css",
    );

    const source = await read("web/batch-save-images.js");
    assert.match(source, /const NODE_TYPE = "WOSAI_BatchSaveImages";/);
    assert.match(source, /applyNodeDefTranslation\(nodeData\);/);
    for (const hidden of ["naming_mode", "save_format", "folder_policy", "conflict_policy"]) {
        assert.ok(source.includes(`"${hidden}"`), `HIDDEN_WIDGETS 应包含 ${hidden}`);
    }
    for (const option of ["keep", "prefix", "suffix", "seq", "stamp", "template"]) {
        assert.ok(source.includes(`value: "${option}"`), `命名方式应包含 ${option}`);
    }
    for (const option of ["fixed", "new_seq", "timestamp"]) {
        assert.ok(source.includes(`value: "${option}"`), `文件夹策略应包含 ${option}`);
    }
    for (const option of ["increment", "overwrite"]) {
        assert.ok(source.includes(`value: "${option}"`), `同名策略应包含 ${option}`);
    }
    assert.match(source, /applyVisibility\(node\);/);
    assert.match(source, /nodeType\.prototype\.onExecuted = function/);
    assert.match(source, /wosai_batch_save/);
    assert.match(source, /__wosaiBatchSaveLastSubfolder/);
    assert.match(source, /nodeType\.prototype\.onNodeRemoved|nodeType\.prototype\.onRemoved = function/);
    assert.ok(!/innerHTML/.test(source), "不允许 innerHTML");
});

test("batch save i18n keys exist in both languages and are consumed", async () => {
    const source = await read("web/batch-save-images.js");
    const used = new Set(
        [...source.matchAll(/(nodes\.batchSave\.[a-zA-Z0-9]+)/g)].map((match) => match[1]),
    );
    assert.ok(used.size >= 20, `应至少引用 20 个 nodes.batchSave 键，实际 ${used.size}`);

    for (const lang of ["zh", "en"]) {
        const nodes = JSON.parse(await read(`web/locales/${lang}/nodes.json`));
        for (const fullKey of used) {
            const key = fullKey.slice("nodes.batchSave.".length);
            assert.equal(
                typeof nodes.batchSave?.[key],
                "string",
                `${lang} nodes.json 缺少 batchSave.${key}`,
            );
        }
        const defs = JSON.parse(await read(`web/locales/${lang}/nodeDefs.json`));
        const def = defs.WOSAI_BatchSaveImages;
        assert.ok(def, `${lang} nodeDefs.json 缺少 WOSAI_BatchSaveImages`);
        for (const port of [
            "images",
            "output_subfolder",
            "naming_mode",
            "filename_prefix",
            "filename_suffix",
            "save_format",
            "quality",
            "folder_policy",
            "filename_template",
            "seq_start",
            "seq_digits",
            "conflict_policy",
            "embed_workflow",
            "filenames",
        ]) {
            assert.ok(def.inputs?.[port], `${lang} nodeDefs 缺少输入 ${port}`);
            assert.equal(typeof def.inputs[port].tooltip, "string");
        }
        for (const port of ["save_dir", "save_count"]) {
            assert.ok(def.outputs?.[port], `${lang} nodeDefs 缺少输出 ${port}`);
            assert.equal(typeof def.outputs[port].name, "string");
            assert.equal(typeof def.outputs[port].tooltip, "string");
        }
        for (const key of [
            "namingSeq",
            "namingStamp",
            "namingTemplate",
            "folderLabel",
            "folderFixed",
            "folderNewSeq",
            "folderTimestamp",
            "conflictLabel",
            "conflictIncrement",
            "conflictOverwrite",
            "savedSummary",
        ]) {
            assert.equal(typeof nodes.batchSave?.[key], "string", `${lang} nodes.json 缺少 batchSave.${key}`);
        }
    }
});

test("batch save backend exposes naming, metadata and summary payload", async () => {
    const py = await read("nodes/batch_save_images.py");
    assert.match(py, /"WOSAI_BatchSaveImages": WOSAI_BatchSaveImages/);
    assert.match(py, /RETURN_TYPES = \("STRING", "INT"\)/);
    assert.match(py, /RETURN_NAMES = \("save_dir", "save_count"\)/);
    assert.match(py, /"result": \(folder, count\)/);
    assert.match(py, /"hidden": \{/);
    assert.match(py, /"prompt": "PROMPT"/);
    assert.match(py, /"extra_pnginfo": "EXTRA_PNGINFO"/);
    assert.match(py, /"wosai_batch_save": \[summary\]/);
    assert.match(py, /PREVIEW_LIMIT/);
    const core = await read("wosai_core/batch_save.py");
    assert.match(core, /def resolve_save_directory\(/);
    assert.match(core, /def build_save_metadata\(/);
    assert.match(core, /from \.save_naming import/);
    assert.match(core, /from \.save_meta import/);
    const naming = await read("wosai_core/save_naming.py");
    assert.match(naming, /def render_template_filename\(/);
    const meta = await read("wosai_core/save_meta.py");
    assert.match(meta, /def embed_metadata\(/);
    assert.match(meta, /def build_metadata\(/);
    for (const format_name of ["png", "jpg", "webp", "gif", "tif"]) {
        assert.ok(meta.includes(`"${format_name}"`), `metadata 应支持 ${format_name}`);
    }
});
