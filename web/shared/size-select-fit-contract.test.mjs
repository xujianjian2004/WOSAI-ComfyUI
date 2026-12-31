import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fixedHeight, secondRowShown } from "./size-select-layout.js";

// 契约：尺寸选择节点的**第三种缩放方式 Fit（等比适配）**。
//   三选一口径：Crop=先裁到目标比例再拉伸 / Fit=不变形不裁剪地等比装入目标框 / Scale=按倍数线性缩放。
//   前端预览必须与后端 _fit_scale 同源复算，否则「预览」与「执行结果」会不一致——
//   这正是本节点之前踩过的坑（舍入口径、网格口径都曾前后端分叉）。

function source(relativePath) {
    return fs.readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

const sizeSelectJs = source("../size-select.js");
const sizeSelectPy = source("../../nodes/size_select.py");
const css = source("../styles/os-size.css");
const zhMenus = JSON.parse(source("../locales/zh/menus.json")).sizeSelect;
const enMenus = JSON.parse(source("../locales/en/menus.json")).sizeSelect;

test("scale_method offers Crop, Fit, Scale plus the four edge modes", () => {
    // 原始三选一：Crop / Fit / Scale；RMBG 迁移新增 4 种按边长模式：
    //   LongestSide / ShortestSide / FixedWidth / FixedHeight。
    //   V1 用 SCALE_METHODS 元组，V3 同步同一份 options。
    const v1 = sizeSelectPy.match(/"scale_method":\s*\(list\(SCALE_METHODS\)/);
    assert.ok(v1, "V1 scale_method must reference SCALE_METHODS tuple");
    const v3 = sizeSelectPy.match(/_io\.Combo\.Input\("scale_method",\s*options=list\(SCALE_METHODS\)/);
    assert.ok(v3, "V3 scale_method must reference SCALE_METHODS tuple");

    // SCALE_METHODS 元组内容必须包含全部 7 种模式
    const tuple = sizeSelectPy.match(/SCALE_METHODS = \(\s*([\s\S]*?)\)/);
    assert.ok(tuple, "SCALE_METHODS tuple not found");
    const modes = tuple[1].match(/"(\w+)"/g).map(s => s.replace(/"/g, ""));
    for (const m of ["Crop", "Fit", "Scale", "LongestSide", "ShortestSide", "FixedWidth", "FixedHeight"]) {
        assert.ok(modes.includes(m), `SCALE_METHODS missing ${m}`);
    }
    // 4 种按边长模式必须在 _EDGE_MODES 集合里
    const edgeSet = sizeSelectPy.match(/_EDGE_MODES = frozenset\(\{([^}]+)\}\)/);
    assert.ok(edgeSet, "_EDGE_MODES not found");
    for (const m of ["LongestSide", "ShortestSide", "FixedWidth", "FixedHeight"]) {
        assert.ok(edgeSet[1].includes(`"${m}"`), `_EDGE_MODES missing ${m}`);
    }
});

test("fit_edge is declared on both schemas and defaults to Long", () => {
    const v1 = sizeSelectPy.match(/"fit_edge":\s*\(\[([^\]]+)\][^)]*"advanced":\s*True[^)]*\),/);
    assert.ok(v1, "V1 fit_edge must be advanced (Fit 专属，不该占默认视野)");
    assert.equal(v1[1].replace(/["'\s]/g, ""), "Long,Short");
    assert.match(v1[0], /"default":\s*"Long"/);

    const v3 = sizeSelectPy.match(/_io\.Combo\.Input\("fit_edge",\s*options=\[([^\]]+)\][\s\S]*?\),/);
    assert.ok(v3, "V3 fit_edge not found");
    assert.equal(v3[1].replace(/["'\s]/g, ""), "Long,Short");
    assert.match(v3[0], /default="Long"/);
});

test("fit_edge participates in caching and execution fingerprints", () => {
    // 换长边/短边必须让节点重新执行：IS_CHANGED / V3 fingerprint 都要带上它
    // （IS_CHANGED 是类里最后一个方法，终止条件取模块级的 NODE_CLASS_MAPPINGS）
    const isChanged = sizeSelectPy.match(/def IS_CHANGED\([\s\S]*?\nNODE_CLASS_MAPPINGS/);
    assert.ok(isChanged, "IS_CHANGED not found");
    assert.match(isChanged[0], /fit_edge/);

    const fingerprint = sizeSelectPy.match(/def fingerprint_inputs\([\s\S]*?(?=\n {8}def )/);
    assert.ok(fingerprint, "fingerprint_inputs not found");
    assert.match(fingerprint[0], /fit_edge/);
});

test("the fit scale keeps the aspect ratio: contain vs cover", () => {
    const fn = sizeSelectPy.match(/def _fit_scale\([\s\S]*?(?=\ndef )/);
    assert.ok(fn, "_fit_scale not found");
    // Long = contain：整图装进目标框，取两个方向里更小的系数
    assert.match(fn[0], /return min\(target_w \/ src_w, target_h \/ src_h\)/);
    // Short = 短边贴齐：短边填满目标，长边按比例超出（不裁剪）
    assert.match(fn[0], /return min\(target_w, target_h\) \/ min\(src_w, src_h\)/);
    // 除零 / 负数保护：没有基准时退化为 1.0，而不是抛异常或产出 0 尺寸
    assert.match(fn[0], /return 1\.0/);
});

test("fit only applies when there is a source to fit", () => {
    // 没有 image / latent 就没有基准，退化为直接用目标尺寸（与 Crop 同结果）
    assert.match(sizeSelectPy, /elif scale_method == "Fit" and \(has_image or has_latent\):/);
    // 装了目标框之后仍然要走同一个网格：Fit 出来的尺寸同样必须能被压缩率整除
    const branch = sizeSelectPy.match(/elif scale_method == "Fit" and \(has_image or has_latent\):[\s\S]*?(?=\n {8}else:)/);
    assert.ok(branch, "Fit branch body not found");
    const uses = branch[0].match(/_align_grid\(/g) ?? [];
    assert.ok(uses.length >= 2, `Fit 的宽高都要过 _align_grid：实际 ${uses.length} 次`);
});

test("fit never crops the source image", () => {
    // Crop 才需要裁剪；Fit 是等比缩放，倍率由目标框算出来而已
    const resize = sizeSelectPy.match(/def _resize_image_and_mask\([\s\S]*?(?=\n {4}def )/);
    assert.ok(resize, "_resize_image_and_mask not found");
    assert.match(resize[0], /use_crop = scale_method == "Crop"/);
    assert.match(resize[0], /# Fit 也是等比缩放/);
});

test("the front end solves fit with the same formula as the backend", () => {
    const fn = sizeSelectJs.match(/function _ssFitScale\([\s\S]*?\n {8}\}/);
    assert.ok(fn, "_ssFitScale not found");
    assert.match(fn[0], /Math\.min\(tw \/ sw, th \/ sh\)/);
    assert.match(fn[0], /Math\.min\(tw, th\) \/ Math\.min\(sw, sh\)/);
    // 预览也要过同一套 round + 网格，否则对齐后的显示值会和执行结果差一个步长
    assert.match(sizeSelectJs, /const s = _ssFitScale\(src\[0\], src\[1\], tw, th, _ssFitEdge\(\)\);/);
    assert.match(sizeSelectJs, /w = scaleAlign\(src\[0\] \* s, step\);/);
    assert.match(sizeSelectJs, /h = scaleAlign\(src\[1\] \* s, step\);/);
});

test("scale method is a dropdown with all 8 options", () => {
    // 预设/自定义保留两枚按钮（模式二选一）；缩放方式合并为一个下拉：
    //   裁剪 / 适配·完整装入 / 适配·短边贴齐 / 按倍数缩放 / 按最长边 / 按最短边 / 按宽度 / 按高度。
    //   下拉把 fit_edge 的长/短边与 4 种按边长模式一并暴露，显示中文标签，
    //   内部值仍写回隐藏 widget（scmW/fedW）。
    assert.match(sizeSelectJs, /controlRow\.append\(btnAuto, btnMan\);/);
    assert.ok(!/btnCrop|btnFit|btnScale/.test(sizeSelectJs), "旧的裁剪/适配/缩放三按钮已并入下拉");
    assert.match(sizeSelectJs, /const SS_SCALE_OPTIONS = \[[\s\S]*?\n\];/);
    for (const id of ["Crop", "FitLong", "FitShort", "Scale", "LongestSide", "ShortestSide", "FixedWidth", "FixedHeight"]) {
        assert.ok(new RegExp(`id: "${id}"`).test(sizeSelectJs), `SS_SCALE_OPTIONS 缺少 ${id}`);
    }
    // _ssMethod 必须返回真实值（包括 4 种按边长模式），让第二行能正确切换内容
    assert.match(sizeSelectJs, /const _ssMethod = \(\) => \{/);
    assert.match(sizeSelectJs, /const v = scmW\?\.value;/);
    assert.match(sizeSelectJs, /if \(v === "Crop" \|\| v === "Fit" \|\| v === "Scale"\) return v;/);
    assert.match(sizeSelectJs, /if \(v === "LongestSide" \|\| v === "ShortestSide" \|\| v === "FixedWidth" \|\| v === "FixedHeight"\) return v;/);
    assert.match(sizeSelectJs, /return "Crop";/);
    // (scale_method, fit_edge) → 当前下拉项
    assert.match(sizeSelectJs, /if \(m === "Fit"\) return _ssFitEdge\(\) === "Short" \? "FitShort" : "FitLong";/);
});

test("fit edge choice is folded into the dropdown and the slider row stays Scale-only", () => {
    // 长/短边不再单独占第二行按钮：变成下拉里的「适配·完整装入 / 适配·短边贴齐」两项。
    assert.ok(!/fitEdgeGroup/.test(sizeSelectJs), "fitEdgeGroup 已删除，长/短边并入下拉");
    assert.match(sizeSelectJs, /sliderRow\.classList\.toggle\("ss-hidden", !isScale && !isEdge\);/);
    assert.match(sizeSelectJs, /sliderRow\.classList\.toggle\("ss-row-flat", isEdge\);/);
    // 非 Scale 下既不能拖滑条也不能被滚轮改倍数
    assert.match(sizeSelectJs, /if \(_ssMethod\(\) !== "Scale"\) return;\s+\/\/ 非 Scale 模式这一行不是滑条/);
    assert.match(sizeSelectJs, /if \(_ssMethod\(\) !== "Scale"\) return;\s+\/\/ 非 Scale 模式滚轮不该改缩放倍数/);
    // CSS 不再有适配边按钮组，新增下拉样式必须使用 WOSAI 令牌
    assert.ok(!/\.ss-fit-edge-group/.test(css), ".ss-fit-edge-group 的 CSS 规则应一并删除");
    const rule = css.match(/\.ss-combo \{[\s\S]*?\}/);
    assert.ok(rule, ".ss-combo rule not found");
    assert.match(rule[0], /height: var\(--ws-ss-pill-height\)/);
});

test("the node height drops a tier when the second row folds away", () => {
    // 用户反馈「节点底部始终多余一行空白」：ComfyUI 把 DOM widget 拉伸占满节点扣除
    // 标题/端口/组合控件后的全部剩余空间（实测该固定占用恒为 198px，含插值算法这个
    // 常驻原生控件行；原 174 为 2 行时的占用），wrap 又是 height:100% 的弹性列
    // ⇒ 定高一旦高于内容自然高度，底部就空出一条。
    // 内容自然高度（含新增的缩放方式下拉行 32px）：预设 271（第二行收起）/ 303（显示）；
    // 自定义 195 / 227，第二行本身高 24px + 8px 上间距 = 32px。故高度必须分四档，档差恰为 32。
    // 行为断言：直接调用生产用的纯函数，避免「源码字面量不变但语义已变」的假绿。
    assert.equal(secondRowShown("Scale"), true);
    // Fit 的长/短边已并入下拉，不再占用第二行
    assert.equal(secondRowShown("Fit"), false);
    for (const method of ["LongestSide", "ShortestSide", "FixedWidth", "FixedHeight"]) {
        assert.equal(secondRowShown(method), true, `${method} 也要展开第二行（目标边长输入框）`);
    }
    for (const method of ["Crop", "", undefined]) {
        assert.equal(secondRowShown(method), false, `${method} 不该显示第二行`);
    }

    const [manShown, manHidden, preShown, preHidden] = [
        fixedHeight(true, true),
        fixedHeight(true, false),
        fixedHeight(false, true),
        fixedHeight(false, false),
    ];
    // 各档 = 198（固定占用）+ 内容自然高（含缩放方式下拉行）+ 4px 余量
    assert.equal(preHidden, 198 + 271 + 4, "预设·收起档应贴内容自然高");
    assert.equal(preShown, 198 + 303 + 4, "预设·显示档应贴内容自然高");
    assert.equal(manHidden, 198 + 195 + 4, "自定义·收起档应贴内容自然高");
    assert.equal(manShown, 198 + 227 + 4, "自定义·显示档应贴内容自然高");
    // 两档之差必须正好是第二行的高度，否则要么留空白要么裁内容
    assert.equal(preShown - preHidden, 32, "第二行 24px + 8px 上间距");
    assert.equal(manShown - manHidden, 32, "第二行 24px + 8px 上间距");

    // 切缩放方式会改变第二行的有无 ⇒ 必须立刻重算节点高度，不能等下一次模式切换
    assert.match(sizeSelectJs, /_ssSetSliderLock\(m\);\s*\n\s*\/\/ 第二行的出现\/收起直接改变内容自然高度 ⇒ 节点高度跟着换档，底部不留空行\s*\n\s*updateNodeHeight\(\);/);
    // 读档时也要按存盘里的 scale_method 选档（serialize 顺序里它是第 2 个值）
    assert.match(sizeSelectJs, /node\.size\[1\] = getFixedHeight\(isMan, _ssSecondRowShown\(info\.widgets_values\[1\]\)\);/);
});

test("the second row only shows up in the modes that use it", () => {
    // Crop / Fit 下既没有滑条也没有目标边长输入框 ⇒ 整行收起，不留一个压灰的空药丸白占地方；
    // Edge 模式下显示目标边长输入框。
    assert.match(sizeSelectJs, /sliderRow\.classList\.toggle\("ss-hidden", !isScale && !isEdge\);/);
    // 两种第二行内容互斥：Scale 滑条 / Edge 目标边长输入框
    assert.match(sizeSelectJs, /edgeGroup\.style\.display = isEdge \? "flex" : "none";/);
    // 折叠后 ss-disabled 已不可达：JS 切换与 CSS 规则都必须删掉，不许留死样式
    assert.ok(!/ss-disabled/.test(sizeSelectJs), "ss-disabled 已不可达，JS 不应再切换它");
    assert.ok(!/ss-disabled/.test(css), ".ss-disabled 的 CSS 规则必须一并删除");
});

test("fit_edge and upscale_method are serialized so the choice survives save and load", () => {
    // V1 签名顺序：Manual_Mode, scale_method, scale_multiplier, Resolution,
    // Aspect_Ratio, Custom_Width, Custom_Height, align_multiple, fit_edge, upscale_method
    const tuple = sizeSelectPy.match(/return \(Manual_Mode, scale_method, scale_multiplier, Resolution,\s+Aspect_Ratio,\s*\n\s*Custom_Width, Custom_Height, align_multiple, fit_edge, upscale_method\)/);
    assert.ok(tuple, "V1 calculate_size 返回值必须以 fit_edge, upscale_method 结尾");
    // 前端 serialize 的顺序必须与之一一对应，错位会让所有 widget 的值串味
    assert.match(sizeSelectJs, /const coreWidgets = \[manW, scmW, sclW, resW, aspW, cusW, cusH, almW, fedW, upmW\]/);
});

test("scale method dropdown options have i18n keys in both languages", () => {
    // 下拉 8 项 × (标签 + 说明) 都必须在 zh/en 两份菜单里同时存在
    const block = sizeSelectJs.match(/const SS_SCALE_OPTIONS = \[[\s\S]*?\n\];/);
    assert.ok(block, "SS_SCALE_OPTIONS list not found");
    const keys = [...block[0].matchAll(/(?:labelKey|descKey): "([^"]+)"/g)].map((m) => m[1]);
    assert.ok(keys.length >= 16, `应至少有 16 个下拉文案键，实际 ${keys.length}`);
    for (const [name, menus] of [["zh", zhMenus], ["en", enMenus]]) {
        for (const key of keys) {
            assert.ok(menus[key], `${name} menus 缺少 sizeSelect.${key}`);
        }
        for (const key of ["previousOption", "nextOption"]) {
            assert.ok(menus[key], `${name} menus 缺少 sizeSelect.${key}`);
        }
    }
    // 下拉用到的旧适配边提示键仍需保留（菜单/提示里引用）
    for (const key of ["fitLong", "fitShort", "tipFitEdge", "tipFitLong", "tipFitShort"]) {
        assert.ok(zhMenus[key], `zh menus 缺少 sizeSelect.${key}`);
        assert.ok(enMenus[key], `en menus 缺少 sizeSelect.${key}`);
    }
});
