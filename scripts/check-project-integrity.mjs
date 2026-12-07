import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = process.cwd();
const EXCLUDED_DIRECTORIES = new Set([
    ".git",
    "_ref",
    "build",
    "dist",
    "node_modules",
    "playwright-report",
    "playwright-results",
]);
// 发布校验会在仓库根临时解压出 .wosai-release-<随机> 目录，发布工具的单测会在仓库根
// 生成 .release-test-<随机> 目录（正常都会被清理，Windows 句柄未及时释放时会残留）。
// 一旦残留，前者会把 staging 之外的文件算进统计，后者会被重复计入，故按前缀跳过。
// Playwright 的产物目录带前导点（.playwright-results / .playwright-artifacts-*），
// 里面的 trace 资源是第三方样式表与页面快照，按前缀一并跳过。
const EXCLUDED_DIRECTORY_PREFIXES = [".wosai-release-", ".release-test-", ".playwright-"];

function isExcludedDirectory(name) {
    return EXCLUDED_DIRECTORIES.has(name)
        || EXCLUDED_DIRECTORY_PREFIXES.some((prefix) => name.startsWith(prefix));
}
const TEXT_EXTENSIONS = new Set([
    ".css",
    ".in",
    ".js",
    ".json",
    ".mjs",
    ".py",
    ".toml",
    ".txt",
]);
const issues = [];

async function walk(directory) {
    const files = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (entry.isDirectory() && isExcludedDirectory(entry.name)) continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) files.push(...await walk(absolute));
        else files.push(absolute);
    }
    return files;
}

function relative(file) {
    return path.relative(ROOT, file).replaceAll("\\", "/");
}

async function exists(file) {
    try {
        await access(file);
        return true;
    } catch {
        return false;
    }
}

const files = await walk(ROOT);
const textFiles = files.filter((file) => TEXT_EXTENSIONS.has(path.extname(file)));
const sources = new Map();
for (const file of textFiles) {
    const source = await readFile(file, "utf8");
    sources.set(file, source);
    const lines = source.split(/\r?\n/);
    lines.forEach((line, index) => {
        if (/[ \t]+$/.test(line)) {
            issues.push(`${relative(file)}:${index + 1} has trailing whitespace`);
        }
    });
}

for (const file of files.filter((entry) => entry.endsWith(".json"))) {
    try {
        JSON.parse(sources.get(file) ?? await readFile(file, "utf8"));
    } catch (error) {
        issues.push(`${relative(file)} is invalid JSON: ${error.message}`);
    }
}

for (const file of files.filter((entry) => /\.(?:js|mjs)$/.test(entry))) {
    const source = sources.get(file);
    const importPattern = /^\s*(?:import|export)\s+(?:[^;]*?\s+from\s+)?["']([^"']+)["']/gm;
    for (const match of source.matchAll(importPattern)) {
        const specifier = match[1].split("?", 1)[0];
        if (!specifier.startsWith(".")) continue;
        const target = path.resolve(path.dirname(file), specifier);
        if (!target.startsWith(`${ROOT}${path.sep}`)) continue;
        if (!await exists(target)) {
            issues.push(`${relative(file)} imports missing file ${specifier}`);
        }
    }
}

const packageJson = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
const packageLock = JSON.parse(await readFile(path.join(ROOT, "package-lock.json"), "utf8"));
if (packageLock.version !== packageJson.version) {
    issues.push("package-lock.json version does not match package.json");
}
if (packageLock.packages?.[""]?.version !== packageJson.version) {
    issues.push("package-lock.json root package version does not match package.json");
}

const extension = JSON.parse(await readFile(path.join(ROOT, "extension.json"), "utf8"));
for (const key of ["js", "css"]) {
    const resources = extension[key] ?? [];
    const normalized = resources.map((resource) => resource.split("?", 1)[0]);
    if (new Set(normalized).size !== normalized.length) {
        issues.push(`extension.json contains duplicate ${key} resources`);
    }
    for (const [index, resource] of resources.entries()) {
        const versionMatch = /\?v=(\d+)$/.exec(resource);
        if (!versionMatch) {
            issues.push(`extension.json ${key}[${index}] has no ?v cache buster: ${resource}`);
            continue;
        }
        if (!await exists(path.join(ROOT, normalized[index]))) {
            issues.push(`extension.json references missing resource ${normalized[index]}`);
            continue;
        }
        // Secondary references (e.g. dom-widget.js loading wosai-variables.css)
        // must carry the same version as the manifest entry, otherwise one
        // source gets bumped and the other silently serves a stale file.
        const basename = path.basename(normalized[index]);
        const pattern = new RegExp(
            `${basename.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\$&")}\\?v=(\\d+)`,
            "g",
        );
        for (const [file, source] of sources) {
            if (!relative(file).startsWith("web/") || !/\.(?:js|mjs)$/.test(file)) continue;
            for (const match of source.matchAll(pattern)) {
                if (match[1] !== versionMatch[1]) {
                    issues.push(
                        `${relative(file)} references ${basename}?v=${match[1]} `
                        + `but extension.json has ?v=${versionMatch[1]}`,
                    );
                }
            }
        }
    }
}

const requirements = await readFile(path.join(ROOT, "requirements.txt"), "utf8");
const activeRequirements = requirements
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
const pyproject = await readFile(path.join(ROOT, "pyproject.toml"), "utf8");
const dependencyBlock = /\bdependencies\s*=\s*\[([\s\S]*?)\]/m.exec(pyproject)?.[1] ?? "";
const activePyprojectDependencies = [...dependencyBlock.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
if (activeRequirements.length !== activePyprojectDependencies.length) {
    issues.push(
        "requirements.txt and pyproject.toml declare different runtime dependency counts",
    );
}

if (issues.length) {
    for (const issue of issues) console.error(`- ${issue}`);
    process.exitCode = 1;
} else {
    console.log(
        `Project integrity passed: ${files.length} files, `
        + `${files.filter((file) => file.endsWith(".json")).length} JSON documents, `
        + `${extension.js.length} scripts, ${extension.css.length} styles.`,
    );
}
