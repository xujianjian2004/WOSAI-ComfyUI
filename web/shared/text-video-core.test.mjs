import test from "node:test";
import assert from "node:assert/strict";
import {
    formatVideoMeta,
    isVideoFile,
    nextBatchIndex,
    parsePromptItems,
    safeVideoRelative,
    sanitizeVideoName,
    serializePromptItems,
} from "./text-video-core.js";

test("video extension whitelist rejects images and path tricks", () => {
    assert.equal(isVideoFile("a.mp4"), true);
    assert.equal(isVideoFile("a.MOV"), true);
    assert.equal(isVideoFile("a.png"), false);
    assert.equal(sanitizeVideoName("my clip.MP4"), "my clip.mp4");
    assert.equal(sanitizeVideoName("dir/my clip.MP4"), null);
    assert.equal(sanitizeVideoName("../bad.mp4"), null);
    assert.equal(sanitizeVideoName(".hidden.mp4"), null);
    assert.equal(safeVideoRelative("wosai_videos/a.mp4"), "wosai_videos/a.mp4");
    assert.equal(safeVideoRelative("../a.mp4"), null);
    assert.equal(safeVideoRelative("/a.mp4"), null);
});

test("batch index wraps safely", () => {
    assert.equal(nextBatchIndex(0, 3), 1);
    assert.equal(nextBatchIndex(2, 3), 0);
    assert.equal(nextBatchIndex(-1, 2), 1);
    assert.equal(nextBatchIndex(5, 0), 0);
});

test("prompt items round-trip through JSON", () => {
    const items = ["one", "two", ""];
    assert.deepEqual(parsePromptItems(serializePromptItems(items)), items);
    assert.deepEqual(parsePromptItems("bad json"), []);
    assert.deepEqual(parsePromptItems('{"a":1}'), []);
    assert.deepEqual(parsePromptItems(null), []);
});

test("video metadata formats consistently", () => {
    assert.equal(
        formatVideoMeta({ fps: 24, frame_count: 48, duration: 2, width: 1024, height: 576 }),
        "1024x576 · 24 fps · 48 frames · 2s",
    );
});
