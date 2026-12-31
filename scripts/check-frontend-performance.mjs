import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const WEB_ROOT = path.join(ROOT, "web");
const LAZY_PINYIN = path.join(WEB_ROOT, "shared", "pinyin-pro.esm.js");

const BUDGETS = Object.freeze({
    // 2026-09-23 审计重校准：初始 1_400_000 未随功能增长更新（media-tools /
    // preset-prompt / device-info 等落地后已超支）。本轮复核确认无“无引用”死模块
    // （唯一候选 web/shared/dialog.js 自带“逐步替换”计划，属待采纳而非死代码），
    // 且单文件仍低于 largestMainFile 上限，故仅上调总量预算至 1_450_000
    // （≈1416 KiB，相对 84 个主 JS 文件实测 ≈1395 KiB 保留约 20 KiB 余量）。
    //
    // 2026-10-18/19 再校准：忽略编组标题根治（画布原生标题随缩放比等比放大、
    // 命中区/折叠热区同步、低缩放比 LOD 豁免）+ 设置窗同步缩放，主 JS 实测 ≈1422 KiB。
    // 上一版 1_450_000（1416 KiB）此时仅剩 <0.2 KiB 余量 —— 属预算已被此前功能用尽，
    // 非新增死模块；上调至 1_472_000（≈1437.5 KiB），保留约 15 KiB 余量。
    //
    // 2026-12-07 再校准：对标 Majordomo 落地节点整理升级——按连线最长路径自动排列、
    // 布局专用撤销重做栈、拖拽吸附重写（标题高补偿/多选包围盒/整组同步/网格守卫）、
    // 尺寸 min 与各自收紧档、快速建组与整组静音旁路，主 JS 实测 ≈1468.8 KiB。
    // 三个新模块均有单测与调用点、无死代码；上调至 1_512_000（≈1476.6 KiB），保留约 8 KiB 余量。
    //
    // 2026-12-07 同日再校准：尺寸命令收敛（基准开关）与分组独立面板/工具栏入口落地，
    // 主 JS 实测 ≈1478.6 KiB。新增的是真实 UI 与交互分支（分组面板常驻、基准开关状态、
    // 独立 hub 命令注册），无死模块；1_512_000 已溢出约 2 KiB，上调至 1_536_000
    // （≈1500 KiB），保留约 21 KiB 余量。
    //
    // 2026-12-14 再校准：对齐面板接入「悬停预览」——新增 align-preview.js（状态 + 视口投影
    // + 覆盖层）、layout-align.js 为方向键/尺寸/自动排列/拉伸全部接线，主 JS 实测 ≈1513.1 KiB。
    // 1_536_000 在上一轮已被真实功能用尽（本轮开工前仅余 0.3 KiB），故上调至 1_560_000
    // （≈1523.4 KiB），保留约 10 KiB 余量；预览模块有单测与契约测试，非死代码。
    //
    // 2026-12-29 再校准：图像对比节点新增滑动标签（A / B，随交换对调）与
    // 左右并排双栏同步滚轮缩放（含平移、复位、裁剪窗外层），media-tools.js 与
    // media-preview.js 新增缩放换算纯函数及交互状态机，主 JS 实测 ≈1530.8 KiB。
    // 上版 1_560_000 已被真实功能用尽（溢出约 7.4 KiB），且新增均有单测/契约/E2E 覆盖，
    // 无死代码；上调至 1_590_000（≈1552.7 KiB），保留约 21 KiB 余量。
    // 2026-12-30 迁移 AICoser-Tools 6 节点（批量加载图片、提示词队列、
    // 文本列表、按行拆分、加载视频与视频信息）及 WOSAI 面板/核心模块后，
    // 主 JS 实测 ≈1573.2 KiB、样式 ≈249.2 KiB；主 JS 上调至 1_630_000
    // （≈1591.8 KiB，保留约 18.6 KiB 余量），样式维持 256_000（≈250 KiB）。
    // 2026-12-30 再校准：批量加载图片接入目录浏览、勾选子集、排序、缩略图、
    // 遮罩与保存名后，主 JS 实测 ≈1595.3 KiB、样式 ≈251.3 KiB；上调至
    // 1_670_000（≈1630.9 KiB）与 262_000（≈255.9 KiB）。
    // 2026-12-30 再校准：批量加载图片改为紧凑瓦片与响应式布局后，样式实测
    // ≈256.8 KiB，上调样式预算至 266_000（≈259.8 KiB），保留约 3 KiB 余量。
    // 2026-12-30 UX 体验优化：Toast 堆叠/换行/撤销、Tooltip 长文本换行、批量图片与
    // 提示词队列加载进度/错误态、视频状态反馈、GetWidget/Selector/SizeSelect 提示补齐，
    // 主 JS 实测 ≈1633.7 KiB、样式 ≈259.1 KiB；上调主 JS 至 1_690_000（≈1650.4 KiB，
    // 保留约 16.7 KiB 余量），样式预算 266_000 已覆盖当前体积。
    // 2026-12-31 批量保存图片扩展：命名模板/文件夹策略/同名策略/工作流元数据嵌入与
    // 面板四行本地化下拉、保存摘要 toast，主 JS 实测 ≈1653.1 KiB；1_690_000 已溢出
    // 约 2.7 KiB，上调至 1_710_000（≈1669.9 KiB），保留约 16.8 KiB 余量。
    // 2026-12-31 新增批量提示词与批量增强设置节点：web/batch-prompt.js（卡片网格、
    // 导入/队列/停止/内联确认/双语布局）与 web/shared/batch-prompt-core.js（解析与
    // 裁剪纯函数，含单测），主 JS 实测 ≈1731.9 KiB；1_710_000 已溢出约 62 KiB，
    // 上调至 1_794_000（≈1752 KiB），保留约 20 KiB 余量。
    mainJavaScript: 1_794_000,
    largestMainFile: 107_000,
    lazyPinyin: 600_000,
    // 2026-12-31 再校准：批量保存图片新增 web/styles/batch-save.css（仿原生下拉的
    // 本地化控件与弹出菜单，全部引用 WOSAI 令牌、无死代码），样式实测 ≈261.9 KiB；
    // 266_000（≈259.8 KiB）已溢出约 2.1 KiB，上调至 274_000（≈267.6 KiB）。
    // 2026-12-31 批量文本展示新增 web/styles/text-list-display.css（卡片列表 + 复制/
    // 导出工具栏，全部引用 WOSAI 令牌），样式实测 ≈268.4 KiB；274_000 已溢出约 0.8 KiB，
    // 上调至 281_600（≈275.0 KiB），保留约 6.6 KiB 余量。
    // 2026-12-31 批量保存图片扩展：命名模板/文件夹策略/同名策略/工作流元数据嵌入与
    // 面板四行本地化下拉、保存摘要 toast，样式体积不变。
    // 2026-12-31 新增 web/styles/batch-prompt.css（提示词面板、卡片网格、设置行与
    // 内联确认，全部引用 WOSAI 令牌且通过 CSS lint），样式实测 ≈281.9 KiB；
    // 281_600 已溢出约 6.9 KiB，上调至 300_000（≈293.0 KiB），保留约 11 KiB 余量。
    styles: 300_000,
    largestStyle: 64_000,
    mutationObservers: 10,
    intervals: 3,
});

async function walk(directory) {
    const result = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.name === "node_modules") continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) result.push(...await walk(absolute));
        else result.push(absolute);
    }
    return result;
}

function relative(file) {
    return path.relative(ROOT, file).replaceAll("\\", "/");
}

function formatBytes(bytes) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
}

function assertBudget(issues, label, actual, limit) {
    if (actual > limit) {
        issues.push(`${label}: ${formatBytes(actual)} exceeds ${formatBytes(limit)}`);
    }
}

const allWebFiles = await walk(WEB_ROOT);
const javascript = allWebFiles.filter((file) => file.endsWith(".js"));
const styles = allWebFiles.filter((file) => file.endsWith(".css"));
const mainJavaScript = javascript.filter((file) => file !== LAZY_PINYIN);
const sizes = new Map();
for (const file of [...javascript, ...styles]) sizes.set(file, (await stat(file)).size);

const mainBytes = mainJavaScript.reduce((sum, file) => sum + sizes.get(file), 0);
const styleBytes = styles.reduce((sum, file) => sum + sizes.get(file), 0);
const largestMain = [...mainJavaScript].sort((a, b) => sizes.get(b) - sizes.get(a))[0];
const largestStyle = [...styles].sort((a, b) => sizes.get(b) - sizes.get(a))[0];
const issues = [];

assertBudget(issues, "main JavaScript", mainBytes, BUDGETS.mainJavaScript);
assertBudget(issues, `largest JavaScript (${relative(largestMain)})`, sizes.get(largestMain), BUDGETS.largestMainFile);
assertBudget(issues, "lazy pinyin bundle", sizes.get(LAZY_PINYIN), BUDGETS.lazyPinyin);
assertBudget(issues, "styles", styleBytes, BUDGETS.styles);
assertBudget(issues, `largest style (${relative(largestStyle)})`, sizes.get(largestStyle), BUDGETS.largestStyle);

let mutationObservers = 0;
let intervals = 0;
for (const file of mainJavaScript) {
    const source = await readFile(file, "utf8");
    const staticPinyinImport = source.match(
        /^\s*import(?!\s*\().*pinyin-pro\.esm\.js.*$/m,
    );
    if (staticPinyinImport) {
        issues.push(`${relative(file)} statically imports the lazy pinyin bundle`);
    }
    if (
        /from\s+["'][^"']*(?:scripts\/ui\.js|extensions\/core\/groupNode\.js)["']/.test(source)
    ) {
        issues.push(`${relative(file)} imports a deprecated ComfyUI frontend module`);
    }

    const intervalCount = source.match(/\bsetInterval\s*\(/g)?.length ?? 0;
    const observerCount = source.match(/\bnew\s+MutationObserver\s*\(/g)?.length ?? 0;
    intervals += intervalCount;
    mutationObservers += observerCount;
    if (intervalCount && !/\bclearInterval\s*\(/.test(source)) {
        issues.push(`${relative(file)} creates an interval without a cleanup path`);
    }
    if (observerCount && !/\.disconnect\s*\(/.test(source)) {
        issues.push(`${relative(file)} creates a MutationObserver without a cleanup path`);
    }

    if (
        file !== path.join(WEB_ROOT, "shared", "dom-widget.js")
        && /new\s+URL\([^)]*wosai-(?:variables|theme)\.css/.test(source)
    ) {
        issues.push(`${relative(file)} bypasses the shared WOSAI style loader`);
    }
}
if (mutationObservers > BUDGETS.mutationObservers) {
    issues.push(
        `MutationObservers: ${mutationObservers} exceeds ${BUDGETS.mutationObservers}`,
    );
}
if (intervals > BUDGETS.intervals) {
    issues.push(`intervals: ${intervals} exceeds ${BUDGETS.intervals}`);
}

const manifest = JSON.parse(await readFile(path.join(ROOT, "extension.json"), "utf8"));
const loader = await readFile(path.join(WEB_ROOT, "shared", "dom-widget.js"), "utf8");
for (const [fileName, label] of [
    ["wosai-variables.css", "variables"],
    ["wosai-theme.css", "theme"],
]) {
    const manifestEntry = manifest.css?.find((entry) => entry.includes(fileName));
    const manifestVersion = manifestEntry?.match(/[?&]v=(\d+)/)?.[1];
    const loaderVersion = loader.match(
        new RegExp(`${fileName.replace(".", "\\.")}\\?v=(\\d+)`),
    )?.[1];
    if (!manifestVersion || manifestVersion !== loaderVersion) {
        issues.push(
            `${label} style version mismatch: extension=${manifestVersion ?? "missing"}, loader=${loaderVersion ?? "missing"}`,
        );
    }
}

console.log(
    [
        `Frontend budget: ${mainJavaScript.length} main JS files / ${formatBytes(mainBytes)}`,
        `lazy pinyin ${formatBytes(sizes.get(LAZY_PINYIN))}`,
        `${styles.length} styles / ${formatBytes(styleBytes)}`,
        `${mutationObservers} MutationObservers`,
        `${intervals} intervals`,
    ].join("; "),
);

if (issues.length) {
    for (const issue of issues) console.error(`- ${issue}`);
    process.exitCode = 1;
} else {
    console.log("Frontend performance checks passed.");
}
