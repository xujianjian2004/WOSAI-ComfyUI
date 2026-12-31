import assert from "node:assert/strict";
import test from "node:test";

test("slow language load cannot overwrite a newer language switch", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (input) => {
        const url = String(input);
        const lang = /\/locales\/(zh|en)\//.exec(url)?.[1] || "zh";
        const layer = /\/([A-Za-z]+)\.json(?:\?|$)/.exec(url)?.[1] || "";
        if (lang === "zh") await new Promise((resolve) => setTimeout(resolve, 40));
        let body = {};
        if (layer === "common") {
            body = { greeting: lang === "zh" ? "你好" : "Hello" };
        } else if (layer === "nodeDefs") {
            body = { WOSAI_Test: { display_name: lang === "zh" ? "测试" : "Test" } };
        }
        return { ok: true, json: async () => body };
    };
    try {
        const moduleUrl = new URL("./i18n.js", import.meta.url).href;
        const mod = await import(`${moduleUrl}?lang-race=${Date.now()}`);
        const initial = mod.initI18N("zh");
        await new Promise((resolve) => setTimeout(resolve, 5));
        const switched = mod.setLang("en");
        await Promise.all([initial, switched]);
        assert.equal(mod.getCurrentLang(), "en");
        assert.equal(mod.t("common.greeting"), "Hello");
        assert.equal(mod.t("nodeDefs.WOSAI_Test.display_name"), "Test");
    } finally {
        globalThis.fetch = originalFetch;
    }
});
