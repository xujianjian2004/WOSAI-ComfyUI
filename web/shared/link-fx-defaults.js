// 连线特效默认配置与迁移策略（纯函数，无 DOM / ComfyUI 依赖）。
// 默认效果必须是 ComfyUI 官方渲染：造型走原生 default，不改色、不弱化非选中连线。
export const CFG_VER = 3;

export function createDefaults(defaultColor, highlightColor) {
    return {
        uiVer: CFG_VER,
        on: false,
        mode: "particle",
        speed: 3,
        size: 1,
        count: 3,
        glow: 5,
        alpha: 80,
        linkAlpha: 100,
        color: defaultColor,
        hlOn: false,
        hlSolid: true,
        hlBreath: true,
        hlFlow: false,
        hlColor: highlightColor,
        route: "default",
        fxImg: "",
        fxText: "WOSAI",
        magnet: true,
    };
}

export function createPresets(defaultColor, highlightColor) {
    return {
        global: {
            on: true, hlOn: false, mode: "particle", speed: 3, size: 1,
            color: defaultColor, route: "default", magnet: true,
        },
        enhance: {
            on: false, hlOn: true, hlSolid: true, hlBreath: true, hlFlow: false,
            hlColor: highlightColor, route: "default", magnet: true,
        },
    };
}

/** 把旧配置一次性迁回官方默认；用户显式改过的其它字段保持原样。 */
export function migrateConfig(merged, def, savedVersion) {
    if (!(savedVersion >= CFG_VER)) {
        merged.route = def.route;
        merged.hlOn = def.hlOn;
        merged.on = def.on;
        merged.linkAlpha = def.linkAlpha;
    }
    merged.uiVer = CFG_VER;
    // UI 已移除 wave 造型，旧存档不能把它带回来。
    if (merged.route === "wave") merged.route = def.route;
    return merged;
}
