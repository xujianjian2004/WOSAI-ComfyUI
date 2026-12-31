/**
 * WOSAI 统一 Toast 通知系统
 * 消除 node-bookmark.js / layout-toolkit.js / color-bar.js 中的重复 Toast 创建代码
 */

import { glassT, getGlassTheme } from './glass-theme.js';
import { iconEl } from './svg-icons.js';
import { hideTip } from './tooltip.js';

const MAX_TOASTS = 3;
const TOAST_FADE_MS = 180;
const _toastTimers = new WeakMap();
let _stackEl = null;
let _flashEl = null, _flashTimer = null;

const TYPE_DEFAULTS = {
    success: { icon: 'check', iconColor: 'var(--ws-accent)' },
    warning: { icon: 'warning', iconColor: 'var(--ws-danger, var(--ws-accent))' },
    error: { icon: 'warning', iconColor: 'var(--ws-danger, var(--ws-accent))' },
};

function _ensureStack() {
    if (_stackEl && document.body.contains(_stackEl)) return _stackEl;
    _stackEl = document.createElement('div');
    _stackEl.id = 'wosai-toast-stack';
    _stackEl.setAttribute('aria-live', 'polite');
    _stackEl.style.cssText =
        'position:fixed;left:50%;bottom:var(--ws-toast-bottom);transform:translateX(-50%);' +
        'z-index:var(--ws-z-toast);display:flex;flex-direction:column;align-items:center;gap:var(--ws-gap-sm);' +
        'max-width:min(var(--ws-toast-max-width), 88vw);pointer-events:none;';
    document.body.appendChild(_stackEl);
    return _stackEl;
}

function _dismissToast(el, immediate = false) {
    if (!el || el.__wosaiDismissed) return;
    el.__wosaiDismissed = true;
    const timer = _toastTimers.get(el);
    if (timer) {
        clearTimeout(timer);
        _toastTimers.delete(el);
    }
    if (immediate) {
        el.remove();
        return;
    }
    el.style.opacity = '0';
    el.style.transform = 'translateY(var(--ws-toast-offset-y))';
    setTimeout(() => el.remove(), TOAST_FADE_MS);
}

/**
 * 通用 Toast 通知（底部居中堆叠，最多 3 条，长文本自动换行，支持撤销动作）
 * @param {string} msg - 消息文本
 * @param {Object} [opts={}] - 配置
 * @param {string} [opts.icon] - 图标名称（如 'check' / 'warning'）
 * @param {string} [opts.iconColor] - 图标颜色
 * @param {number} [opts.duration] - 显示时长(ms)，有动作时默认 6000，否则 2000
 * @param {'success'|'warning'|'error'} [opts.type] - 语义类型，未指定 icon 时补齐图标与颜色
 * @param {{label:string,onClick:Function}} [opts.action] - 右侧动作按钮（如「撤销」）
 */
export function showToast(msg, opts = {}) {
    const stack = _ensureStack();
    const text = String(msg ?? '');
    // 同文案提示不重复堆积：移除旧的一条，避免连续点击刷屏。
    for (const child of [...stack.children]) {
        if (child.dataset.wosaiToastMsg === text) _dismissToast(child, true);
    }
    while (stack.children.length >= MAX_TOASTS) {
        _dismissToast(stack.firstElementChild, true);
    }

    const T = glassT();
    const typeDefaults = TYPE_DEFAULTS[opts.type] || {};
    const icon = opts.icon || typeDefaults.icon;
    const iconColor = opts.iconColor || typeDefaults.iconColor;
    const action = opts.action && opts.action.label ? opts.action : null;

    const el = document.createElement('div');
    el.className = 'wosai-toast';
    el.dataset.wosaiToastMsg = text;
    el.setAttribute('data-theme', getGlassTheme());
    el.setAttribute('role', opts.type === 'error' ? 'alert' : 'status');
    el.style.cssText =
        `display:inline-flex;align-items:flex-start;gap:var(--ws-gap);max-width:min(var(--ws-toast-max-width), 88vw);` +
        `padding:var(--ws-toast-padding);border-radius:var(--ws-toast-radius);` +
        `background:${T.glass};backdrop-filter:${T.blur};-webkit-backdrop-filter:${T.blur};` +
        `border:${T.border};color:${T.text};font-size:var(--ws-text-md);line-height:1.45;` +
        `box-shadow:${T.shadow};text-align:left;white-space:normal;overflow-wrap:anywhere;word-break:break-word;` +
        `pointer-events:auto;opacity:0;transform:translateY(var(--ws-toast-offset-y));transition:opacity .18s,transform .18s;`;

    if (icon) {
        const iconNode = iconEl(icon, 18, iconColor ? { color: iconColor } : undefined);
        if (iconNode) el.appendChild(iconNode);
    }

    const span = document.createElement('span');
    span.style.cssText = 'flex:1 1 auto;min-width:0;white-space:normal;overflow-wrap:anywhere;';
    span.textContent = text;
    el.appendChild(span);

    if (action) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wosai-toast-action';
        btn.textContent = String(action.label);
        btn.style.cssText =
            'flex:0 0 auto;align-self:center;padding:0 var(--ws-gap-2xs);margin:0;border:0;border-radius:var(--ws-radius-sm);' +
            'background:transparent;color:var(--ws-accent);font:inherit;font-weight:600;line-height:1.2;cursor:pointer;white-space:nowrap;';
        btn.addEventListener('click', () => {
            try {
                action.onClick?.();
            } finally {
                _dismissToast(el);
            }
        });
        el.appendChild(btn);
    }

    const arm = () => {
        const old = _toastTimers.get(el);
        if (old) clearTimeout(old);
        const duration = opts.duration ?? (action ? 6000 : 2000);
        _toastTimers.set(el, setTimeout(() => _dismissToast(el), duration));
    };

    el.addEventListener('mouseenter', () => {
        const timer = _toastTimers.get(el);
        if (timer) {
            clearTimeout(timer);
            _toastTimers.delete(el);
        }
    });
    el.addEventListener('mouseleave', arm);

    stack.appendChild(el);
    // 触发一次重排保证入场过渡生效。
    void el.offsetWidth;
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
    arm();
    return { dismiss: () => _dismissToast(el) };
}

/**
 * 在元素旁显示短暂提示（替代 color-bar.js 的 flash）
 * @param {HTMLElement} el - 锚定元素
 * @param {string} msg - 消息文本
 * @param {number} [duration=3000] - 显示时长(ms)
 */
export function flashToast(el, msg, duration = 3000) {
    if (!el) { showToast(msg, { duration }); return; }
    const T = glassT();
    hideTip();
    const tip = document.createElement('div');
    tip.className = 'wosai-flash-toast';
    tip.setAttribute('role', 'status');
    tip.setAttribute('data-theme', getGlassTheme());
    tip.textContent = msg;
    tip.style.cssText = `position:fixed;left:0;top:0;padding:var(--ws-toast-flash-padding);background:${T.glass};backdrop-filter:${T.blur};-webkit-backdrop-filter:${T.blur};color:${T.text};font-size:var(--ws-text-base);line-height:1.4;text-align:center;border-radius:var(--ws-gap-sm);z-index:var(--ws-z-flash);pointer-events:none;white-space:normal;overflow-wrap:anywhere;width:auto;max-width:min(var(--ws-toast-flash-max-width), 80vw);height:auto;max-height:none;transform:translateX(-50%);border:${T.border}`;
    document.body.appendChild(tip);
    const r = el.getBoundingClientRect();
    const top = r.top - tip.offsetHeight - 6;
    tip.style.left = (r.left + r.width / 2) + "px";
    tip.style.top = (top < 4 ? r.bottom + 6 : top) + "px";
    setTimeout(() => tip.remove(), duration);
}

/**
 * 快速简单提示（替代 layout-toolkit.js 的 _flash）
 * @param {string} msg - 消息文本
 * @param {number} [duration=1400] - 显示时长(ms)
 */
// 计算提示位置：选中节点上方居中（屏幕坐标），无选中则视口顶部居中
function _toastAnchor(el) {
    const tr = el.getBoundingClientRect();
    const c = window.app?.canvas;
    if (c?.ds && c?.canvas && c.graph) {
        const sel = [...(c.graph._nodes || [])].filter(n => n.is_selected && n.pos && n.size);
        if (sel.length) {
            const rect = c.canvas.getBoundingClientRect();
            const sc = c.ds.scale, ox = c.ds.offset[0], oy = c.ds.offset[1];
            const TH = (window.LiteGraph && window.LiteGraph.NODE_TITLE_HEIGHT) || 0;
            let minX = Infinity, minTitleY = Infinity, maxX = -Infinity, maxBottomY = -Infinity;
            for (const n of sel) {
                const sx = rect.left + (n.pos[0] + ox) * sc;
                const sy = rect.top + (n.pos[1] + oy) * sc;          // 内容区顶部
                const sw = n.size[0] * sc, sh = n.size[1] * sc;
                const titleY = sy - TH * sc;                          // 标题栏顶部
                if (sx < minX) minX = sx;
                if (titleY < minTitleY) minTitleY = titleY;
                if (sx + sw > maxX) maxX = sx + sw;
                if (sy + sh > maxBottomY) maxBottomY = sy + sh;
            }
            let x = minX + (maxX - minX) / 2 - tr.width / 2;
            // 以下 8/10 为运行时计算的像素偏移，属于动态定位。
            let y = minTitleY - tr.height - 10;                      // 节点标题上方十单位偏移
            if (y < 8) y = maxBottomY + 10;                          // 上方太挤 → 放节点下方
            x = Math.max(8, Math.min(x, window.innerWidth - tr.width - 8));
            y = Math.max(8, Math.min(y, window.innerHeight - tr.height - 8));
            return { x, y };
        }
    }
    // 64px 为兜底居中位置，属于运行时动态计算，不 token 化
    return { x: Math.round((window.innerWidth - tr.width) / 2), y: 64 };   // 兜底：顶部居中
}

export function quickToast(msg, duration = 1400) {
    const T = glassT();
    if (!_flashEl) {
        _flashEl = document.createElement('div');
        _flashEl.className = "wosai-al-toast";
        // 防御: 创建时立即隐藏，防止未初始化时残留 DOM 中可见
        _flashEl.style.cssText = "display:none;opacity:0;pointer-events:none";
        _flashEl.setAttribute('role', 'status');
        _flashEl.setAttribute('aria-live', 'polite');
        document.body.appendChild(_flashEl);
    }
    _flashEl.setAttribute("data-theme", getGlassTheme());
    _flashEl.textContent = msg;
    // ⚠ top/bottom 都显式赋值（含 top:auto 兜底），避免 .wosai-al-toast 类的 top:64px 与内联同时生效撑成长条
    // 长文本允许换行，避免被 overflow:hidden 裁掉关键信息。
    _flashEl.style.cssText = `position:fixed;left:0;top:0;bottom:auto;transform:none;padding:var(--ws-toast-padding);border-radius:var(--ws-toast-radius);background:${T.glass};backdrop-filter:${T.blur};-webkit-backdrop-filter:${T.blur};border:${T.border};color:${T.text};font-size:var(--ws-text-md);line-height:1.4;box-shadow:${T.shadow};z-index:var(--ws-z-toast);white-space:normal;overflow-wrap:anywhere;width:auto;max-width:min(var(--ws-toast-max-width), 80vw);height:auto;min-height:0;max-height:none;overflow:visible;pointer-events:none;transition:opacity .3s;`;
    _flashEl.style.display = "block";
    _flashEl.style.opacity = "1";
    // 定位到选中节点上方居中；无选中则视口顶部居中
    const pos = _toastAnchor(_flashEl);
    _flashEl.style.left = pos.x + "px";
    _flashEl.style.top = pos.y + "px";
    clearTimeout(_flashTimer);
    _flashTimer = setTimeout(() => { if (_flashEl) { _flashEl.style.opacity = "0"; _flashEl.style.display = "none"; } }, duration);
}
