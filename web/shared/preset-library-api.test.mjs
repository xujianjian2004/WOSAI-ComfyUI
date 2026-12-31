import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mergeImportedLibraryPresets, selectedLibraryIds } from "./preset-library-api.js";

test("library requests do not fall back to bare fetch", () => {
    const source = readFileSync(new URL("./preset-library-api.js", import.meta.url), "utf8");
    assert.doesNotMatch(source, /return fetch\(/);
    assert.match(source, /api\.fetchApi\(LIBRARY_ENDPOINT/);
});

test("selectedLibraryIds prefers saved ids and falls back to old name pairs", () => {
    const library = {
        categories: [{
            id: "cat",
            label: "通用",
            presets: [
                { id: "p1", label: "A" },
                { id: "p2", label: "B" },
            ],
        }],
    };
    assert.deepEqual(
        [...selectedLibraryIds(library, [{ category: "忽略", label: "忽略", library_id: "p2" }])],
        ["p2"],
    );
    assert.deepEqual(
        [...selectedLibraryIds(library, [{ category: "通用", label: "A" }])],
        ["p1"],
    );
    assert.deepEqual([...selectedLibraryIds(library, [])], []);
});

test("mergeImportedLibraryPresets groups by category and skips exact duplicates", () => {
    const library = { categories: [] };
    mergeImportedLibraryPresets(library, [
        { category: "人像", label: "P1", prompt_cn: "中文", prompt_en: "EN" },
        { category: "人像", label: "P1", prompt_cn: "中文", prompt_en: "EN" },
        { category: "人像", label: "P2", prompt_cn: "", prompt_en: "" },
        { category: "", label: "  ", prompt_cn: "ignored" },
        { category: "", label: "P3", prompt_cn: "未分类项" },
    ]);
    assert.equal(library.categories.length, 2, "空标签预设不得入库，但空分类有合法标签时仍应入库");
    assert.equal(library.categories[0].label, "人像");
    assert.equal(library.categories[0].presets.length, 2, "完全重复的预设只保留一份");
    assert.equal(library.categories[1].label, "未分类");
    assert.equal(library.categories[1].presets.length, 1);

    // 同名但提示词不同的预设应保留（用户可能只是改了提示词）
    mergeImportedLibraryPresets(library, [
        { category: "人像", label: "P1", prompt_cn: "新版", prompt_en: "EN" },
    ]);
    assert.equal(library.categories[0].presets.length, 3);
});
