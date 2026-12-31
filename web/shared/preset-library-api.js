const LIBRARY_ENDPOINT = "/api/wosai/preset_library";

export const NODE_CATEGORY_LIMIT = 6;
export const NODE_PRESET_LIMIT = 9;

let apiModulePromise = null;

async function requestLibrary(options = {}) {
  let module;
  try {
    if (!apiModulePromise) apiModulePromise = import("../../../../scripts/api.js");
    module = await apiModulePromise;
  } catch {
    apiModulePromise = null;
    throw new Error("ComfyUI API unavailable");
  }
  const api = module?.api;
  if (!api || typeof api.fetchApi !== "function") {
    throw new Error("ComfyUI API unavailable");
  }
  return api.fetchApi(LIBRARY_ENDPOINT, options);
}

export async function loadPresetLibrary() {
  const response = await requestLibrary({ cache: "no-store" });
  if (!response.ok) throw new Error(`Preset library request failed: ${response.status}`);
  const library = await response.json();
  if (!library || !Array.isArray(library.categories)) throw new Error("Invalid preset library");
  return library;
}

export async function savePresetLibrary(library) {
  const response = await requestLibrary({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(library),
  });
  if (!response.ok) throw new Error(`Preset library save failed: ${response.status}`);
  return response.json();
}

export function makeLibraryId(prefix = "item") {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function selectedSnapshot(library, selectedPresetIds) {
  const output = [];
  let categoryCount = 0;
  for (const category of library.categories ?? []) {
    const selected = (category.presets ?? [])
      .filter((preset) => selectedPresetIds.has(preset.id))
      .slice(0, NODE_PRESET_LIMIT);
    if (!selected.length) continue;
    output.push(...selected.map((preset) => ({
      library_category_id: category.id,
      library_id: preset.id,
      category: category.label,
      category_i18n: category.label_i18n ?? "",
      label: preset.label,
      label_i18n: preset.label_i18n ?? "",
      thumbnail: preset.thumbnail ?? "",
      prompt_cn: preset.prompt_cn ?? "",
      prompt_en: preset.prompt_en ?? "",
    })));
    categoryCount += 1;
    if (categoryCount >= NODE_CATEGORY_LIMIT) break;
  }
  return output;
}

/** 节点上已保存的 library_id 优先；旧存档按「分类名 + 预设名」回退匹配。 */
export function selectedLibraryIds(library, presets) {
  const savedIds = new Set(presets.map((preset) => preset.library_id).filter(Boolean));
  if (savedIds.size) return savedIds;
  const names = new Set(presets.map((preset) => `${preset.category}\u0000${preset.label}`));
  return new Set((library.categories ?? []).flatMap((category) => (category.presets ?? [])
    .filter((preset) => names.has(`${category.label}\u0000${preset.label}`))
    .map((preset) => preset.id)));
}

/** 导入预设时按分类合并，重复的（同名 + 同双语提示词）不重复入库。 */
export function mergeImportedLibraryPresets(library, imported) {
  const categories = library.categories ?? (library.categories = []);
  const byName = new Map(categories.map((category) => [category.label, category]));
  for (const item of imported) {
    const label = String(item.label ?? "").trim();
    if (!label) continue;
    const categoryName = String(item.category ?? "未分类").trim() || "未分类";
    let category = byName.get(categoryName);
    if (!category) {
      category = { id: makeLibraryId("category"), label: categoryName, label_i18n: item.category_i18n ?? "", presets: [] };
      categories.push(category);
      byName.set(categoryName, category);
    }
    const exists = category.presets.some((preset) => (
      preset.label === label && preset.prompt_cn === String(item.prompt_cn ?? "") && preset.prompt_en === String(item.prompt_en ?? "")
    ));
    if (!exists) {
      category.presets.push({
        id: makeLibraryId("preset"), label, label_i18n: item.label_i18n ?? "",
        thumbnail: item.thumbnail ?? "", prompt_cn: item.prompt_cn ?? "", prompt_en: item.prompt_en ?? "",
      });
    }
  }
  return library;
}
