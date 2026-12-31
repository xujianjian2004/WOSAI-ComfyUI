import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
    collectDroppedFiles,
    droppedContainsDirectory,
    droppedFolderName,
    extractDroppedFolderPath,
    getDroppedFilePath,
    isAbsoluteLocalPath,
    normalizeLocalPath,
    parentDirectory,
    parseDroppedPathText,
    pathFromFileUri,
    pathToFolderPath,
} from "./dropped-path.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative) => readFile(path.join(ROOT, relative), "utf8");

test("normalizeLocalPath handles Windows, POSIX, UNC and file URIs", () => {
    assert.equal(normalizeLocalPath("D:\\图片\\album\\"), "D:/图片/album");
    assert.equal(normalizeLocalPath('"D:\\图片\\album"'), "D:/图片/album");
    assert.equal(normalizeLocalPath("D:"), "D:/");
    assert.equal(normalizeLocalPath("D:\\"), "D:/");
    assert.equal(normalizeLocalPath("\\\\server\\share\\folder\\"), "//server/share/folder");
    assert.equal(normalizeLocalPath("file:///D:/a%20b/c/"), "D:/a b/c");
    assert.equal(normalizeLocalPath("file:///home/user/pics/"), "/home/user/pics");
    assert.equal(pathFromFileUri("file:///D:/a%20b/"), "D:/a b/");
    assert.equal(pathFromFileUri("https://example.com/a"), "");
    // 安全与非法输入
    assert.equal(normalizeLocalPath("D:/a/../b"), "");
    assert.equal(normalizeLocalPath("D:/a/\u0000b"), "");
    assert.equal(normalizeLocalPath(""), "");
    assert.equal(normalizeLocalPath("x".repeat(1100)), "");
});

test("absolute detection and directory helpers", () => {
    assert.equal(isAbsoluteLocalPath("D:/photos"), true);
    assert.equal(isAbsoluteLocalPath("//server/share"), true);
    assert.equal(isAbsoluteLocalPath("/home/user"), true);
    assert.equal(isAbsoluteLocalPath("album/sub"), false);
    assert.equal(parentDirectory("D:/图片/a.png"), "D:/图片");
    assert.equal(parentDirectory("D:/a.png"), "D:/");
    assert.equal(parentDirectory("//server/share/a.png"), "//server/share");
    assert.equal(pathToFolderPath("D:/图片/a.png"), "D:/图片");
    assert.equal(pathToFolderPath("D:/图片/album/"), "D:/图片/album");
    assert.equal(pathToFolderPath("D:/a.png"), "D:/");
});

test("parseDroppedPathText reads uri lists and ignores relative text", () => {
    assert.equal(
        parseDroppedPathText("# comment\r\nfile:///D:/图片/a%20b/\r\n"),
        "D:/图片/a b",
    );
    assert.equal(parseDroppedPathText("D:\\photos\\album"), "D:/photos/album");
    assert.equal(parseDroppedPathText("album/sub"), "");
    assert.equal(parseDroppedPathText("https://example.com"), "");
    assert.equal(parseDroppedPathText(""), "");
});

test("getDroppedFilePath supports Electron paths and bridges", () => {
    assert.equal(getDroppedFilePath({ path: "D:/a" }, {}), "D:/a");
    const win = {
        electronAPI: {
            getPathForFile: (file) => (file.name === "ok" ? "D:/ok" : ""),
        },
    };
    assert.equal(getDroppedFilePath({ name: "ok" }, win), "D:/ok");
    assert.equal(getDroppedFilePath({ name: "no" }, win), "");
    const throwWin = {
        electronAPI: {
            getPathForFile: () => {
                throw new Error("unsupported");
            },
        },
    };
    assert.equal(getDroppedFilePath({ name: "x" }, throwWin), "");
});

test("extractDroppedFolderPath prefers uri-list, plain text and Electron files", () => {
    const fromUri = {
        getData: (type) => (type === "text/uri-list" ? "file:///D:/pics/album/" : ""),
        files: [],
    };
    assert.equal(extractDroppedFolderPath(fromUri, {}), "D:/pics/album");

    const fromText = {
        getData: (type) => (type === "text/plain" ? "E:\\images" : ""),
        files: [],
    };
    assert.equal(extractDroppedFolderPath(fromText, {}), "E:/images");

    const fromElectron = {
        getData: () => "",
        files: [{ name: "drop.png", path: "D:/pics/drop.png" }],
    };
    assert.equal(extractDroppedFolderPath(fromElectron, {}), "D:/pics");

    const browserFolder = {
        getData: () => "",
        files: [{ name: "album", type: "", size: 0 }],
    };
    assert.equal(extractDroppedFolderPath(browserFolder, {}), "");
});

test("droppedContainsDirectory detects folder entries", () => {
    assert.equal(droppedContainsDirectory({
        items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) }],
    }), true);
    assert.equal(droppedContainsDirectory({
        items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: false }) }],
    }), false);
    assert.equal(droppedContainsDirectory({
        items: [{
            kind: "file",
            webkitGetAsEntry: () => null,
            getAsFile: () => ({ name: "folder", size: 0, type: "" }),
        }],
    }), true);
    assert.equal(droppedContainsDirectory(null), false);
});

test("droppedFolderName reads dropped directory names for desktop resolution", () => {
    assert.equal(droppedFolderName({
        items: [{
            kind: "file",
            webkitGetAsEntry: () => ({ isDirectory: true, name: "相册" }),
        }],
    }), "相册");
    assert.equal(droppedFolderName({
        items: [{
            kind: "file",
            webkitGetAsEntry: () => null,
            getAsFile: () => ({ name: "图片合集", size: 0, type: "" }),
        }],
    }), "图片合集");
    assert.equal(droppedFolderName({
        items: [{ kind: "file", webkitGetAsEntry: () => ({ isDirectory: false, name: "a.png" }) }],
        files: [{ name: "photo.png", size: 4, type: "image/png" }],
    }), "");
    assert.equal(droppedFolderName(null), "");
});

test("collectDroppedFiles traverses directory entries without exposing system paths", async () => {
    const fileEntry = (name) => ({
        isDirectory: false,
        name,
        file: (ok) => ok({ name }),
    });
    const directoryEntry = (name, batches) => ({
        isDirectory: true,
        name,
        createReader: () => {
            let index = 0;
            return {
                readEntries: (ok) => {
                    const batch = batches[index] || [];
                    index += 1;
                    ok(batch);
                },
            };
        },
    });
    const nested = directoryEntry("相册", [
        [
            directoryEntry(".hidden", [[fileEntry("secret.png")]]),
            directoryEntry("sub", [[fileEntry("c.jpg"), fileEntry("notes.txt")]]),
            fileEntry("b.png"),
        ],
    ]);
    const dataTransfer = {
        items: [{ kind: "file", webkitGetAsEntry: () => nested }],
    };
    const result = await collectDroppedFiles(dataTransfer, {
        accept: (file) => /\.(png|jpe?g)$/i.test(file.name),
    });
    assert.equal(result.hadEntries, true);
    assert.equal(result.truncated, false);
    assert.deepEqual(
        result.records.map((record) => record.relativePath).sort(),
        ["相册/b.png", "相册/sub/c.jpg"],
    );
    assert.equal(result.records.every((record) => record.file instanceof Object), true);

    const limited = await collectDroppedFiles(dataTransfer, {
        maxFiles: 1,
        accept: (file) => /\.(png|jpe?g)$/i.test(file.name),
    });
    assert.equal(limited.records.length, 1);
    assert.equal(limited.truncated, true);

    const missing = await collectDroppedFiles({ items: [{ kind: "file", webkitGetAsEntry: () => null }] });
    assert.deepEqual(missing, { records: [], hadEntries: false, truncated: false });

    const emptyDirs = directoryEntry("many", [
        Array.from({ length: 10 }, (_, index) => directoryEntry(`d${index}`, [[]])),
    ]);
    const limitedDirs = await collectDroppedFiles(
        { items: [{ kind: "file", webkitGetAsEntry: () => emptyDirs }] },
        { maxVisited: 5 },
    );
    assert.equal(limitedDirs.hadEntries, true);
    assert.equal(limitedDirs.truncated, true);
    assert.deepEqual(limitedDirs.records, []);
});

test("batch load panel wires folder drop recognition and i18n", async () => {
    const source = await read("web/batch-load-images.js");
    assert.match(source, /from "\.\/shared\/dropped-path\.js"/);
    assert.match(source, /bindFolderPathDrop\(folderInput\)/);
    assert.match(source, /bindFolderPathDrop\(pathRow\)/);
    assert.match(source, /extractDroppedFolderPath\(/);
    assert.match(source, /applyDroppedFolderPath/);
    assert.match(source, /resolveDesktopDroppedFolder\(/);
    assert.match(source, /\/wosai\/batch_images\/resolve_folder/);
    assert.match(source, /droppedFolderName\(/);
    assert.match(source, /collectDroppedFiles\(/);
    assert.match(source, /copyDroppedFolder\(/);
    assert.match(source, /is-dragover/);
    const used = ["dropFolderApplied", "dragFolderUnsupported", "dropFolderInvalid"];
    for (const lang of ["zh", "en"]) {
        const nodes = JSON.parse(await read(`web/locales/${lang}/nodes.json`));
        for (const key of used) {
            assert.equal(typeof nodes.batchLoadImages?.[key], "string", `${lang} 缺少 ${key}`);
        }
    }
    const css = await read("web/styles/ai-tools.css");
    assert.match(css, /\.wosai-ai-input\.is-dragover/);
});
