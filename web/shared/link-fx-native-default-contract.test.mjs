import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CFG_VER, createDefaults, createPresets, migrateConfig } from "./link-fx-defaults.js";

// 契约：默认状态下连线必须是 ComfyUI 官方渲染效果。
// 默认值与迁移已抽成纯函数，这里直接调用行为；只有无法纯化的 renderLink
// 包装分支仍保留必要的源码断言（原生透传 / 不回填 color）。
function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const LINK_FX = source("../link-fx.js");
const DEF = createDefaults("#default", "#highlight");
const PRESETS = createPresets("#default", "#highlight");

test("默认配置不接管连线造型：route 为 official default", () => {
    assert.equal(DEF.route, "default", "DEF.route 必须为 default（官方贝塞尔）");
    assert.notEqual(DEF.route, "round", "DEF.route 不得使用自绘造型");
});

test("默认配置不改变连线配色与透明度", () => {
    assert.equal(DEF.hlOn, false, "DEF.hlOn 必须为 false，否则会弱化非选中连线");
    assert.equal(DEF.on, false, "DEF.on 必须为 false，否则立即接管本体绘制");
    assert.equal(DEF.linkAlpha, 100);
});

test("两种风格预设都不改写走线路径", () => {
    assert.deepEqual(Object.keys(PRESETS), ["global", "enhance"]);
    for (const preset of Object.values(PRESETS)) {
        assert.equal(preset.route, "default", `预设 route 必须为 default，实为 ${preset.route}`);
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
    assert.ok(CFG_VER >= 3, "CFG_VER 应 >= 3（旧默认值时代为 2）");
    const old = { ...DEF, route: "round", hlOn: true, on: true, linkAlpha: 13, uiVer: 2, speed: 7 };
    const migrated = migrateConfig({ ...old }, DEF, old.uiVer);
    for (const key of ["route", "hlOn", "on", "linkAlpha"]) {
        assert.equal(migrated[key], DEF[key], `迁移应复位 ${key}`);
    }
    assert.equal(migrated.uiVer, CFG_VER, "迁移后必须写回版本号，否则每次加载都会重置");
    assert.equal(migrated.speed, 7, "用户显式改过的其它字段必须保留");

    // 已迁移过的配置不被再次重置
    const current = { ...old, uiVer: CFG_VER, route: "default" };
    assert.equal(migrateConfig({ ...current }, DEF, current.uiVer).speed, 7);
    assert.equal(migrateConfig({ ...current, route: "wave" }, DEF, CFG_VER).route, DEF.route);
});
