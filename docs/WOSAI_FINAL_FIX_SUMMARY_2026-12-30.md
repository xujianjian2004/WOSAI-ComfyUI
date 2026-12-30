# WOSAI-ComfyUI 2026-12-30 最终修复总结

日期：2026-12-30
范围：2026-12-30 全天提交（21 个提交），含全栈代码质量审查、实验节点回退、AICoser 节点迁移、批量加载图片节点重构、Nodes 2.0 布局与标题样式修复、万能滑条隐藏元素功能移除。
状态：当日代码改动已全部提交并推送至 `main`（HEAD = `ad4e01c`）；本文档为后续新增，尚未提交。
本文档只记录**最终生效**的方案；已随实验节点一并撤销的中间修复在第 4 节单独列出，避免误导后续维护。

---

## 1. 结论

1. 批量加载图片节点完成后端、接口、节点契约、前端面板与 Nodes 2.0 布局的整套重构，输出端口由 9 个精简为 4 个，路径安全、缩略图缓存、异步竞态与滚轮滚动全部闭环。
2. AICoser-Tools 的 6 个节点按 WOSAI 规范迁入，文本类节点统一采用 ComfyUI 原生列表语义。
3. 提交 `32c2e6b` 引入的 15 个实验节点及其路由、前端模块、测试已完整回退，仅保留原有节点能力。
4. 万能滑条"隐藏元素"功能（面板/角标/端口）彻底移除，并兼容清理旧工作流遗留属性。
5. Nodes 2.0 下"高级配色"的标题对齐、字号、颜色、位置恢复生效。
6. 视频加载、图片尺寸探测、设备信息、预设库、媒体预览、Selector/Preset 等模块的边界与容错缺陷已修复。

---

## 2. 今日提交与最终状态

| 提交 | 说明 | 最终状态 |
| --- | --- | --- |
| `e439da6` | 交互裁剪缩放恢复、会话结果校验、保存缓存有界化 | 随实验节点撤销 |
| `c2f9b3b` | 画笔重绘、2D 滑条浮点拖动、重路由类型重置、种子边界 | 随实验节点撤销（`preset-library-api.js` 部分保留） |
| `a00af21` | 文本/提示词节点采用原生列表契约 | 随实验节点撤销，迁移节点中重新落地 |
| `9e0bfc0` | 视频上传流式写入、stat 指纹、批量校验整理 | 随实验节点撤销 |
| `dca6bb8` | 模型备注原子写入、模型浏览器 `api.fetchApi` | 随实验节点撤销 |
| `83c5a03` | 裁剪视频预览改为宿主导出 | **生效** |
| `50f6584` | SizeSelect Fit 模式不再裁剪 latent `noise_mask` | **生效** |
| `28405e6` | 模型名允许 Unicode、设备目录逐个容错 | 设备信息部分**生效**，模型浏览器部分撤销 |
| `be51f7d` | 上传路径原子占位 | 随实验节点撤销 |
| `7ac5258` | 模板展开上限、释放过期交互会话 | 随实验节点撤销 |
| `7edcfc4` | 预设库改用 `api.fetchApi`、颜色预设存储加固 | **生效** |
| `2e4481b` | 回退 `32c2e6b` 的 15 个实验节点 | **生效** |
| `c08b8d9` | 迁移 AICoser-Tools 6 个节点 | **生效** |
| `4fa1d90` | 预设库完整读取分块 JSON 请求体 | **生效** |
| `e62bafa` | 目标被占用时复用已有裁剪预览 | **生效** |
| `b829bc2` | nvidia-smi 与磁盘探测容错 | **生效** |
| `c2ef651` | Selector / Preset 数值输入兜底 | **生效** |
| `2fc9324` | 清理调试日志与无用 logging 导入 | **生效** |
| `26ba23a` | 批量加载图片：目录浏览、勾选、缩略图 LRU、路径加固 | **生效** |
| `5297e64` | 批量加载图片：极简面板、输出精简、Nodes 2.0 布局与滚轮 | **生效** |
| `ad4e01c` | 移除万能滑条隐藏元素功能并恢复标题样式 | **生效** |

---

## 3. 最终生效的修复方案

### 3.1 批量加载图片 · 后端与接口（`wosai_core/batch_images.py`）

- **来源枚举**：`input` / `output`；**排序**：`name` / `newest first` / `oldest first`；**筛选**：8 种扩展名组合；单次扫描上限 `MAX_FOLDER_IMAGES = 5000`，响应中用 `full` 标记是否触顶。
- **路径安全**（`safe_folder_path`）：拒绝空根目录、长度 > 1024、控制字符、盘符相对路径、绝对路径、`..` 段；对候选路径做 `realpath` + `commonpath` 校验，符号链接逃逸一律拒绝。
- **目录扫描**（`list_folder_pictures`）：`followlinks=False`，过滤隐藏目录与隐藏文件，跳过符号链接，校验真实路径仍在根目录内且为普通文件；`version = "{mtime_ns}-{size}"` 供前端做缓存失效；自然排序保证 `photo_2` 排在 `photo_10` 之前。
- **缩略图**（`thumbnail`）：PIL `draft` + `exif_transpose`，透明图按背景色合成，输出 JPEG（quality 82），边长夹在 48–512；缓存键为 `(真实路径, mtime_ns, size, edge)`，使用带线程锁的 `OrderedDict` LRU，上限 256 条 / 24 MB。
- **路由**：`/wosai/batch_images/list`、`/folders`、`/thumb` 全部先过 `is_same_origin_request`；非法来源、非法筛选、非法排序、非法目录返回 400，缺失图片 404，无法渲染 415，跨站 403；异常信息统一标准化，不回传底层异常文本；缩略图响应头 `Cache-Control: private, max-age=86400`。
- **不存在或非法目录必须返回明确错误**，禁止静默返回空列表。

### 3.2 批量加载图片 · 节点契约（`nodes/batch_load_images.py`）

- **输入**：`image_list`、`max_images`、`mode`（`batch` / `single` / `increment`）、`index`、`folder_path`、`source`、`scan_subfolders`、`sort`、`image_filter`、`pictures`、`keep_rgba`、`show_extension`、`custom_extension`、`reset_increment`、`at_the_end`（`restart` / `stop`）。
- **输出精简为 4 个**：`images`、`filenames`、`masks`、`metadata`。
- **`metadata` 为 JSON 字符串**，结构为 `{index, total, count, items[]}`，每个 item 含 `filename`、`directory`、`extension`、`relative_path`、`output_name`，替代原先分散的 5 个端口。
- **来源优先级**：上传列表非空时优先使用列表；否则按 `source` + `folder_path` 扫描目录，再按 `pictures`（JSON 勾选集）过滤。
- **缓存失效**（`IS_CHANGED`）：对来源、模式、索引、上限、偏移、排序、筛选、勾选、RGBA、扩展名、总数以及**全部候选**与**选中文件的 `path:mtime_ns:size` 签名**做 SHA-256，目录增删或文件被替换都会触发重算。
- **递增计数**：`increment` 模式使用带线程锁的 `OrderedDict`，键为节点 `unique_id`，`_COUNTERS` / `_LAST_RESET` 均限制 256 条，避免长生命周期服务无限增长；`at_the_end = stop` 时越界直接报错提示重置。
- **图像读取**：`ImageSequence` 逐帧处理 + `exif_transpose`，`I` 模式按 1/255 缩放；透明通道输出 `mask = 1 - alpha`；尺寸不一致的帧跳过，全部尺寸不一致时抛出明确错误；`MPO` 不做多帧拼接。

### 3.3 批量加载图片 · 前端面板（`web/batch-load-images.js?v=16`、`web/styles/ai-tools.css?v=9`）

- **极简结构**：顶栏、路径栏、画廊、状态栏、操作栏；高级参数收纳进设置浮层，目录浏览使用独立浮层。
- **尺寸约束**：`MIN_NODE_WIDTH = 368`（保证一行 4 张）、`MIN_NODE_HEIGHT = 360`、画廊高度 220–4000（默认 360）、`WIDGET_GUTTER = 16`；`setSize` 与 `computeSize` 双重夹最小尺寸。
- **紧凑方形瓦片**：`aspect-ratio: 1`，选中显示勾选角标与序号，当前项描边；未选中缩略图降透明度。
- **分页加载**：首屏 `GALLERY_STEP = 300`，超出部分通过"显示更多"追加；本地文件夹复制上限 `COPY_LIMIT = 3000`。
- **勾选策略**：切换 `source` / `folder_path` / `scan_subfolders` 时清空勾选并重新扫描；切换 `image_filter` / `sort` 时保留已勾选内容。
- **异步竞态**：目录请求使用递增序号 `folderRequest` 丢弃过期响应；设置浮层与浏览浮层各自使用 `AbortController` 统一解绑监听。
- **上传与缩略图**：上传走 `api.fetchApi("/upload/image")`，缩略图走 `api.apiURL("/wosai/batch_images/thumb?...&v=")`，禁止裸 `fetch`。
- **滚轮滚动**：保留画廊局部 `wheel` 监听作为兜底，同时在 `window` 捕获阶段注册全局监听，通过 `WHEEL_TARGETS` 注册表识别画廊与设置浮层，手动调整 `scrollTop` 并阻止默认行为与冒泡；节点清理时注销目标，归零后移除全局监听。
  - 根因：Nodes 2.0 会在 Widget 祖先层级提前处理滚轮事件，局部监听器根本不会触发。

### 3.4 批量加载图片 · Nodes 2.0 布局适配

- **根因链路**：原生 `measureWidget` 只要发现 `widget.computeSize` 就按固定高度处理；只有移除它，才会走 `computeLayoutSize` 的 `minHeight/maxHeight` 分配可伸缩空间，最终由 `layoutNodeBody` 写入 `widget.computedHeight`。
- **适配步骤**：
  1. 通过 `document.querySelector('[data-node-id="<id>"]')` 判断是否 Nodes 2.0。
  2. Nodes 2.0 下移除 DOM Widget 的 `computeSize`，Classic 下恢复。
  3. 读取 `computedHeight`，按 `computedHeight - 2 * margin`（原生 `DEFAULT_MARGIN = 10`）设置面板高度；布局未完成时用 `requestAnimationFrame` 最多重试 20 次。
  4. 显式设置 `flex: 0 0 auto`，抵消宿主 flex 容器附加的 `flex: 1 1 0`（否则显式高度会被伸展覆盖，内容溢出节点边框）。
  5. 面板与画廊设置 `min-height: 0` 并保留 `overflow: hidden`，让画廊在自身内部滚动。
  6. 用 `ResizeObserver` 监听节点宿主尺寸变化并重新套用布局。
  7. 节点删除时恢复 `setSize` / `computeSize`，断开 `ResizeObserver`，清理定时器。
- **验证标准**：面板与操作按钮底部必须位于节点宿主底部以内；内容超出时 `scrollHeight > clientHeight` 但只在画廊内部滚动；节点从拉伸高度缩回后 `node.size` 不被重新撑大。

### 3.5 AICoser 节点迁移（`c08b8d9`）

- 迁入 6 个节点：批量加载图片、提示词队列、文本列表、按行拆分、加载视频（上传）、视频信息。
- `wosai_core/text_tools.py`：`MAX_ITEMS = 512`、`MAX_TEXT_LEN = 65536`；`unwrap_list_input` 处理 `INPUT_IS_LIST` 包装；`parse_prompts_json` 保留 `null` 空槽，避免稀疏队列导致索引错位；`select_prompt` 夹取索引并返回 `(prompt, clamped, total)`；`stable_digest` 供 `IS_CHANGED` 使用。
- **原生列表语义**：`WOSAI_TextList` 声明 `INPUT_IS_LIST` + `OUTPUT_IS_LIST = (True,)`，`WOSAI_SplitLines` 声明 `OUTPUT_IS_LIST = (True,)`，空结果兜底返回 `[""]`，避免 ComfyUI 扇出时崩溃；`WOSAI_PromptQueue` 声明 `INPUT_IS_LIST`。
- `wosai_core/video_load.py`：`safe_video_path` 增加长度 > 1024、控制字符、盘符前缀拦截，`realpath` / `commonpath` 放入 `try` 并捕获 `OSError` / `ValueError`；`delete_uploaded_video` 仅允许删除专用上传子目录内的文件；`/wosai/video_metadata` 路由做同源校验。
- `nodes/video_load.py`：音频提取使用 `-hide_banner` 而**不使用** `-v error`，从 stderr 解析真实采样率与声道数；OpenCV 读取帧，ffmpeg 不可用时降级为空音频。

### 3.6 视频加载与图片尺寸探测加固（`26ba23a`）

- `wosai_size_probe.py`：`type` 白名单校验（`input` / `output` / `temp`）；文件名与子目录长度、控制字符、`[` 字符校验；统一按 `"{filename} [{type}]"` 构造标注路径；异常统一返回 `invalid image`，不再回传底层异常文本。

### 3.7 媒体预览（`83c5a03`、`e62bafa`）

- **裁剪视频必须由宿主导出**：`_has_active_trim` 通过 `get_active_trim_window` 判断是否存在有效裁剪；探测失败时按"有裁剪"处理，宁可多写一份副本也不放错帧；有裁剪时调用宿主 `save_to`（优先 MP4 / H.264）导出到临时文件，再按内容摘要重命名。
- **目标被占用时复用**：导出完成后若同名目标已存在且大小一致，直接 `_keep_alive` 复用并删除临时文件，不再强制 `os.replace`（会触发权限错误）。

### 3.8 SizeSelect（`50f6584`）

- Fit 模式下不再对 latent `noise_mask` 执行中心裁剪，仅在 `scale_method == "Crop"` 时裁剪，消除"Fit 模式却裁剪"的逻辑矛盾。

### 3.9 设备信息（`28405e6`、`b829bc2`）

- 模型目录获取逐个 `try/except`，单个目录未注册不再拖垮整组路径。
- nvidia-smi 字段统一走 `_smi_number`：`[N/A]`、`n/a`、`not available`、非数字一律返回 `None`；显存总量在 smi 不可用时回退到 `properties.total_memory`；`smi_used` / `smi_free` 仅在数值可用时输出。
- 磁盘探测：`usage.total <= 0` 直接跳过，异常捕获扩展为 `(OSError, ValueError, ZeroDivisionError)`。

### 3.10 预设库与颜色预设（`4fa1d90`、`7edcfc4`）

- **分块请求体**：`_read_json_body` 改为循环 `request.content.read(remaining)` 直至 EOF，再做长度与 `at_eof` 校验（上限 8 MB）。根因：单次 `read` 可能提前返回分片，直接判长度会误报 413。
- **前端请求**：`web/shared/preset-library-api.js` 优先使用 `api.fetchApi`（动态导入 `scripts/api.js`），不可用时才回退裸 `fetch`，兼容子路径部署与认证。
- **颜色预设存储**：旧 `localStorage` 键迁移完成后立即 `removeItem`，否则用户删光自定义预设后刷新会被旧数据重新填充；自定义预设条目缺 `stops` / `hex` 时跳过坏条目而不是抛错。

### 3.11 Selector / PresetPrompt 数值兜底（`c2ef651`）

- `WOSAI_Selector`：`VALIDATE_INPUTS` 对 `columns` / `selected_index` 做 `int()` 兜底，非法值返回可读错误；`IS_CHANGED` 与 `select` 统一使用 `_as_int`。
- `WOSAI_PresetPromptSelector`：`active_index` 非法时回退 0，避免越界抛异常。

### 3.12 万能滑条隐藏元素功能移除（`ad4e01c`）

- 移除设置面板中的"隐藏元素"整行与面板/角标/端口三个按钮。
- 移除 `osHideTitle` / `osHideBadge` / `osHidePortLabel` 的状态属性、恢复逻辑与 `applyNodeDisplay` 调用。
- 删除 `web/shared/omni-hide.js`；移除 `node-color.js` 中因隐藏标题而跳过渐变/单色写入的分支；移除 `size-select.js` 中"隐藏标题时禁用拖拽"的逻辑。
- 移除中英文 `widgets.json` 相关文案、隐藏专用样式与 CSS 变量 `--ws-nc-transparent-white`。
- **旧工作流兼容**：`configure` 阶段直接 `delete` 遗留的三个属性；启动时移除可能残留的 `#wosai-os-dom-hide` 样式节点；万能滑条内部用于序列化的隐藏 Widget 保留不变。
- 前端资源版本同步递增：`omni-slider.js?v=5`、`node-color.js?v=7`、`size-select.js?v=14`、`os-slider-hide.css?v=2`。

### 3.13 Nodes 2.0 高级配色标题样式（`ad4e01c`）

- **根因**：当前 Nodes 2.0 的标题文本直接挂在 `span.editable-text` 自身，旧的 `.editable-text > span` 子节点已不存在；把样式与对齐写到子 span 会完全失效。
- **最终方案**：
  1. 字号、颜色、字重、位置、对齐全部应用到 `.editable-text` 自身。
  2. 元素保持内容宽度：`flex: 0 1 auto`、`width: auto`、`max-width: 100%`，**不能**设置 `width: 100%` 或 `flex: 1 1 auto`，否则没有剩余空间供 `margin-left/right: auto` 吸收。
  3. 对齐改用 margin auto（左：`margin-right: auto`；中：两侧 `auto`；右：`margin-left: auto`），因为 `text-align` / `justify-content` / `align-items` 会被宿主编译 CSS 覆盖。
  4. 位置使用 `transform: translate(x, y)`。
  5. CSS 规则与 inline style 双重注入，覆盖 Vue 重建 DOM 的场景。
  6. 外层 wrapper、`node-title`、`.truncate` 必须撑满标题栏，为 margin auto 提供可吸收的剩余空间：CSS 规则中 wrapper 用 `flex: 1 1 auto` + `min-width: 0` + `margin-right: 0` 增长（代码注释明确避免用 `width: 100%` 把原生图钉按钮挤成 0 宽），`node-title` 与 `.truncate` 使用 `width: 100%`；inline 兜底会对 wrapper 同步写入同样的布局属性。
  7. 编辑态 `<input data-testid="node-title-input">` 使用同一套布局与字体；旧版嵌套 span 仅保留 `inherit` 兜底。

### 3.14 调试日志清理（`2fc9324`）

- 清理 `nodes/ignore_groups.py`、`nodes/logic_switch.py`、`nodes/title_note.py`、`web/run-highlight.js`、`web/save-node.js` 中的调试日志与无用 logging 导入。

---

## 4. 已随实验节点撤销的内容

提交 `2e4481b` 完整回退了 `32c2e6b` 引入的 15 个实验节点：批量加载图像、BBox 桥接、画笔蒙版、交互裁剪、模型浏览器、OmniSlider 2D、提示词批量、提示词模板、方向重路由、种子保险箱、按行拆分、文本框、文本列表、视频上传、视频信息。

同时移除：对应的前端入口与样式、共享核心模块、Python 测试与 Playwright 用例、本地化条目，以及 `/wosai/models`、`/wosai/model_preview`、`/wosai/model_notes`、`/wosai/interactive_session`、`/wosai/video_upload` 路由注册。

因此以下早期修复**不属于最终状态**，其代码已不在仓库中：

- 交互裁剪缩放恢复、会话结果校验、保存缓存有界化（`e439da6`）
- 画笔重绘、2D 滑条浮点拖动、重路由类型重置、种子边界（`c2f9b3b`）
- 实验文本/提示词节点的原生列表契约（`a00af21`，迁移后的文本节点已重新落地同一契约）
- 视频上传流式分块写入与原子占位（`9e0bfc0`、`be51f7d`；当前视频加载节点改用宿主 `/upload/image` 上传）
- 模型浏览器备注原子写入与 `api.fetchApi`（`dca6bb8`、`28405e6` 的模型浏览器部分）
- 模板递归展开上限与过期交互会话释放（`7ac5258`）

---

## 5. 当前接口与契约

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/wosai/batch_images/list` | GET | 目录图片列表（含版本标识、总数、是否触顶） |
| `/wosai/batch_images/folders` | GET | 子目录列表 |
| `/wosai/batch_images/thumb` | GET | JPEG 缩略图（有界 LRU 缓存） |
| `/wosai/video_metadata` | GET | 视频元数据 |
| `/wosai/device_info` | GET | 脱敏设备与环境信息 |
| `/wosai/device_info/open_path` | POST | 仅打开已登记目录 |
| `/wosai/preset_library` | GET / POST | 提示词预设库 |
| `/wosai/color_presets` | GET / POST | 颜色预设 |
| `/wosai/probe_image_size` | GET | 图片尺寸探测 |

所有接口均做同源校验，异常响应统一标准化，不回传底层异常详情。

**当前节点清单**：SizeSelect、OmniSlider、TitleNote、IgnoreGroups、LogicSwitch、Selector、BooleanSelector、CommonColor、NumberSwitch、LazyFallback、PointsEditor、ImageCompare、FirstLastFrame、GetWidget、PresetPromptSelector、BatchLoadImages、PromptQueue、TextList、SplitLines、LoadVideoUpload、VideoInfo。

---

## 6. 质量门禁与验证

执行命令：

```bash
git diff --check
npm run quality
npm run check:integrity
npm run check:release
npm run release:package
```

覆盖内容：ESLint、WOSAI UI lint、Python 单元测试、Node 单元测试、i18n 一致性、版本一致性、共享数据、项目完整性（JSON、内部相对导入、扩展资源版本一致性、依赖声明）、前端性能预算与基准、发布静态检查、发布包构建与隔离安装校验。

本次文档变更后复跑结果（全部通过）：

| 门禁 | 结果 |
| --- | --- |
| `git diff --check` | 无空白字符错误 |
| `npm run quality` | 整体通过 |
| Node 单元测试 | 547 项，547 通过，0 失败 |
| Python 单元测试 | 164 项通过（系统 Python 缺少媒体依赖，跳过 50 项） |
| i18n | 1516 个语言键、627 个静态调用键、21 个节点类型 |
| 版本 / 作者 | 2.1.18 / 穿山阅海，一致 |
| 共享数据 | 46 个颜色、4 个分辨率档位 |
| 项目完整性 | 470 个文件、32 个 JSON、31 个脚本、16 个样式 |
| 前端性能预算 | 92 个主 JS / 1604.6 KiB，延迟拼音 526.1 KiB，16 个样式 / 256.2 KiB，10 个 MutationObserver、3 个 interval |
| 算法基准 | 布局 1.93 / 3.38 ms，搜索 7.71 / 8.33 ms，清洗 2.68 / 4.14 ms（中位数 / P95） |
| 发布静态检查 | 6 个兼容节点、31 个脚本、16 个样式 |
| 发布包 | 186 个文件、30 个 JSON、47 个扩展资源，隔离安装校验通过 |

Nodes 2.0 实测结论：

- 面板与操作按钮底部位于节点宿主底部以内，拉伸后缩回不会重新撑大 `node.size`。
- 画廊内容超出时只在画廊内部滚动，直接派发滚轮事件后 `scrollTop` 从 0 变为 38。
- 高级配色标题居中生效：字号 22px、颜色 `rgb(255, 204, 0)`、粗体、左右 margin 为 auto、`transform: translate(12px, -6px)`。

---

## 7. 后续维护约束

1. 批量图片相关接口必须同时校验路径穿越与符号链接真实路径，禁止访问根目录外的路径。
2. 缩略图与递增计数器等缓存必须使用有界 LRU，长生命周期服务中不得无限增长。
3. 不存在的目录必须返回明确错误，禁止静默返回空列表。
4. 前端自建接口统一使用 `api.fetchApi` / `api.apiURL`，禁止裸 `fetch`。
5. 前端资源版本号必须随代码改动同步递增，且清单与模块内引用版本必须一致。
6. 文本列表类节点必须声明 `INPUT_IS_LIST` / `OUTPUT_IS_LIST`，空结果兜底返回 `[""]`。
7. 节点的校验与执行路径必须对异常输入做兜底，禁止抛出未捕获异常导致工作流崩溃。
8. 接口异常处理不得向客户端泄露底层异常详情。
9. 批量加载图片节点最小宽度必须保证一行 4 张，且必须同时兼容 Classic 与 Nodes 2.0。
10. Nodes 2.0 下不要仅依赖 `height: 100%` 或 `node.size` 推导 DOM 高度，优先使用原生布局分配的 `computedHeight`；不要给 DOM Widget 保留 `computeSize`。
11. Nodes 2.0 标题样式必须写到 `.editable-text` 自身，并保持内容宽度以便 margin auto 生效。
12. 大型改动按可独立回退的逻辑单元拆分提交；功能落地后直接推送 `main`。
