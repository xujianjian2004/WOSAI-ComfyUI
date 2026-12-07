// 分组标题渲染补丁单测：字号真的参与绘制、全局常量必须成对还原、字号能持久化。
import assert from "node:assert/strict";
import test from "node:test";

import { installGroupTitleRenderer } from "./group-title-render.js";

function makeWorld() {
    const liteGraph = { GROUP_TEXT_SIZE: 20, NODE_TITLE_HEIGHT: 30, GROUP_FONT: "Inter" };
    const seen = [];
    function G(title) {
        this.title = title || "g";
        this.font_size = 20;
        this._pos = [100, 200];
        this.pinned = false;
    }
    G.prototype.draw = function (canvas, ctx) {
        seen.push({ duringFont: liteGraph.GROUP_TEXT_SIZE, duringTitleH: liteGraph.NODE_TITLE_HEIGHT });
        ctx.nativeCalls += 1;
    };
    G.prototype.serialize = function () { return { title: this.title }; };
    G.prototype.configure = function (data) { this.title = data.title; };
    Object.defineProperty(G.prototype, "titleHeight", {
        configurable: true,
        enumerable: true,
        get() { return liteGraph.NODE_TITLE_HEIGHT; },
    });
    const ctx = {
        nativeCalls: 0,
        fills: [],
        font: "",
        fillStyle: "",
        textAlign: "",
        textBaseline: "",
        globalAlpha: 1,
        save() {},
        restore() {},
        fillText(text, x, y) { this.fills.push({ text, x, y, font: this.font, fill: this.fillStyle }); },
    };
    return { liteGraph, G, seen, ctx, canvas: { editor_alpha: 1 } };
}

test("默认字号：原生绘制与白字覆盖都用 20px/30px，全局常量被动过也会还原", () => {
    const w = makeWorld();
    installGroupTitleRenderer({ liteGraph: w.liteGraph, LGraphGroup: w.G, resolveColor: () => "white" });
    const g = new w.G("分组 1");
    g.draw(w.canvas, w.ctx);
    assert.equal(w.ctx.nativeCalls, 1);
    assert.deepEqual(w.seen[0], { duringFont: 20, duringTitleH: 30 });
    assert.equal(w.ctx.fills.length, 1);
    assert.match(w.ctx.fills[0].font, /^20px/);
    assert.equal(w.liteGraph.GROUP_TEXT_SIZE, 20);
    assert.equal(w.liteGraph.NODE_TITLE_HEIGHT, 30);
});

test("font_size=100：原生绘制期读到 100/110，绘制后全局常量成对还原", () => {
    const w = makeWorld();
    installGroupTitleRenderer({ liteGraph: w.liteGraph, LGraphGroup: w.G, resolveColor: () => "white" });
    const g = new w.G("分组 1");
    g.font_size = 100;
    g.draw(w.canvas, w.ctx);
    assert.deepEqual(w.seen[0], { duringFont: 100, duringTitleH: 110 }, "原生 draw 必须看到本组字号");
    assert.match(w.ctx.fills[0].font, /^100px/, "白字覆盖层必须与原生同度量");
    assert.equal(w.liteGraph.GROUP_TEXT_SIZE, 20, "全局字号必须还原");
    assert.equal(w.liteGraph.NODE_TITLE_HEIGHT, 30, "全局标题高必须还原");
});

test("titleHeight getter 随字号走，dispose 后回到原生语义", () => {
    const w = makeWorld();
    const dispose = installGroupTitleRenderer({ liteGraph: w.liteGraph, LGraphGroup: w.G, resolveColor: () => "white" });
    const g = new w.G();
    assert.equal(g.titleHeight, 30);
    g.font_size = 100;
    assert.equal(g.titleHeight, 110);
    dispose();
    assert.equal(g.titleHeight, w.liteGraph.NODE_TITLE_HEIGHT, "卸装后应回到原生常量（不再按字号换算）");
});

test("字号随工作流持久化：serialize 带 font_size，configure 读回", () => {
    const w = makeWorld();
    installGroupTitleRenderer({ liteGraph: w.liteGraph, LGraphGroup: w.G, resolveColor: () => "white" });
    const g = new w.G("分组 1");
    g.font_size = 60;
    const data = g.serialize();
    assert.equal(data.font_size, 60);
    assert.equal(data.title, "分组 1");
    const back = new w.G("x");
    back.configure({ title: "分组 1", font_size: 60 });
    assert.equal(back.font_size, 60);
    // 坏数据不得写进组对象
    back.configure({ title: "y", font_size: 4 });
    assert.equal(back.font_size, 60);
});

test("dispose 还原原型方法，重复安装不叠套", () => {
    const w = makeWorld();
    const nativeDraw = w.G.prototype.draw;
    const d1 = installGroupTitleRenderer({ liteGraph: w.liteGraph, LGraphGroup: w.G, resolveColor: () => "white" });
    const wrapped = w.G.prototype.draw;
    const d2 = installGroupTitleRenderer({ liteGraph: w.liteGraph, LGraphGroup: w.G, resolveColor: () => "white" });
    assert.notEqual(wrapped, nativeDraw, "安装后必须换成包装函数");
    assert.equal(d2, undefined, "第二次安装返回 undefined 而不是新的 dispose（幂等）");
    d1();
    assert.equal(w.G.prototype.draw, nativeDraw, "dispose 必须还原原函数");
    assert.equal(typeof d2, "undefined");
});
