import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

// 契约：默认状态下连线必须是 ComfyUI 官方渲染效果。
// 背景：现行前端（1.5x）的 renderLink 第 7 参（color）传 null，由内部 linkRenderer
// 按数据类型着色并绘制贝塞尔曲线。历史实现把 color 无条件回填成自定义色，并把造型
// 默认设为「圆角直角」，导致所有连线被压成单一颜色的折线 —— 与官方默认明显不同。
function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const LINK_FX = source("../link-fx.js");

function defBlock() {
    const match = LINK_FX.match(/const DEF = \{([\s\S]*?)\n\};/);
    assert.ok(match, "link-fx.js 中找不到 DEF 配置块");
    return match[1];
}

function presetBlock() {
    const match = LINK_FX.match(/const PRESETS = \{([\s\S]*?)\n\};/);
    assert.ok(match, "link-fx.js 中找不到 PRESETS 配置块");
    return match[1];
}

test("默认配置不接管连线造型：route 为 official default", () => {
    const def = defBlock();
    assert.match(def, /\broute:\s*"default"/, "DEF.route 必须为 default（官方贝塞尔）");
    assert.doesNotMatch(def, /\broute:\s*"(round|ortho|straight)"/, "DEF.route 不得使用自绘造型");
});

test("默认配置不改变连线配色与透明度", () => {
    const def = defBlock();
    assert.match(def, /\bhlOn:\s*false/, "DEF.hlOn 必须为 false，否则会弱化非选中连线");
    assert.match(def, /\bon:\s*false/, "DEF.on 必须为 false，否则立即接管本体绘制");
    assert.match(def, /\blinkAlpha:\s*100/, "DEF.linkAlpha 必须为 100");
});

test("两种风格预设都不改写走线路径", () => {
    const presets = presetBlock();
    const routes = [...presets.matchAll(/\broute:\s*"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(routes.length >= 2, "PRESETS 应同时给出 global / enhance 两套预设");
    for (const route of routes) {
        assert.equal(route, "default", `预设 route 必须为 default，实为 ${route}`);
    }
});

test("原生 color 为 null 时不得回填自定义色", () => {
    // 允许：let col = color;  禁止：let col = color || _cfg.color;
    assert.match(LINK_FX, /let col = color;/, "配色应继承原生参数");
    assert.doesNotMatch(
        LINK_FX,
        /let col = color \|\|/,
        "不得在原生 color 为空时无条件回填自定义色（会把类型色统一压成单色）"
    );
    // 仅高亮真正生效时才允许覆盖第 7 参
    assert.match(LINK_FX, /overrideColor = true/, "覆盖配色必须由显式标记驱动");
    assert.match(LINK_FX, /args\[6\] = col/, "覆盖时应改写 renderLink 的 color 参数位");
});

test("纯默认路径逐字透传原生 renderLink", () => {
    const match = LINK_FX.match(/const _wrapRenderLink = function[\s\S]*?\n {4}\};/);
    assert.ok(match, "找不到 _wrapRenderLink 实现");
    const body = match[0];
    assert.match(body, /if \(aMul >= 1 && glow <= 0\) return orig\.apply\(this, args\);/,
        "未改动参数且无需弱化/发光时必须原样转发原生实现");
    assert.match(body, /let args = arguments; if \(overrideColor\)/,
        "只有在需要覆盖配色时才复制实参，避免影响原生额外参数");
});

test("旧配置一次性迁回官方默认（可回退的版本闸门）", () => {
    assert.match(LINK_FX, /const CFG_VER = (\d+);/, "缺少配置版本常量");
    const ver = Number(LINK_FX.match(/const CFG_VER = (\d+);/)[1]);
    assert.ok(ver >= 3, "CFG_VER 应 >= 3（旧默认值时代为 2）");
    assert.match(LINK_FX, /if \(!\(saved\.uiVer >= CFG_VER\)\)/, "缺少旧配置迁移闸门");
    // 迁移必须把三个会改变观感的字段归位
    const migrate = LINK_FX.match(/if \(!\(saved\.uiVer >= CFG_VER\)\) \{([\s\S]*?)\n {8}\}/);
    assert.ok(migrate, "迁移分支体找不到");
    for (const key of ["route", "hlOn", "on", "linkAlpha"]) {
        assert.match(migrate[1], new RegExp(`merged\\.${key} = DEF\\.${key};`), `迁移应复位 ${key}`);
    }
    assert.match(LINK_FX, /merged\.uiVer = CFG_VER;/, "迁移后必须写回版本号，否则每次加载都会重置");
});
