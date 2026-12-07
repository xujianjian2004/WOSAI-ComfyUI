// ── 分组标题渲染补丁 shared/group-title-render.js ───────────────────────────
//   原生 LGraphGroup.draw() 有两处写死，本模块各补一刀：
//     1. 标题文字与分组底色/描边共用同一个 fillStyle（group.color），上色后
//        标题与背景同色、看不清 → 用主题变量在同样位置补绘白字。
//     2. 字号与标题条高度读的是全局常量（GROUP_TEXT_SIZE / NODE_TITLE_HEIGHT），
//        完全不认 group.font_size → 「组标题字号」面板只会改变组框几何，
//        字一个像素都不动。这里按本组字号临时覆盖两个全局常量（finally 还原），
//        让底色条带、原生标题、白字覆盖层三者度量一致。
//
//   依赖注入（liteGraph / LGraphGroup / resolveColor）而不是直接读 window，
//   纯函数式装配便于单测与热重载；dispose() 负责把原型与全局还原干净。

import { groupFontSize, groupTitleHeight, GROUP_FONT_DEFAULT } from "./group-tools.js";

const WRAP_FLAG = "_wosaiGroupTitleWrapped";
const INSTALLED = "_wosaiGroupTitleInstalled";

/**
 * @param {object}   deps
 * @param {object}   deps.liteGraph    LiteGraph 命名空间（读写 GROUP_* 常量）
 * @param {Function} deps.LGraphGroup  LGraphGroup 构造器
 * @param {Function} deps.resolveColor () => 标题文字颜色
 * @returns {Function|undefined} dispose；原型已装过时返回 undefined（幂等，防热重载叠套）
 */
export function installGroupTitleRenderer({ liteGraph, LGraphGroup, resolveColor } = {}) {
    if (!liteGraph || typeof LGraphGroup !== "function" || !LGraphGroup.prototype) return () => {};
    const proto = LGraphGroup.prototype;
    if (proto[INSTALLED]) return undefined;
    proto[INSTALLED] = true;
    const colorOf = typeof resolveColor === "function" ? resolveColor : () => "white";
    const refs = [];
    let origTitleHeight = null;

    // 单独记账：不能复用 node-color 里按方法名索引的 _protoRefs，
    // 那里与 LGraphNode 的 serialize/configure 同名，混用会还原错函数。
    const hook = (name, factory) => {
        const cur = proto[name];
        if (cur && cur[WRAP_FLAG]) return;
        const wrapped = factory(cur);
        wrapped[WRAP_FLAG] = true;
        wrapped._wosaiGroupTitleOrig = cur;
        proto[name] = wrapped;
        refs.push([name, cur]);
    };

    hook("draw", (origDraw) => function (canvas, ctx) {
        const nativeSize = liteGraph.GROUP_TEXT_SIZE || GROUP_FONT_DEFAULT;
        const nativeTitleH = liteGraph.NODE_TITLE_HEIGHT || 30;
        const fontSize = groupFontSize(this, nativeSize);
        const titleH = groupTitleHeight(fontSize);
        const custom = fontSize !== nativeSize || titleH !== nativeTitleH;
        let result;
        if (custom) {
            liteGraph.GROUP_TEXT_SIZE = fontSize;
            liteGraph.NODE_TITLE_HEIGHT = titleH;
        }
        try {
            result = origDraw ? origDraw.call(this, canvas, ctx) : undefined;
        } finally {
            if (custom) {
                liteGraph.GROUP_TEXT_SIZE = nativeSize;
                liteGraph.NODE_TITLE_HEIGHT = nativeTitleH;
            }
        }
        ctx.save();
        ctx.globalAlpha = canvas.editor_alpha ?? 1;
        ctx.fillStyle = colorOf();
        ctx.font = `${fontSize}px ${liteGraph.GROUP_FONT || "Inter"}`;
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        const [ox, oy] = this._pos || this.pos || [0, 0];
        ctx.fillText(this.title + (this.pinned ? "📌" : ""), ox + fontSize / 2, oy + titleH / 2 + 1);
        ctx.restore();
        return result;
    });

    // 字号不是原生字段：serialize() 不带它、configure() 也不读它，
    // 不补这两个钩子，字号就只在当前会话有效、一存一读打回 20。
    hook("serialize", (origSerialize) => function () {
        const data = origSerialize ? origSerialize.call(this) : {};
        const fs = groupFontSize(this, 0);
        if (fs) data.font_size = fs;
        return data;
    });

    hook("configure", (origConfigure) => function (data) {
        if (origConfigure) origConfigure.call(this, data);
        const fs = Number(data && data.font_size);
        if (Number.isFinite(fs) && fs >= 8 && fs <= 200) this.font_size = Math.round(fs);
    });

    // 标题条高度必须跟着字号走：原生 getter 恒返回全局 NODE_TITLE_HEIGHT，
    // 选中高亮描边、双击改名浮层都按它定位，不改就会「字放大了、高亮框还停在 30px」。
    const titleHeightDesc = Object.getOwnPropertyDescriptor(proto, "titleHeight");
    if (titleHeightDesc && typeof titleHeightDesc.get === "function") {
        origTitleHeight = titleHeightDesc.get;
        Object.defineProperty(proto, "titleHeight", {
            configurable: true,
            enumerable: titleHeightDesc.enumerable,
            get() {
                return groupTitleHeight(groupFontSize(this, liteGraph.GROUP_TEXT_SIZE || GROUP_FONT_DEFAULT));
            },
        });
    }

    return function dispose() {
        for (const [name, orig] of refs.splice(0)) {
            const cur = proto[name];
            if (cur && cur[WRAP_FLAG]) proto[name] = orig;
        }
        if (origTitleHeight) {
            Object.defineProperty(proto, "titleHeight", {
                configurable: true,
                enumerable: false,
                get: origTitleHeight,
            });
            origTitleHeight = null;
        }
        delete proto[INSTALLED];
    };
}
