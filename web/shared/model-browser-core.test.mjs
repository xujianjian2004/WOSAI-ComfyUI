import assert from "node:assert/strict";
import test from "node:test";
import { filterModels, isModelWidget, normalizeNotes, notesUrl, previewUrl, uniqueValues } from "./model-browser-core.js";

const SAMPLE = [
    { name: "a.safetensors", base_model: "SDXL", fp_format: "fp16", is_nsfw: false },
    { name: "b.safetensors", base_model: "Flux", fp_format: "fp8", is_nsfw: true },
    { name: "c.safetensors", base_model: "SDXL", fp_format: "fp8", is_nsfw: false },
];

test("isModelWidget matches model combos and skips model_type", () => {
    assert.equal(isModelWidget({ name: "ckpt_name", options: { values: [] } }), true);
    assert.equal(isModelWidget({ name: "lora_name", options: { values: [] } }), true);
    assert.equal(isModelWidget({ name: "model_type", options: { values: [] } }), false);
    assert.equal(isModelWidget({ name: "ckpt_name", options: {} }), false);
});

test("filterModels combines search, base model, precision, and NSFW", () => {
    assert.deepEqual(filterModels(SAMPLE, "A.SAFE", "", "", true).map((m) => m.name), ["a.safetensors"]);
    assert.deepEqual(filterModels(SAMPLE, "", "SDXL", "", true).map((m) => m.name), ["a.safetensors", "c.safetensors"]);
    assert.deepEqual(filterModels(SAMPLE, "", "", "fp8", true).map((m) => m.name), ["b.safetensors", "c.safetensors"]);
    assert.deepEqual(filterModels(SAMPLE, "", "", "", false).map((m) => m.name), ["a.safetensors", "c.safetensors"]);
});

test("uniqueValues returns sorted non-empty options", () => {
    assert.deepEqual(uniqueValues(SAMPLE, "base_model"), ["Flux", "SDXL"]);
});

test("previewUrl and notesUrl encode parameters", () => {
    assert.match(previewUrl("checkpoints", "my model.safetensors"), /^\/api\/wosai\/model_preview\?/);
    assert.match(notesUrl("loras", "x.safetensors"), /^\/api\/wosai\/model_notes\?/);
});

test("normalizeNotes bounds fields and count", () => {
    const notes = normalizeNotes(Array.from({ length: 120 }, () => ({ title: "t", content: "c" })));
    assert.equal(notes.length, 100);
    assert.equal(normalizeNotes([{ title: "x".repeat(200), content: "y".repeat(3000) }])[0].title.length, 120);
});
