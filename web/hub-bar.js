// WOSAI selection-toolbox adapter.
//
// ComfyUI owns selection state, command execution, popovers, and menus. WOSAI
// only skins the native controls in place, so every action remains a real Vue
// button instead of a synthetic click proxy.
import { app } from "../../../scripts/app.js";
import { quickToast } from "./shared/toast.js";
import { t, onLangChange } from "./shared/i18n.js";
import { getSelectedGroups, getSelectedNodes } from "./shared/canvas-utils.js";
import { getGlassTheme, onGlassChange } from "./shared/glass-theme.js";
import { hideTip, showTip } from "./shared/tooltip.js";
import { STORAGE_KEYS } from "./shared/constants.js";

// Keep the adapter owner version separate from the resource query version in
// extension.json.  A new owner version lets a refreshed module replace an
// older cached registration without duplicating commands.
const ADAPTER_VERSION = 71;
const CORE_COMMANDS = Object.freeze({
    color: "wosai.selection.color",
    align: "wosai.selection.align",
    node: "wosai.selection.node",
    replace: "wosai.selection.replace",
    collapse: "wosai.selection.collapse",
    clone: "wosai.selection.clone",
    lock: "wosai.selection.lock",
});
const EXTRA_COMMAND_PREFIX = "wosai.selection.extra.";
const EXTRA_REGISTRY_KEY = "__wosaiSelectionToolboxExtras";
const EXTRA_REGISTERED_KEY = "__wosaiSelectionToolboxExtraCommands";
const CORE_MODULE_URLS = Object.freeze({
    // ComfyUI serves every file in WEB_DIRECTORY with an unversioned URL.
    // Import that exact URL so we reuse the initialized extension instance
    // instead of evaluating a second, lifecycle-less cache-busted copy.
    color: "./color-bar.js",
    node: "./layout-toolkit.js",
    autoConnect: "./auto-connect.js",
});
const _coreModuleLoads = new Map();
const EXTRA_ICONS = Object.freeze({
    autoConnect: "pi pi-share-alt",
    menuHide: "pi pi-bars",
    group: "pi pi-objects-column",
});
const CAPTIONED_COMMANDS = new Set();
const AUTO_HIDE_MINI_ACTIONS = new Set([
    "align", "autoConnect",
    "replace", "collapse", "expand", "clone", "lock",
]);
const COMMAND_MINI_ACTIONS = Object.freeze({
    [CORE_COMMANDS.color]: "palette",
    [CORE_COMMANDS.align]: "align",
    [CORE_COMMANDS.node]: "node",
    [CORE_COMMANDS.replace]: "replace",
    [CORE_COMMANDS.collapse]: "collapse",
    [CORE_COMMANDS.clone]: "clone",
    [CORE_COMMANDS.lock]: "lock",
    [`${EXTRA_COMMAND_PREFIX}autoConnect`]: "autoConnect",
    // 分组必须登记 mini action，否则 _skinMiniButton 整段不执行：原生按钮
    // 只有 28×32，图注 ::after 定位在 bottom:7px，会直接压在图标上（真机
    // dump 实测）。这里与核心命令一样走统一 42×58 布局。
    [`${EXTRA_COMMAND_PREFIX}group`]: "group",
});
// 原生工具按钮的识别必须双路：ComfyUI 1.58.x 的 Button 组件设置
// inheritAttrs:false，data-testid 可能落在 PrimeVue/reka-ui 包装层，
// 单靠 testId→closest(button) 会静默失效（实测：只有走 iconClass 的"框选"
// 拿到中文）。每条都带 iconClass 兜底，保证图标所在的 <i> 一定反查到按钮。
const NATIVE_MINI_ACTIONS = Object.freeze([
    { testId: "delete-button", iconClass: "icon-[lucide--trash-2]", key: "delete", labelKey: "delete" },
    { testId: "info-button", iconClass: "icon-[lucide--info]", key: "info", labelKey: "nativeInfo" },
    // 颜色按钮图标是 pi pi-circle-fill（非 lucide，无专属 icon class），
    // 且真机 data-testid 恒为 null（落在包装层）。用 aria-label 精确识别
    // （中英文随 i18n 变），并在 helper 里加「pi-circle-fill + chevron-down」
    // 结构兜底，绝不匹配弹窗里同样带 pi-circle-fill 的纯色块。
    { ariaLabelKey: "nativeColor", key: "color", labelKey: "nativeColor" },
    { testId: "convert-to-subgraph-button", iconClass: "icon-[lucide--shrink]", key: "subgraph", labelKey: "nativeSubgraph" },
    { testId: "bypass-button", iconClass: "icon-[lucide--redo-dot]", key: "ignore", labelKey: "nativeIgnore" },
    // ComfyUI 1.58.x 原生刷新按钮：只有 testid + icon class，此前未定义 ⇒ 无中文。
    { testId: "refresh-button", iconClass: "icon-[lucide--refresh-cw]", key: "refresh", labelKey: "nativeRefresh" },
    { iconClass: "icon-[comfy--mask]", key: "mask", labelKey: "nativeMask" },
    { iconClass: "icon-[lucide--settings-2]", key: "editSubgraph", labelKey: "nativeEditSubgraph" },
    { iconClass: "icon-[lucide--book-open]", key: "publishSubgraph", labelKey: "nativePublishSubgraph" },
    { testId: "more-options-button", iconClass: "icon-[lucide--more-vertical]", key: "more", labelKey: null },
]);
const MINI_ICON = Object.freeze({
    delete: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01" stroke-linecap="round"/></svg>',
    color: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="8"/></svg>',
    subgraph: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M21 16v5h-5"/><path d="M8 8l8 8M16 8l-8 8"/></svg>',
    editSubgraph: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>',
    publishSubgraph: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/></svg>',
    ignore: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 0 1 13.5-5.8L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-13.5 5.8L4 15"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/></svg>',
    mask: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/><path d="M12 7v13"/><path d="M7 14c2.5 1.5 7.5 1.5 10 0"/></svg>',
    palette: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a9 9 0 1 0 0 18h1.2a2 2 0 0 0 0-4H12a1.7 1.7 0 0 1 0-3.4h2a4 4 0 0 0 0-8Z"/><circle cx="7.5" cy="11" r=".8" fill="currentColor"/><circle cx="10" cy="7.5" r=".8" fill="currentColor"/><circle cx="14" cy="7.5" r=".8" fill="currentColor"/></svg>',
    arrange: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',
    align: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M4 6h16M7 12h10M5 18h14"/><path d="M12 3v18" stroke-dasharray="1 3"/></svg>',
    node: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/></svg>',
    // 分组：虚线容器 + 两个节点，和"自动排列"的四个实心方块区分开。
    group: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="5.2" width="17.6" height="13.6" rx="3" stroke-dasharray="3 2.6"/><rect x="7.4" y="9.6" width="4.2" height="4.2" rx="1"/><rect x="14.2" y="9.6" width="3" height="4.2" rx="1"/></svg>',
    autoConnect: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="18" cy="5" r="2.5"/><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="19" r="2.5"/><path d="m8.2 10.7 7.6-4.4M8.2 13.3l7.6 4.4"/></svg>',
    replace: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 7h-9a4 4 0 0 0-4 4v1"/><path d="m17 4 3 3-3 3"/><path d="M4 17h9a4 4 0 0 0 4-4v-1"/><path d="m7 20-3-3 3-3"/></svg>',
    collapse: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m8 3 4 4 4-4M12 7V2"/><path d="m8 21 4-4 4 4M12 17v5"/><path d="M4 12h16"/></svg>',
    expand: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m8 7 4-4 4 4M12 3v5"/><path d="m8 17 4 4 4-4M12 21v-5"/><path d="M4 12h16"/></svg>',
    clone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
    lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    more: '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg>',
    compact: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><rect x="14" y="14" width="6" height="6" rx="1"/></svg>',
    restoreLeft: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
    restoreRight: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
});
const TOOLTIP_MARK = "data-wosai-selection-tooltip";
const TOOLBOX_ROOT_SELECTOR = [
    '[data-testid*="selection-toolbox" i]',
    '[class*="selection-toolbox" i]',
    '[class*="selectionToolbox" i]',
].join(",");
const _commandTooltips = new Map();
const _commandIcons = new Map();
// 扩展命令自带 svg（registerHubBarButton({svg})）。它没有 MINI_ICON 常量
// 可用，但仍必须走统一 skin，否则图注会压在原生图标上。
const _extraSvgs = new Map();
let _tooltipObserver = null;
let _tooltipRefreshQueued = false;
let _offHubBarLangChange = null;
let _miniBarGlassListenerInstalled = false;
let _miniBarSelectionRestoreInstalled = false;
let _offMiniBarGlassChange = null;
let _instantPointerOver = null;
let _instantPointerOut = null;
let _instantActiveAnchor = null;
// Compact mode controls the initial presentation.  Once the user explicitly
// opens the bar, preserve that choice across node changes until they collapse
// it again (or an auto-hide action completes).
let _miniBarExpanded = false;
let _miniBarPositionListenerInstalled = false;
let _miniBarPositionListener = null;
// 标记当前有哪些原因导致操作栏因弹出菜单而被隐藏（支持多 reason，
// 避免 color-bar.js 的 HUD 与原生颜色选择器等并发弹出时互相恢复）。
const _popupHideReasons = new Set();

function _isMiniBarCompactMode() {
    try {
        return localStorage.getItem(STORAGE_KEYS.miniBarCompact) !== "false";
    } catch (_) {
        return true;
    }
}

function _setMiniBarCompactMode(enabled) {
    try {
        localStorage.setItem(STORAGE_KEYS.miniBarCompact, enabled ? "true" : "false");
    } catch (_) {}
    _miniBarExpanded = false;
    document.documentElement?.toggleAttribute("data-wosai-mini-compact-mode", !!enabled);
    _syncMiniBarCompactMode();
}

function _isHideThirdPartyToolbox() {
    try {
        return localStorage.getItem(STORAGE_KEYS.hideThirdPartyToolbox) === "true";
    } catch (_) {
        return false;
    }
}

function _setHideThirdPartyToolbox(enabled) {
    try {
        localStorage.setItem(STORAGE_KEYS.hideThirdPartyToolbox, enabled ? "true" : "false");
    } catch (_) {}
    document.querySelectorAll('[data-testid="selection-toolbox"]').forEach((toolbox) => {
        _captionThirdPartyToolboxButtons(toolbox);
    });
}

function _miniBarToggle(toolbox) {
    let toggle = toolbox._wosaiMiniBarToggle;
    if (toggle?.isConnected) return toggle;

    toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "wosai-mini-compact-toggle";
    const tooltipText = () => _miniBarExpanded
        ? t("menus.hubBar.compactActions", "Collapse action bar")
        : t("menus.hubBar.expandActions", "Expand action bar");
    const togglePresentation = (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!_miniBarSelectionSignature()) return;
        _miniBarExpanded = !_miniBarExpanded;
        hideTip();
        _syncMiniBarCompactMode();
    };
    toggle.addEventListener("mouseenter", () => showTip(toggle, tooltipText()));
    toggle.addEventListener("mouseleave", hideTip);
    toggle.addEventListener("focus", () => showTip(toggle, tooltipText()));
    toggle.addEventListener("blur", hideTip);
    toggle.addEventListener("pointerdown", (event) => {
        event.stopPropagation();
    });
    // Handle pointer release directly.  The expanded native toolbox installs
    // its own pointer handlers, so waiting for a synthetic click can let that
    // layer consume the interaction before this compact control sees it.
    toggle.addEventListener("pointerup", (event) => {
        toggle.dataset.wosaiPointerToggle = "1";
        togglePresentation(event);
    });
    toggle.addEventListener("click", (event) => {
        if (toggle.dataset.wosaiPointerToggle === "1") {
            delete toggle.dataset.wosaiPointerToggle;
            event.preventDefault();
            event.stopPropagation();
            return;
        }
        togglePresentation(event);
    });
    document.body.appendChild(toggle);
    toolbox._wosaiMiniBarToggle = toggle;
    return toggle;
}

function _removeMiniBarToggle(toolbox) {
    const toggle = toolbox?._wosaiMiniBarToggle;
    toggle?.remove();
    if (toolbox) delete toolbox._wosaiMiniBarToggle;
}

function _positionMiniBarToggle(toolbox, toggle) {
    const applyPosition = () => {
        if (!toolbox.isConnected || !toggle.isConnected || toolbox._wosaiMiniBarToggle !== toggle) return;
        const rect = toolbox.getBoundingClientRect();
        const size = toggle.getBoundingClientRect().width || 30;
        const gap = Number.parseFloat(getComputedStyle(document.documentElement)
            .getPropertyValue("--ws-hk-mini-compact-gap")) || 8;
        const fitsLeft = rect.left - gap >= size;
        const fitsRight = window.innerWidth - rect.right - gap >= size;
        // Prefer the left edge so More and its popup remain clear.  If that
        // would clip at the viewport edge, flip to the right and match the
        // collapse arrow to the actual side.
        const side = fitsLeft || !fitsRight ? "left" : "right";
        const left = side === "left" ? rect.left - size - gap : rect.right + gap;
        const top = rect.top + rect.height / 2 - size / 2;
        const maxLeft = Math.max(gap, window.innerWidth - size - gap);
        const maxTop = Math.max(gap, window.innerHeight - size - gap);
        toggle.style.left = `${Math.round(Math.min(maxLeft, Math.max(gap, left)))}px`;
        toggle.style.top = `${Math.round(Math.min(maxTop, Math.max(gap, top)))}px`;
        toggle.dataset.side = side;
        if (toggle.dataset.state === "expanded") {
            toggle.innerHTML = MINI_ICON[side === "left" ? "restoreLeft" : "restoreRight"];
        }
        toggle.setAttribute("data-wosai-mini-positioned", "");
    };

    if (toggle.hasAttribute("data-wosai-mini-positioned")) {
        applyPosition();
        return;
    }
    if (toggle._wosaiMiniPositionQueued) return;
    toggle._wosaiMiniPositionQueued = true;
    // ComfyUI settles the native selection toolbar's position on the next
    // render pass.  Keep the new trigger invisible until that position is
    // stable, so it never appears at a stale coordinate then slides upward.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        toggle._wosaiMiniPositionQueued = false;
        applyPosition();
    }));
}

function _syncMiniBarCompactMode() {
    if (!document.body) return;
    const compactEnabled = _isMiniBarCompactMode();
    const suppressed = _isTitleNoteMiniBarSelection();
    document.documentElement?.toggleAttribute("data-wosai-mini-compact-mode", compactEnabled);
    const signature = _miniBarSelectionSignature();
    document.querySelectorAll('[data-testid="selection-toolbox"]').forEach((toolbox) => {
        toolbox.toggleAttribute("data-wosai-mini-suppressed", suppressed);
        if (suppressed) {
            toolbox.removeAttribute("data-wosai-mini-compact");
            toolbox.removeAttribute("data-wosai-mini-expanded");
            _removeMiniBarToggle(toolbox);
            return;
        }
        if (!signature || !compactEnabled) {
            toolbox.removeAttribute("data-wosai-mini-compact");
            toolbox.removeAttribute("data-wosai-mini-expanded");
            if (!compactEnabled) {
                toolbox.removeAttribute("data-wosai-mini-hidden");
                toolbox.removeAttribute("data-wosai-mini-hidden-selection");
            }
            _removeMiniBarToggle(toolbox);
            return;
        }

        const expanded = _miniBarExpanded;
        toolbox.toggleAttribute("data-wosai-mini-compact", !expanded);
        toolbox.toggleAttribute("data-wosai-mini-expanded", expanded);
        if (expanded) toolbox.removeAttribute("data-wosai-mini-hidden");
        const toggle = _miniBarToggle(toolbox);
        toggle.dataset.state = expanded ? "expanded" : "compact";
        toggle.setAttribute("data-theme", getGlassTheme());
        toggle.setAttribute("aria-label", expanded ? t("menus.hubBar.compact", "Collapse MiniBar") : t("menus.hubBar.expand", "Expand MiniBar"));
        toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
        toggle.innerHTML = MINI_ICON[expanded ? "restoreLeft" : "compact"];
        _positionMiniBarToggle(toolbox, toggle);
    });

    document.querySelectorAll(".wosai-mini-compact-toggle").forEach((toggle) => {
        const owner = [...document.querySelectorAll('[data-testid="selection-toolbox"]')]
            .find((toolbox) => toolbox._wosaiMiniBarToggle === toggle);
        if (!owner) toggle.remove();
    });
}

function _installMiniBarPositionSync() {
    if (_miniBarPositionListenerInstalled) return;
    _miniBarPositionListenerInstalled = true;
    _miniBarPositionListener = () => requestAnimationFrame(_syncMiniBarCompactMode);
    window.addEventListener("resize", _miniBarPositionListener, { passive: true });
    window.addEventListener("scroll", _miniBarPositionListener, true);
}

function _syncMiniBarGlassTheme(theme = getGlassTheme()) {
    document.querySelectorAll('[data-wosai-mini-surface]').forEach((surface) => {
        surface.setAttribute("data-theme", theme);
    });
    document.querySelectorAll(".wosai-mini-compact-toggle").forEach((toggle) => {
        toggle.setAttribute("data-theme", theme);
    });
}

function _installMiniBarGlassTheme() {
    if (_miniBarGlassListenerInstalled) return;
    _miniBarGlassListenerInstalled = true;
    _offMiniBarGlassChange = onGlassChange((theme) => _syncMiniBarGlassTheme(theme));
}

function _selectedMiniBarItems() {
    const canvas = app.canvas;
    const selectedItems = canvas?.selectedItems;
    if (selectedItems && typeof selectedItems[Symbol.iterator] === "function") {
        const items = [...selectedItems];
        if (items.length) return items;
    }
    return Object.values(canvas?.selected_nodes || {});
}

function _miniBarSelectionSignature() {
    return _selectedMiniBarItems()
        .map((item, index) => `${item?.constructor?.name || "item"}:${item?.id ?? index}`)
        .sort()
        .join("|");
}

function _isTitleNoteMiniBarSelection() {
    return _selectedMiniBarItems().some((item) => item?.type === "WOSAI_TitleNote");
}

function _restoreMiniBarsForSelectionChange() {
    const current = _miniBarSelectionSignature();
    document.querySelectorAll('[data-wosai-mini-hidden]').forEach((toolbox) => {
        if (toolbox.getAttribute("data-wosai-mini-hidden-selection") === current) return;
        toolbox.removeAttribute("data-wosai-mini-hidden");
        toolbox.removeAttribute("data-wosai-mini-hidden-selection");
    });
    _syncMiniBarCompactMode();
}

function _queueMiniBarSelectionRestore() {
    requestAnimationFrame(() => requestAnimationFrame(() => {
        _restoreMiniBarsForSelectionChange();
        // 选区变化会让 Vue 重建 selection-toolbox 的按钮：新按钮没有 caption /
        // 去重标记。必须在两帧后重新 skin + 去重，否则颜色无中文、对齐入口复活。
        // 见真机证据：初次注册时的单次调用早于按钮渲染。
        _applySelectionToolboxCaptions();
    }));
}

function _installMiniBarSelectionRestore() {
    if (_miniBarSelectionRestoreInstalled) return;
    _miniBarSelectionRestoreInstalled = true;
    document.addEventListener("pointerup", _queueMiniBarSelectionRestore, true);
    document.addEventListener("keyup", _queueMiniBarSelectionRestore, true);
}

function _hideMiniBarAfterAction(button) {
    const toolbox = button.closest?.('[data-testid="selection-toolbox"]');
    if (!toolbox) return;
    toolbox.setAttribute("data-wosai-mini-hidden-selection", _miniBarSelectionSignature());
    toolbox.setAttribute("data-wosai-mini-hidden", "");
    // Actions such as Color may need the current native bar out of the way,
    // but they must not discard the user's explicit "keep MiniBar expanded"
    // choice.  A later node selection restores the bar in that same session.
    if (!_isMiniBarCompactMode() || !_miniBarExpanded) {
        requestAnimationFrame(_syncMiniBarCompactMode);
    }
}

// HUD（ColorBar 配色 / 节点 / 对齐等弹出菜单）打开时调用：把选中节点上方
// 的操作栏整体隐藏，避免弹出菜单与下方操作栏互相遮挡。关闭弹出菜单时再恢复。
// 与 _hideMiniBarAfterAction 的区别：后者按「动作完成」语义隐藏（关闭后保持
// 隐藏），本函数按「弹出态」语义隐藏（关闭后立即恢复），且覆盖了原生取色器
// 之外的所有 HUD 触发路径。
function _hideMiniBarForPopup(reason = "default") {
    if (reason) _popupHideReasons.add(reason);
    document.querySelectorAll('[data-testid="selection-toolbox"]').forEach((toolbox) => {
        if (toolbox.hasAttribute("data-wosai-mini-suppressed")) return;
        if (toolbox.hasAttribute("data-wosai-mini-popup-hidden")) return;
        toolbox.setAttribute("data-wosai-mini-popup-hidden", "");
    });
    // The compact toggle is a body-fixed sibling; hide it as well so it does
    // not linger on top of the popup.
    document.querySelectorAll(".wosai-mini-compact-toggle").forEach((toggle) => {
        toggle.setAttribute("data-wosai-mini-popup-hidden", "");
    });
}

function _restoreMiniBarsAfterPopup(reason = "default") {
    if (reason) _popupHideReasons.delete(reason);
    if (_popupHideReasons.size > 0) return;
    document.querySelectorAll('[data-testid="selection-toolbox"][data-wosai-mini-popup-hidden]')
        .forEach((toolbox) => toolbox.removeAttribute("data-wosai-mini-popup-hidden"));
    document.querySelectorAll(".wosai-mini-compact-toggle[data-wosai-mini-popup-hidden]")
        .forEach((toggle) => toggle.removeAttribute("data-wosai-mini-popup-hidden"));
    _syncMiniBarCompactMode();
}

// 导出供 color-bar.js 在 HUD 弹出 / 关闭时显式隐藏与恢复操作栏。
export function hideMiniBarForPopup() { _hideMiniBarForPopup(); }
export function restoreMiniBarsAfterPopup() { _restoreMiniBarsAfterPopup(); }

// 原生 ComfyUI 颜色选择器（ColorPickerButton）没有 data-testid，也不走
// color-bar.js 的 HUD。监听其弹窗容器的出现/消失，同步操作栏显隐。
const NATIVE_COLOR_PICKER_REASON = "nativeColor";
let _nativeColorObserver = null;
let _nativeColorSyncQueued = false;

function _isNativeColorPickerOpen(toolbox) {
    // ComfyUI 1.58.5 起 testid 落在 PrimeVue 组件包装层，不保证直接是 button。
    const marker = toolbox.querySelector('[data-testid="color-picker-button"]');
    const button = marker ? (_buttonAnchor(marker) || marker) : null;
    if (!button) return false;
    // Modern ComfyUI toggles the inline popup via component state; the button
    // may expose aria-expanded when it is implemented as a menu trigger.
    if (button.getAttribute("aria-expanded") === "true") return true;
    const wrapper = button.closest(".relative");
    if (!wrapper) return false;
    const popup = wrapper.querySelector(":scope > .absolute");
    if (!popup) return false;
    // The popup is rendered conditionally, so presence means open. Guard
    // against a hidden state just in case future versions use display:none.
    return popup.offsetParent !== null && getComputedStyle(popup).visibility !== "hidden";
}

function _syncNativeColorPickerPopupState() {
    let anyOpen = false;
    document.querySelectorAll('[data-testid="selection-toolbox"]').forEach((toolbox) => {
        if (_isNativeColorPickerOpen(toolbox)) anyOpen = true;
    });
    if (anyOpen) _hideMiniBarForPopup(NATIVE_COLOR_PICKER_REASON);
    else _restoreMiniBarsAfterPopup(NATIVE_COLOR_PICKER_REASON);
}

// ComfyUI mounts the whole Vue app under document.body, so body churns with
// childList mutations while the canvas loads. Mirror the existing _tooltipObserver
// and coalesce rapid mutations into a single per-frame pass; otherwise the
// synchronous _syncNativeColorPickerPopupState runs on every mutation and pins
// the main thread (canvas freeze on load).
function _queueNativeColorSync() {
    if (_nativeColorSyncQueued) return;
    _nativeColorSyncQueued = true;
    requestAnimationFrame(() => {
        _nativeColorSyncQueued = false;
        _syncNativeColorPickerPopupState();
    });
}

function _observeNativeColorPicker() {
    if (_nativeColorObserver || !document.body) return;
    _nativeColorObserver = new MutationObserver(() => _queueNativeColorSync());
    _nativeColorObserver.observe(document.body, { childList: true, subtree: true });
}

function _ensureSelectionToolboxCaptions() {
    _installMiniBarGlassTheme();
    _installMiniBarSelectionRestore();
    _installMiniBarPositionSync();
    _observeNativeColorPicker();
    if (document.getElementById("wosai-selection-toolbox-captions")) return;
    const style = document.createElement("style");
    style.id = "wosai-selection-toolbox-captions";
    style.textContent = `
        button[data-wosai-mini-skinned] {
            position:relative!important;
            overflow:visible!important;
            width:var(--ws-hk-mini-button-width)!important;
            min-width:var(--ws-hk-mini-button-width)!important;
            height:var(--ws-hk-mini-button-height)!important;
            padding:0!important;
            border:0!important;
            background:transparent!important;
            color:var(--ws-text-secondary)!important;
            border-radius:var(--ws-hk-mini-button-radius)!important;
            transition:color .15s!important;
        }
        button[data-wosai-mini-skinned]:hover {
            background:transparent!important;
            color:var(--ws-accent)!important;
        }
        button[data-wosai-mini-skinned]::before {
            content:"";
            position:absolute;
            left:50%;
            top:var(--ws-hk-mini-icon-bg-top);
            width:var(--ws-hk-btn-size);
            height:var(--ws-hk-btn-size);
            transform:translateX(-50%);
            border-radius:var(--ws-radius-full);
            background:var(--ws-gt-btn-bg-dark);
            transition:background .15s,transform .12s;
            pointer-events:none;
        }
        button[data-wosai-mini-skinned]:hover::before {
            background:var(--ws-hk-btn-hover-bg-dark);
            transform:translateX(-50%) scale(1.1);
        }
        button[data-wosai-mini-skinned]:active::before {
            transform:translateX(-50%) scale(.94);
        }
        [data-wosai-mini-bar] {
            height:var(--ws-hk-mini-bar-height)!important;
            min-height:var(--ws-hk-mini-bar-height)!important;
            max-height:var(--ws-hk-mini-bar-height)!important;
            padding-left:var(--ws-hk-mini-bar-padding-x)!important;
            padding-right:var(--ws-hk-mini-bar-padding-x)!important;
            box-sizing:border-box!important;
            align-items:center!important;
            border-radius:var(--ws-hk-bar-radius)!important;
            transform-origin:left center;
            transition:none!important;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-compact] [data-wosai-mini-bar],
        html[data-wosai-mini-compact-mode] [data-testid="selection-toolbox"]:not([data-wosai-mini-expanded]) [data-wosai-mini-bar] {
            opacity:0;
            transform:none;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-expanded] [data-wosai-mini-bar] {
            opacity:1;
            transform:none;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface] {
            overflow:visible!important;
            border-radius:var(--ws-hk-bar-radius)!important;
            background:var(--ws-gt-glass-dark)!important;
            border:var(--ws-gt-border-dark)!important;
            box-shadow:var(--ws-gt-shadow-dark)!important;
            backdrop-filter:var(--ws-gt-blur)!important;
            -webkit-backdrop-filter:var(--ws-gt-blur)!important;
            color-scheme:dark;
            transition:background .18s ease,border-color .18s ease,box-shadow .18s ease;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-hidden] {
            opacity:0!important;
            pointer-events:none!important;
        }
        /* Use visibility instead of opacity because the native color picker
           popup is a child of the selection-toolbox. Opacity would hide the
           popup along with the bar; visibility can be overridden by the popup
           itself, so the bar disappears while the color menu stays visible. */
        [data-testid="selection-toolbox"][data-wosai-mini-popup-hidden] {
            visibility:hidden!important;
        }
        /* Keep the native ComfyUI color picker popup and its contents visible
           even though its parent toolbox is hidden. */
        [data-testid="selection-toolbox"][data-wosai-mini-popup-hidden] button[data-testid="color-picker-button"] ~ .absolute,
        [data-testid="selection-toolbox"][data-wosai-mini-popup-hidden] button[data-testid="color-picker-button"] ~ .absolute *,
        [data-testid="selection-toolbox"][data-wosai-mini-popup-hidden] [data-testid="color-picker-button"] ~ .absolute,
        [data-testid="selection-toolbox"][data-wosai-mini-popup-hidden] [data-testid="color-picker-button"] ~ .absolute * {
            visibility:visible!important;
            opacity:1!important;
            pointer-events:auto!important;
        }
        /* 对齐入口去重：AusBoss 的英文弱面板 + ComfyUI 原生 ArrangeButton
           都与 WOSAI 中文对齐面板（能力超集）重复。隐藏重复入口，只留一个可信来源。 */
        [data-testid="selection-toolbox"] button[data-wosai-dedupe-align],
        /* 原生 GroupSelectedNodes（译名"框选节点"）与 WOSAI 分组同源同能力，
           一功能一入口：隐藏原生那颗，只留 WOSAI 分组。 */
        [data-testid="selection-toolbox"] button[data-wosai-dedupe-group],
        [data-testid="selection-toolbox"] button:has(.ausboss-line-up-icon),
        /* AusBoss 面板本身挂在 body 上：入口按钮虽已隐藏但 DOM 仍在，
           命令面板仍可打开它。面板级兜底隐藏，确保「一功能一入口」。 */
        body > .ausboss-line-up {
            display:none!important;
        }
        .wosai-mini-compact-toggle[data-wosai-mini-popup-hidden] {
            visibility:hidden!important;
            pointer-events:none!important;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-suppressed] {
            display:none!important;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-compact] {
            opacity:0!important;
            pointer-events:none!important;
        }
        html[data-wosai-mini-compact-mode] [data-testid="selection-toolbox"]:not([data-wosai-mini-expanded]) {
            opacity:0!important;
            pointer-events:none!important;
        }
        .wosai-mini-compact-toggle {
            position:fixed;
            z-index:var(--ws-z-hud);
            display:grid;
            place-items:center;
            width:var(--ws-hk-mini-compact-size);
            min-width:var(--ws-hk-mini-compact-size);
            height:var(--ws-hk-mini-compact-size);
            padding:0;
            border:var(--ws-gt-border-dark);
            border-radius:var(--ws-radius-full);
            background:var(--ws-gt-glass-dark);
            box-shadow:var(--ws-gt-shadow-dark);
            backdrop-filter:var(--ws-gt-blur);
            -webkit-backdrop-filter:var(--ws-gt-blur);
            color:var(--ws-text-secondary);
            cursor:pointer;
            pointer-events:auto!important;
            visibility:hidden;
            transition:none!important;
        }
        .wosai-mini-compact-toggle[data-wosai-mini-positioned] {
            visibility:visible;
        }
        .wosai-mini-compact-toggle:hover {
            color:var(--ws-accent);
            background:var(--ws-hk-btn-hover-bg-dark);
        }
        .wosai-mini-compact-toggle svg {
            width:var(--ws-hk-mini-compact-icon-size);
            height:var(--ws-hk-mini-compact-icon-size);
            display:block;
        }
        [data-theme="light"] ~ .wosai-mini-compact-toggle,
        .wosai-mini-compact-toggle[data-theme="light"] {
            background:var(--ws-gt-glass-light);
            border:var(--ws-gt-border-light);
            box-shadow:var(--ws-gt-shadow-light);
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface][data-theme="light"] {
            background:var(--ws-gt-glass-light)!important;
            border:var(--ws-gt-border-light)!important;
            box-shadow:var(--ws-gt-shadow-light)!important;
            color-scheme:light;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface][data-theme="light"] button[data-wosai-mini-skinned]:hover {
            background:transparent!important;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface][data-theme="light"] button[data-wosai-mini-skinned]::before {
            background:var(--ws-gt-btn-bg-light);
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface][data-theme="light"] button[data-wosai-mini-skinned]:hover::before {
            background:var(--ws-hk-btn-hover-bg-light);
        }
        button[data-wosai-mini-skinned] > .wosai-mini-original-visual {
            opacity:0!important;
            pointer-events:none!important;
        }
        .wosai-mini-native-icon {
            position:absolute;
            left:50%;
            top:var(--ws-hk-mini-icon-top);
            width:var(--ws-hk-icon-size);
            height:var(--ws-hk-icon-size);
            transform:translateX(-50%);
            z-index:1;
            transition:transform .12s,color .15s;
            pointer-events:none;
        }
        button[data-wosai-mini-skinned]:hover .wosai-mini-native-icon {
            transform:translateX(-50%) scale(1.1);
        }
        button[data-wosai-mini-skinned]:active .wosai-mini-native-icon {
            transform:translateX(-50%) scale(.94);
        }
        .wosai-mini-native-icon svg { width:100%;height:100%;display:block; }
        button[data-wosai-mini-action="color"] .wosai-mini-native-icon { width:var(--ws-hk-icon-size);height:var(--ws-hk-icon-size); }
        button[data-wosai-mini-action="more"] { width:var(--ws-hk-mini-more-width)!important;min-width:var(--ws-hk-mini-more-width)!important; }
        button[data-wosai-mini-action="more"]::before {
            top:50%;transform:translate(-50%,-50%);
        }
        button[data-wosai-mini-action="more"]:hover::before {
            transform:translate(-50%,-50%) scale(1.1);
        }
        button[data-wosai-mini-action="more"]:active::before {
            transform:translate(-50%,-50%) scale(.94);
        }
        button[data-wosai-mini-action="more"] .wosai-mini-native-icon {
            top:50%;width:var(--ws-hk-mini-more-icon-size);height:var(--ws-hk-mini-more-icon-size);transform:translate(-50%,-50%);
        }
        button[data-wosai-mini-action="more"]:hover .wosai-mini-native-icon {
            transform:translate(-50%,-50%) scale(1.1);
        }
        button[data-wosai-mini-action="more"]:active .wosai-mini-native-icon {
            transform:translate(-50%,-50%) scale(.94);
        }
        button[data-wosai-mini-caption]::after {
            content:attr(data-wosai-mini-caption);
            position:absolute;
            left:50%;
            bottom:var(--ws-hk-mini-caption-bottom);
            transform:translateX(-50%);
            color:var(--ws-text-secondary);
            font:var(--ws-hk-caption-weight) var(--ws-hk-caption-size)/1 var(--ws-font-family);
            white-space:nowrap;
            pointer-events:none;
        }
        /* 第三方扩展注入的命令按钮（未 skin）：保证图注锚定在按钮自身且不被裁切 */
        [data-testid="selection-toolbox"] button[data-wosai-mini-caption]:not([data-wosai-mini-skinned]):not([data-wosai-mini-captioned]) {
            position:relative;
            overflow:visible;
        }
        /* 第三方命令标签普遍很长（如「在 PS 中显示参数」）：图注限宽到按钮宽度并省略，
           否则会压到相邻按钮的图注；完整文案保留在悬停提示（aria-label）里。 */
        [data-testid="selection-toolbox"] button[data-wosai-mini-action="third-party"]::after,
        [data-testid="selection-toolbox"] button[data-wosai-mini-caption]:not([data-wosai-mini-skinned]):not([data-wosai-mini-captioned])::after {
            max-width:var(--ws-hk-mini-button-width);
            overflow:hidden;
            text-overflow:ellipsis;
        }
        /* 「隐藏第三方工具箱命令」开关：只隐藏，不改动第三方按钮自身结构 */
        [data-testid="selection-toolbox"] button[data-wosai-third-party-hidden] {
            display:none!important;
        }
        /* The native Arrange split-button owns its icon geometry and click
           targets. Keep its layout intact; only align its visual treatment. */
        button[data-wosai-mini-captioned] {
            position:relative!important;
            overflow:visible!important;
            width:var(--ws-hk-mini-button-width)!important;
            min-width:var(--ws-hk-mini-button-width)!important;
            height:var(--ws-hk-mini-button-height)!important;
            padding:0!important;
            border:0!important;
            background:transparent!important;
            color:var(--ws-text-secondary)!important;
            border-radius:var(--ws-hk-mini-button-radius)!important;
            box-shadow:none!important;
            transform:none!important;
            transition:color .15s!important;
        }
        button[data-wosai-mini-captioned]:hover {
            background:transparent!important;
            color:var(--ws-accent)!important;
        }
        button[data-wosai-mini-captioned]::before {
            content:"";
            position:absolute;
            left:50%;
            top:var(--ws-hk-mini-icon-bg-top);
            width:var(--ws-hk-btn-size);
            height:var(--ws-hk-btn-size);
            transform:translateX(-50%);
            border-radius:var(--ws-radius-full);
            background:var(--ws-gt-btn-bg-dark);
            pointer-events:none;
        }
        button[data-wosai-mini-captioned] > .wosai-mini-arrange-original {
            opacity:0!important;
        }
        .wosai-mini-arrange-icon {
            position:absolute;
            left:50%;
            top:var(--ws-hk-mini-icon-top);
            width:var(--ws-hk-icon-size);
            height:var(--ws-hk-icon-size);
            transform:translateX(-50%);
            z-index:1;
            pointer-events:none;
        }
        .wosai-mini-arrange-icon svg {
            width:100%;
            height:100%;
            display:block;
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface][data-theme="light"] button[data-wosai-mini-captioned]::before {
            background:var(--ws-gt-btn-bg-light);
        }
        button[data-wosai-mini-captioned]::after {
            bottom:var(--ws-hk-mini-caption-bottom)!important;
            transform:translateX(-50%);
        }
        button[data-wosai-mini-captioned]:hover::before {
            background:var(--ws-hk-btn-hover-bg-dark);
        }
        [data-testid="selection-toolbox"][data-wosai-mini-surface][data-theme="light"] button[data-wosai-mini-captioned]:hover::before {
            background:var(--ws-hk-btn-hover-bg-light);
        }
        @media (prefers-reduced-motion:reduce) {
            [data-wosai-mini-bar],
            .wosai-mini-compact-toggle { transition:none!important; }
        }
        [data-wosai-mini-arrange-surface] {
            background:transparent!important;
            border:0!important;
            box-shadow:none!important;
        }
    `;
    document.head.appendChild(style);
}

function _applySelectionToolboxCaptions() {
    _ensureSelectionToolboxCaptions();
    for (const commandId of CAPTIONED_COMMANDS) {
        const icon = _commandIcons.get(commandId);
        const label = _commandTooltips.get(commandId);
        const iconToken = String(icon || "").split(/\s+/).find((token) => token.startsWith("pi-"));
        if (!iconToken || !label) continue;
        document.querySelectorAll(`.${iconToken}`).forEach((iconEl) => {
            const button = _buttonAnchor(iconEl);
            if (!button || !_isSelectionToolboxElement(button)) return;
            let actionKey = COMMAND_MINI_ACTIONS[commandId];
            let actionLabel = label;
            if (actionKey === "collapse" && window.__wosaiCollapseAction?.() === "expand") {
                actionKey = "expand";
                actionLabel = t("menus.layoutToolkit.expandLabel");
            }
            if (actionKey) _skinMiniButton(button, actionKey, actionLabel);
            else if (!_skinExtraMiniButton(button, commandId, label)) button.setAttribute("data-wosai-mini-caption", label);
        });
    }
    _applyNativeSelectionToolboxCaptions();
}

function _skinMiniButton(button, key, label, svg) {
    const markup = svg || MINI_ICON[key];
    if (!button || !markup) return;
    button.setAttribute("data-wosai-mini-skinned", "");
    button.setAttribute("data-wosai-mini-action", key);
    if (label) button.setAttribute("data-wosai-mini-caption", label);
    else button.removeAttribute("data-wosai-mini-caption");
    if (label && !button.getAttribute("aria-label")) button.setAttribute("aria-label", label);

    let icon = button.querySelector(":scope > .wosai-mini-native-icon");
    if (!icon) {
        [...button.children].forEach((child) => child.classList.add("wosai-mini-original-visual"));
        icon = document.createElement("span");
        icon.className = "wosai-mini-native-icon";
        icon.setAttribute("aria-hidden", "true");
        button.appendChild(icon);
    }
    if (icon.dataset.wosaiMiniIcon !== key) {
        icon.dataset.wosaiMiniIcon = key;
        icon.innerHTML = markup;
    }
    if (AUTO_HIDE_MINI_ACTIONS.has(key) && !button.hasAttribute("data-wosai-mini-auto-hide")) {
        button.setAttribute("data-wosai-mini-auto-hide", "");
        button.addEventListener("click", () => requestAnimationFrame(() => _hideMiniBarAfterAction(button)));
    }
}

/**
 * 扩展命令的通用 skin 兜底：命令自带 svg 时按同款 42×58 布局渲染。
 * 未命中时返回 false，调用方仍回落到纯图注（保持旧行为）。
 */
function _skinExtraMiniButton(button, commandId, label) {
    const svg = _extraSvgs.get(commandId);
    if (!svg) return false;
    _skinMiniButton(button, commandId.slice(EXTRA_COMMAND_PREFIX.length), label, svg);
    return true;
}

function _captionNativeMiniButton(button, label) {
    if (!button || !label) return;
    button.setAttribute("data-wosai-mini-captioned", "");
    button.setAttribute("data-wosai-mini-caption", label);
    if (!button.getAttribute("aria-label")) button.setAttribute("aria-label", label);
    const splitSurface = button.closest?.('[class*="splitbutton" i],[data-pc-name="splitbutton" i]');
    splitSurface?.setAttribute("data-wosai-mini-arrange-surface", "");

    let icon = button.querySelector(":scope > .wosai-mini-arrange-icon");
    if (!icon) {
        [...button.children].forEach((child) => child.classList.add("wosai-mini-arrange-original"));
        icon = document.createElement("span");
        icon.className = "wosai-mini-arrange-icon";
        icon.setAttribute("aria-hidden", "true");
        button.appendChild(icon);
    }
    icon.innerHTML = MINI_ICON.arrange;
}

function _nativeMiniButtonLabel(button) {
    return [
        button?.getAttribute?.("aria-label"),
        button?.getAttribute?.("data-tooltip"),
        button?.getAttribute?.("data-p-tooltip"),
        button?.getAttribute?.("title"),
    ].find((label) => String(label || "").trim())?.trim() || "";
}

function _selectionToolboxContent(toolbox) {
    return toolbox.querySelector('[data-pc-section="content"],.p-panel-content') || toolbox;
}

/**
 * 双路定位原生工具按钮：testId 优先（组件包装层也认），iconClass 兜底。
 * ComfyUI 1.58.x 的 Button 组件 inheritAttrs:false，data-testid 不一定落在
 * <button> 上；只靠 testId→closest(button) 会静默失效。图标 <i> 一定在按钮
 * 内部（源码已核实全部原生按钮），故 icon→closest(button) 是可靠回退。
 */
function _findNativeToolboxButton(toolbox, action) {
    const buttons = [...toolbox.querySelectorAll("button,[role='button']")];
    if (action.testId) {
        const marked = toolbox.querySelector(`[data-testid="${action.testId}"]`);
        const anchor = marked
            ? (_buttonAnchor(marked)
                || (marked.matches?.("button,[role='button']") ? marked : null))
            : null;
        if (anchor) return anchor;
    }
    if (action.ariaLabelKey) {
        // 颜色按钮：真机 aria-label 随界面语言变化且与 nativeColor 文案一致
        // （zh=颜色 / en=Color）。只认按钮自身 aria，不碰弹窗色块。
        const wanted = t(`menus.layoutToolkit.${action.ariaLabelKey}`);
        const byAria = buttons.find((b) => (b.getAttribute("aria-label") || "").trim() === wanted);
        if (byAria) return byAria;
        // 结构兜底：pi-circle-fill + chevron-down 同处一个按钮；弹窗色块只有
        // 单个 pi-circle-fill，不会同时带 chevron-down，故不会误命中。
        const byShape = buttons.find((b) =>
            b.querySelector("i.pi.pi-circle-fill") && b.querySelector(".icon-\\[lucide--chevron-down\\]"));
        if (byShape) return byShape;
    }
    if (action.iconClass) {
        const icon = [...toolbox.querySelectorAll("i")]
            .find((el) => el.classList.contains(action.iconClass));
        return _buttonAnchor(icon);
    }
    return null;
}

function _applyNativeSelectionToolboxCaptions() {
    _restoreMiniBarsForSelectionChange();
    document.querySelectorAll('[data-testid="selection-toolbox"]').forEach((toolbox) => {
        toolbox.setAttribute("data-wosai-mini-surface", "");
        toolbox.setAttribute("data-theme", getGlassTheme());
        _selectionToolboxContent(toolbox).setAttribute("data-wosai-mini-bar", "");
        for (const action of NATIVE_MINI_ACTIONS) {
            const button = _findNativeToolboxButton(toolbox, action);
            if (button) {
                const label = action.labelKey
                    ? t(`menus.layoutToolkit.${action.labelKey}`)
                    : "";
                _skinMiniButton(button, action.key, label);
            }
        }
        const frameButton = _findNativeToolboxButton(
            toolbox,
            { iconClass: "icon-[lucide--frame]" }
        );
        if (frameButton) _dedupeNativeGroupButton(frameButton);

        // 对齐入口去重（真机 DOM 证据驱动，2026-12-07）：
        //  - 第三方 AusBoss line-up 按钮（英文弱面板）
        //  - 原生「整理」按钮：aria=整理，图标 icon-[lucide--layout-dashboard]
        //    （旧版为 layout-grid；tooltip=将节点对齐为行和列，并使间距匀称）
        //  - 原生「对齐」按钮：aria=对齐，图标 icon-[lucide--align-start-vertical] + chevron-down
        // 三者都与 WOSAI 中文对齐面板重复，且面板是能力超集 ⇒ 只留 WOSAI 入口。
        // ⚠️ 不能用 aria 文案硬匹配：真机 WOSAI 自己 skin 过的按钮 aria 也是"对齐"，
        //    必须用图标 class 精确识别，且跳过已 skinned 的按钮。
        _dedupeAlignButtons(toolbox);
        _captionThirdPartyToolboxButtons(toolbox);
    });
}

/**
 * 给第三方扩展注入选区工具箱的命令按钮补图注（例如痕迹 AI 的 PS 桥接命令）。
 *
 * 这些按钮既不是原生按钮，也不在 WOSAI 的已知命令表里（图标是 lucide 类而非
 * pi-*），因此拿不到图注。这里只用按钮自带的 aria-label / tooltip 兜底补一份
 * 纯图注：不改结构、不拦截点击、不硬编码文案，语言跟随第三方自己的多语言。
 */
function _captionThirdPartyToolboxButtons(toolbox) {
    const hide = _isHideThirdPartyToolbox();
    for (const button of toolbox.querySelectorAll("button,[role='button']")) {
        if (!button.hasAttribute("data-wosai-third-party")) {
            if (button.hasAttribute("data-wosai-mini-skinned")
                || button.hasAttribute("data-wosai-mini-caption")
                || button.hasAttribute("data-wosai-mini-captioned")
                || button.hasAttribute("data-wosai-dedupe-align")
                || button.hasAttribute("data-wosai-dedupe-group")) continue;
            if ((button.textContent || "").trim()) continue;
            if (!_nativeMiniButtonLabel(button)) continue;
            button.setAttribute("data-wosai-third-party", "");
        }
        if (hide) {
            button.setAttribute("data-wosai-third-party-hidden", "");
            continue;
        }
        button.removeAttribute("data-wosai-third-party-hidden");
        if (button.hasAttribute("data-wosai-mini-skinned")
            || button.hasAttribute("data-wosai-mini-caption")) continue;
        const label = _nativeMiniButtonLabel(button);
        if (!label) continue;
        // 复用按钮自带图标走 WOSAI 的 42×58 布局，图注基线与其他按钮一致；
        // 拿不到图标时退回纯图注（CSS 伪元素，不改结构）。
        const icon = button.querySelector("i,svg,span[class*='icon-']");
        if (icon?.outerHTML) _skinMiniButton(button, "third-party", label, icon.outerHTML);
        else button.setAttribute("data-wosai-mini-caption", label);
    }
}

/**
 * 隐藏 ComfyUI 原生的「建组」按钮。
 *
 * 真机命令表证据（2026-12-07）：`icon-[lucide--frame]` 那颗按钮的 command 是
 * `Comfy.Graph.GroupSelectedNodes`，handler 就是 `new LGraphGroup()` + resizeTo
 * ——它建的是**分组**，不是"框选/适配视口"。中文界面把它译成「框选节点」，
 * 于是同一个能力在工具栏出现两次，其中一次名字还误导。
 * 与对齐入口同一处理原则：一功能一入口，保留 WOSAI 的分组（能力超集）。
 */
function _dedupeNativeGroupButton(button) {
    if (!button || button.hasAttribute("data-wosai-mini-skinned")) return;
    button.setAttribute("data-wosai-dedupe-group", "");
}

/**
 * 隐藏重复的原生对齐入口。图标 class 来自真机 dump（ComfyUI 1.58.x）：
 *   整理 = icon-[lucide--layout-dashboard]（旧版 layout-grid 一并兼容）
 *   对齐 = icon-[lucide--align-start-vertical]
 * AusBoss = .ausboss-line-up-icon
 * 用 class 而非 aria 文本，避免误伤 WOSAI 自己 skinned 的"对齐"按钮。
 */
function _dedupeAlignButtons(toolbox) {
    const DEDUPE_ICONS = [
        "icon-[lucide--layout-dashboard]",
        "icon-[lucide--layout-grid]",
        "icon-[lucide--align-start-vertical]",
    ];
    toolbox.querySelectorAll(".ausboss-line-up-icon").forEach((icon) => {
        const button = _buttonAnchor(icon)
            || (icon.matches?.("button,[role='button']") ? icon : null);
        if (button && !button.hasAttribute("data-wosai-mini-skinned")) {
            button.setAttribute("data-wosai-dedupe-align", "");
        }
    });
    for (const icon of toolbox.querySelectorAll("i")) {
        const cls = typeof icon.className === "string" ? icon.className : "";
        if (!DEDUPE_ICONS.some((name) => cls.includes(name))) continue;
        const button = _buttonAnchor(icon);
        if (button && !button.hasAttribute("data-wosai-mini-skinned")) {
            button.setAttribute("data-wosai-dedupe-align", "");
        }
    }
}

function _attributeValue(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function _tooltipAnchor(el) {
    return el?.closest?.("button,[role='button']") || el || null;
}

function _buttonAnchor(el) {
    return el?.closest?.("button,[role='button']") || null;
}

function _isSelectionToolboxElement(el) {
    for (let current = el; current && current !== document.body; current = current.parentElement) {
        const marker = [
            current.id,
            typeof current.className === "string" ? current.className : "",
            current.getAttribute?.("data-testid"),
            current.getAttribute?.("data-pc-name"),
        ].filter(Boolean).join(" ");
        if (/selection.*(?:tool|box)|(?:tool|box).*selection/i.test(marker)) return true;
    }
    return false;
}

function _labelTooltipForElement(anchor) {
    const labels = [
        anchor.getAttribute?.("aria-label"),
        anchor.getAttribute?.("data-tooltip"),
        anchor.getAttribute?.("data-p-tooltip"),
        anchor.getAttribute?.("title"),
        anchor.textContent,
    ].filter(Boolean).map((value) => String(value).trim());
    for (const [commandId, tooltip] of _commandTooltips) {
        if (!labels.includes(tooltip)) continue;
        // The concise WOSAI labels are the final fallback for frontend builds
        // that expose neither an id nor a toolbox container in the DOM.
        anchor.setAttribute(TOOLTIP_MARK, commandId);
        return { anchor, text: tooltip };
    }
    return null;
}

function _iconTooltipForElement(anchor) {
    const classes = new Set();
    [anchor, ...(anchor.querySelectorAll?.("[class]") || [])].forEach((el) => {
        const value = typeof el.className === "string" ? el.className : el.className?.baseVal;
        String(value || "").split(/\s+/).filter(Boolean).forEach((name) => classes.add(name));
    });
    for (const [commandId, icon] of _commandIcons) {
        const iconTokens = String(icon).split(/\s+/).filter((token) => token.startsWith("pi-"));
        if (!iconTokens.length || !iconTokens.every((token) => classes.has(token))) continue;
        const tooltip = _commandTooltips.get(commandId);
        if (!tooltip) continue;
        anchor.setAttribute(TOOLTIP_MARK, commandId);
        return { anchor, text: tooltip };
    }
    return null;
}

function _commandTooltipForElement(el) {
    const anchor = _tooltipAnchor(el);
    // Do not climb into the toolbox container. It can contain several native
    // actions and must never donate one WOSAI tooltip to all of its children.
    const markedId = anchor.getAttribute?.(TOOLTIP_MARK);
    if (_commandTooltips.has(markedId)) return { anchor, text: _commandTooltips.get(markedId) };
    const commandId = anchor.getAttribute?.("data-command-id") || anchor.getAttribute?.("data-command");
    if (_commandTooltips.has(commandId)) return { anchor, text: _commandTooltips.get(commandId) };
    return _labelTooltipForElement(anchor) || _iconTooltipForElement(anchor);
}

function _installInstantSelectionToolboxTooltips() {
    if (window.__wosaiSelectionToolboxInstantTipsInstalled) return;
    window.__wosaiSelectionToolboxInstantTipsInstalled = true;
    _instantPointerOver = (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const tip = _commandTooltipForElement(target);
        // Captioned mini-bar actions already expose their name below the
        // icon. Suppress the duplicate floating tip, whose native layout can
        // otherwise anchor it to a neighboring control.
        if (tip?.anchor?.hasAttribute("data-wosai-mini-caption")) {
            hideTip();
            return;
        }
        if (!tip || tip.anchor === _instantActiveAnchor) return;
        _instantActiveAnchor = tip.anchor;
        showTip(tip.anchor, tip.text);
    };
    _instantPointerOut = (event) => {
        if (!_instantActiveAnchor || _instantActiveAnchor.contains(event.relatedTarget)) return;
        _instantActiveAnchor = null;
        hideTip();
    };
    document.addEventListener("pointerover", _instantPointerOver, true);
    document.addEventListener("pointerout", _instantPointerOut, true);
}

function _disposeHubBarRuntime() {
    _tooltipObserver?.disconnect();
    _tooltipObserver = null;
    _nativeColorObserver?.disconnect();
    _nativeColorObserver = null;
    _popupHideReasons.clear();
    _tooltipRefreshQueued = false;
    _offHubBarLangChange?.();
    _offHubBarLangChange = null;
    _offMiniBarGlassChange?.();
    _offMiniBarGlassChange = null;
    _miniBarGlassListenerInstalled = false;
    if (_miniBarSelectionRestoreInstalled) {
        document.removeEventListener("pointerup", _queueMiniBarSelectionRestore, true);
        document.removeEventListener("keyup", _queueMiniBarSelectionRestore, true);
        _miniBarSelectionRestoreInstalled = false;
    }
    if (_instantPointerOver) {
        document.removeEventListener("pointerover", _instantPointerOver, true);
        _instantPointerOver = null;
    }
    if (_instantPointerOut) {
        document.removeEventListener("pointerout", _instantPointerOut, true);
        _instantPointerOut = null;
    }
    _instantActiveAnchor = null;
    _miniBarExpanded = false;
    document.querySelectorAll('[data-testid="selection-toolbox"]').forEach((toolbox) => {
        toolbox.removeAttribute("data-wosai-mini-compact");
        toolbox.removeAttribute("data-wosai-mini-expanded");
        toolbox.removeAttribute("data-wosai-mini-suppressed");
        _removeMiniBarToggle(toolbox);
    });
    document.documentElement?.removeAttribute("data-wosai-mini-compact-mode");
    if (_miniBarPositionListenerInstalled) {
        window.removeEventListener("resize", _miniBarPositionListener);
        window.removeEventListener("scroll", _miniBarPositionListener, true);
        _miniBarPositionListener = null;
        _miniBarPositionListenerInstalled = false;
    }
    delete window.__wosaiSelectionToolboxInstantTipsInstalled;
    if (window.__wosaiSetMiniBarCompactMode === _setMiniBarCompactMode) {
        delete window.__wosaiSetMiniBarCompactMode;
    }
    if (window.__wosaiSetHideThirdPartyToolbox === _setHideThirdPartyToolbox) {
        delete window.__wosaiSetHideThirdPartyToolbox;
    }
    hideTip();
}

function _applySelectionToolboxTooltips() {
    _tooltipRefreshQueued = false;
    if (!document.body || !_commandTooltips.size) return;

    for (const [commandId, tooltip] of _commandTooltips) {
        const value = _attributeValue(commandId);
        const selectors = [
            `[data-command-id="${value}"]`,
            `[data-command="${value}"]`,
            `[data-command-id*="${value}"]`,
            `[data-command*="${value}"]`,
        ].join(",");
        document.querySelectorAll(selectors).forEach((el) => {
            const anchor = _buttonAnchor(el);
            if (!anchor) return;
            anchor.setAttribute(TOOLTIP_MARK, commandId);
            // Do not hand the label back to the native tooltip system: it has
            // a visible delay. The capture-phase WOSAI tooltip is immediate.
            if (anchor.title === tooltip) anchor.removeAttribute("title");
        });
    }

    // ComfyUI releases differ in whether the command id is exposed as a data
    // attribute. If it is not, use the accessible label, but only inside its
    // native selection toolbox so unrelated controls are never annotated.
    document.querySelectorAll(TOOLBOX_ROOT_SELECTOR).forEach((root) => {
        root.querySelectorAll("button,[role='button']").forEach((button) => {
            const label = (button.getAttribute("aria-label") || button.textContent || "").trim();
            for (const [commandId, tooltip] of _commandTooltips) {
                if (label !== tooltip) continue;
                button.setAttribute(TOOLTIP_MARK, commandId);
                if (button.title === tooltip) button.removeAttribute("title");
                break;
            }
        });
    });
    _applySelectionToolboxCaptions();
}

function _queueTooltipRefresh() {
    if (_tooltipRefreshQueued) return;
    _tooltipRefreshQueued = true;
    requestAnimationFrame(_applySelectionToolboxTooltips);
}

function _registerSelectionToolboxTooltip(commandId, tooltip) {
    if (!commandId || !tooltip) return;
    _commandTooltips.set(commandId, tooltip);
    _installInstantSelectionToolboxTooltips();
    _queueTooltipRefresh();
    if (_tooltipObserver || !document.body) return;
    _tooltipObserver = new MutationObserver(_queueTooltipRefresh);
    _tooltipObserver.observe(document.body, { childList: true, subtree: true });
}

function _command(id, label, icon, handler) {
    _registerSelectionToolboxTooltip(id, label);
    _commandIcons.set(id, icon);
    CAPTIONED_COMMANDS.add(id);
    return { id, label, icon, function: handler };
}

/** 核心命令的当前语言文案（注册与语言切换刷新共用的单一来源）。 */
function _coreCommandLabels() {
    return {
        [CORE_COMMANDS.color]: t("menus.hubBar.color"),
        [CORE_COMMANDS.align]: t("menus.layoutToolkit.tabAlign"),
        [CORE_COMMANDS.node]: t("menus.layoutToolkit.tabNode"),
        [CORE_COMMANDS.replace]: t("menus.layoutToolkit.replaceNode"),
        [CORE_COMMANDS.collapse]: t("menus.layoutToolkit.collapseLabel"),
        [CORE_COMMANDS.clone]: t("menus.layoutToolkit.clone"),
        [CORE_COMMANDS.lock]: t("menus.layoutToolkit.lock"),
    };
}

/**
 * 语言切换后刷新命令文案。命令标签在注册时一次性求值并缓存到
 * _commandTooltips，若不刷新则切换语言后原生 MiniBar 的标题与即时
 * tooltip 仍停留在页面加载时的语言。
 */
function _refreshCommandLabels() {
    for (const [id, label] of Object.entries(_coreCommandLabels())) {
        if (label) _commandTooltips.set(id, label);
    }
    for (const entry of _extras().values()) {
        const label = t(entry.hubLabelKey || entry.labelKey || entry.id);
        if (label) _commandTooltips.set(`${EXTRA_COMMAND_PREFIX}${entry.id}`, label);
    }
    _queueTooltipRefresh();
}

function _extras() {
    if (!window[EXTRA_REGISTRY_KEY]) window[EXTRA_REGISTRY_KEY] = new Map();
    return window[EXTRA_REGISTRY_KEY];
}

async function _loadCoreModules(keys, action) {
    const loaded = new Map();
    try {
        for (const key of keys) {
            if (!_coreModuleLoads.has(key)) {
                const load = import(CORE_MODULE_URLS[key]).catch((error) => {
                    _coreModuleLoads.delete(key);
                    throw error;
                });
                _coreModuleLoads.set(key, load);
            }
            loaded.set(key, await _coreModuleLoads.get(key));
        }
        return loaded;
    } catch (error) {
        console.error(`[WOSAI MiniBar] Failed to load ${action} module`, error);
        return null;
    }
}

async function _openCoreAction(action) {
    if (action === "color" || action === "node") {
        let openHud = window.__wosaiOpenHud;
        if (typeof openHud !== "function" || (action === "node" && typeof window.__wosaiOpenAlignPanel !== "function")) {
            const keys = action === "node" ? ["node", "color"] : ["color"];
            const loaded = await _loadCoreModules(keys, action);
            openHud = window.__wosaiOpenHud || loaded?.get("color")?.openHud;
        }
        if (typeof openHud === "function") openHud(action);
        else quickToast(t(action === "color" ? "menus.hubBar.colorNotLoaded" : "menus.hubBar.nodeNotLoaded"));
        return;
    }
    if (action === "align") {
        let openAlign = window.__wosaiOpenAlignPanel;
        if (typeof openAlign !== "function") {
            const loaded = await _loadCoreModules(["node"], action);
            openAlign = window.__wosaiOpenAlignPanel || loaded?.get("node")?.openAlignPanel;
        }
        if (typeof openAlign === "function") openAlign({ anchorSelection: true });
        else quickToast(t("menus.hubBar.alignNotLoaded"));
        return;
    }
    if (action === "replace") {
        const nodes = getSelectedNodes();
        if (nodes.length !== 1) {
            quickToast(t("menus.layoutToolkit.selectSingleNode"));
            return;
        }
        let openReplace = window.__wosaiOpenReplacePicker;
        if (typeof openReplace !== "function") {
            const loaded = await _loadCoreModules(["node"], action);
            openReplace = window.__wosaiOpenReplacePicker || loaded?.get("node")?.openReplacePicker;
        }
        if (typeof openReplace === "function") openReplace(nodes[0]);
        else quickToast(t("menus.hubBar.replaceNotLoaded"));
        return;
    }
    const nodeActions = {
        collapse: ["applyCollapseToggle", "__wosaiApplyCollapseToggle"],
        clone: ["nodeClone", "__wosaiNodeClone"],
        lock: ["nodeLockToggle", "__wosaiNodeLockToggle"],
    };
    const [exportName, globalName] = nodeActions[action] || [];
    let handler = window[globalName];
    if (typeof handler !== "function") {
        const loaded = await _loadCoreModules(["node"], action);
        handler = window[globalName] || loaded?.get("node")?.[exportName];
    }
    if (typeof handler === "function") handler();
    else quickToast(t("menus.hubBar.nodeNotLoaded"));
}

async function _runExtraAction(id, event) {
    // autoConnect 有专属的 window 桥与懒加载模块；这条快捷路径必须只对
    // autoConnect 生效。此前它对任何 id 都取 window.__wosaiAutoConnect，
    // 导致后续新增的扩展命令（如 group）点了没反应、实际跑的是速联。
    if (id === "autoConnect") {
        let loaded = null;
        if (typeof window.__wosaiAutoConnect !== "function") {
            loaded = await _loadCoreModules(["autoConnect"], id);
        }
        const direct = window.__wosaiAutoConnect || loaded?.get("autoConnect")?.wosaiAutoConnectSelected;
        if (typeof direct === "function") {
            direct();
            return;
        }
        quickToast(t("menus.hubBar.linkNotLoaded"));
        return;
    }
    const entry = _extras().get(id);
    if (typeof entry?.onClick === "function") {
        entry.onClick(event);
    }
}

function _getSelectionToolboxCommands(selectedItem) {
    if (!selectedItem) return [];
    // TitleNote is a canvas annotation. Hovering it should never surface the
    // selection Mini Bar, even if it is currently selected with other items.
    if (_isTitleNoteMiniBarSelection()) return [];
    const nodes = getSelectedNodes();
    const groups = getSelectedGroups();
    const singleNode = nodes.length === 1 && groups.length === 0;
    const multipleNodes = nodes.length > 1 && groups.length === 0;
    const singleGroup = groups.length === 1;
    const commands = [CORE_COMMANDS.color];
    if (multipleNodes) commands.push(CORE_COMMANDS.align);
    commands.push(CORE_COMMANDS.node);
    if (singleNode) commands.push(CORE_COMMANDS.replace, CORE_COMMANDS.collapse);
    if (multipleNodes) commands.push(CORE_COMMANDS.clone, CORE_COMMANDS.collapse);
    if (singleGroup) commands.push(CORE_COMMANDS.lock);
    for (const extra of _extras().values()) {
        if (extra.selectionToolbox === false) continue;
        if (typeof extra.selectionToolbox === "function" && !extra.selectionToolbox({ selectedItem, nodes: getSelectedNodes() })) continue;
        commands.push(extra.commandId);
    }
    return commands;
}

function _registerCoreCommands() {
    if (window.__wosaiSelectionToolboxCoreRegistered === ADAPTER_VERSION || !app?.registerExtension) return;
    // A numeric owner version lets a fresh adapter replace commands created by
    // an older cached instance on the same page. Older builds stored `true`.
    window.__wosaiSelectionToolboxCoreRegistered = ADAPTER_VERSION;
    const labels = _coreCommandLabels();
    app.registerExtension({
        name: "WOSAI.SelectionToolbox",
        commands: [
            _command(CORE_COMMANDS.color, labels[CORE_COMMANDS.color], "pi pi-palette", () => _openCoreAction("color")),
            _command(CORE_COMMANDS.align, labels[CORE_COMMANDS.align], "pi pi-align-center", () => _openCoreAction("align")),
            _command(CORE_COMMANDS.node, labels[CORE_COMMANDS.node], "pi pi-box", () => _openCoreAction("node")),
            _command(CORE_COMMANDS.replace, labels[CORE_COMMANDS.replace], "pi pi-sync", () => _openCoreAction("replace")),
            _command(CORE_COMMANDS.collapse, labels[CORE_COMMANDS.collapse], "pi pi-window-minimize", () => _openCoreAction("collapse")),
            _command(CORE_COMMANDS.clone, labels[CORE_COMMANDS.clone], "pi pi-clone", () => _openCoreAction("clone")),
            _command(CORE_COMMANDS.lock, labels[CORE_COMMANDS.lock], "pi pi-lock", () => _openCoreAction("lock")),
        ],
        getSelectionToolboxCommands: _getSelectionToolboxCommands,
        remove() {
            _disposeHubBarRuntime();
        },
    });
    // 订阅语言变化：切换语言后刷新 MiniBar 的标题与即时 tooltip。
    _offHubBarLangChange ??= onLangChange(() => _refreshCommandLabels());
}

// Settings owns the persisted preference; this narrow bridge only updates the
// native selection toolbox presentation without replacing its actions.
window.__wosaiSetMiniBarCompactMode = _setMiniBarCompactMode;
window.__wosaiSetHideThirdPartyToolbox = _setHideThirdPartyToolbox;
document.documentElement?.toggleAttribute("data-wosai-mini-compact-mode", _isMiniBarCompactMode());

function _registerExtraCommand(def) {
    if (!def?.id || !app?.registerExtension) return;
    if (!window[EXTRA_REGISTERED_KEY]) window[EXTRA_REGISTERED_KEY] = new Set();
    if (window[EXTRA_REGISTERED_KEY].has(def.id)) return;
    window[EXTRA_REGISTERED_KEY].add(def.id);
    const commandId = `${EXTRA_COMMAND_PREFIX}${def.id}`;
    if (typeof def.svg === "string" && def.svg) _extraSvgs.set(commandId, def.svg);
    const label = t(def.hubLabelKey || def.labelKey || def.id);
    app.registerExtension({
        name: `WOSAI.SelectionToolbox.${def.id}`,
        commands: [_command(
            commandId,
            label,
            EXTRA_ICONS[def.id] || "pi pi-circle",
            (event) => _runExtraAction(def.id, event),
        )],
    });
}

/** Register the native command adapter. Kept for existing module lifecycle calls. */
export function createHubBar() {
    _registerCoreCommands();
}

// hub-bar.js is a first-class extension entry in extension.json.  Register it
// at module load time instead of relying on ColorBar.setup() to dynamically
// import this module.  The latter is asynchronous and can be skipped when
// ColorBar initialization is delayed or fails, which previously left the
// native MiniBar unskinned and without WOSAI commands.  createHubBar() remains
// idempotent for the ColorBar compatibility bridge.
_registerCoreCommands();

/** No DOM is created, so there is nothing to tear down. */
export function removeHubBar() {}

/**
 * Compatibility bridge for optional WOSAI tools. Their former HUB buttons are
 * now commands in ComfyUI's native mini bar.
 */
export function registerHubBarButton(def) {
    if (!def?.id) return;
    _registerCoreCommands();
    const extras = _extras();
    const previous = extras.get(def.id);
    const entry = { ...def, commandId: previous?.commandId || `${EXTRA_COMMAND_PREFIX}${def.id}` };
    extras.set(def.id, entry);
    if (!previous) _registerExtraCommand(entry);
}

export function unregisterHubBarButton(id) {
    _extras().delete(id);
}

// Compatibility exports for panels that previously hid or positioned against
// the standalone HUB. They intentionally have no visual side effects now.
export function showHubBar() {}
export function hideHubBar() {}
export function positionHubBarAboveNode() {}
export function showHubBarForSelection() { return false; }
export function withHubBarHidden() { return () => {}; }
export function getHubBarRect() { return { visible: false, rect: null }; }

window.__wosaiWithHubBarHidden = withHubBarHidden;
window.__wosaiShowSelectionHub = showHubBarForSelection;
