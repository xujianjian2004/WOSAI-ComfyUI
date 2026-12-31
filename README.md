# WOSAI-ComfyUI

WOSAI-ComfyUI v2.1.24 是穿山阅海维护的 ComfyUI 节点与画布增强扩展。它提供 21 个后端节点，以及配色、布局、连线、收藏、运行高亮和画布面板等前端增强能力。

## 界面预览

以下截图取自经典画布、暗色主题、100% 缩放的真实运行界面（点击可查看原尺寸）。

![画布与节点](docs/images/canvas-overview.webp)

| 配色与上色预设 | 对齐工具 |
| :---: | :---: |
| <a href="docs/images/color-and-presets.webp"><img src="docs/images/color-and-presets.webp" width="100%" alt="配色悬浮条与按节点类型快速上色预设"></a> | <a href="docs/images/align-toolkit.webp"><img src="docs/images/align-toolkit.webp" width="100%" alt="对齐工具面板"></a> |
| 选中节点后浮动出现配色条；「预设」按节点类型提供纯色与渐变方案，可批量上色。 | 排列、四向对齐、等宽/等高/等尺寸与单侧拉伸；面板自动避开顶部工具栏。 |

| 悬浮球启动器 | 提示词预设管理 |
| :---: | :---: |
| <a href="docs/images/launcher-orbs.webp"><img src="docs/images/launcher-orbs.webp" width="100%" alt="悬浮球与收藏/配色/对齐/节点四个子球"></a> | <a href="docs/images/preset-manager.webp"><img src="docs/images/preset-manager.webp" width="100%" alt="提示词预设管理节点"></a> |
| 点击悬浮球展开子球，快捷键 `C` / `P` / `D` / `J` 可直达对应面板。 | 按分类检索中英文提示词预设，支持分页、导入导出与单条/全部输出。 |

## 安装

### 环境要求

- **ComfyUI**：宿主环境（建议 `0.2.0` 及以上）。
- **Python**：`>=3.9`（见 `pyproject.toml` 的 `requires-python`）。
- **Node.js**：`>=18`（见 `package.json` 的 `engines`），仅前端构建与测试需要（Windows 下命令为 `npm.cmd`）。
- **运行时依赖**：`torch`、`numpy`、`Pillow`、`aiohttp` 由 ComfyUI 宿主提供；本插件不单独安装，其中 `aiohttp` 仅在 `requirements.txt` 中作为可选的开发/测试依赖出现，与 README 措辞一致。

### ComfyUI Manager

在 ComfyUI Manager 搜索 `WOSAI-ComfyUI`，安装后重启 ComfyUI。

### 手动安装

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/xujianjian2004/WOSAI-ComfyUI.git
```

本插件不单独安装 `torch`、`numpy`、`Pillow` 或 `aiohttp`；它们应由 ComfyUI 宿主环境提供。

## 后端节点

| 节点 | 分类 | 实际功能 |
| --- | --- | --- |
| `WOSAI_SizeSelect` | 图像 | 预设或手动尺寸选择；可处理 IMAGE、MASK、LATENT，输出 image、mask、latent、width、height。支持 Crop 与 Scale；接入 VAE 时可对处理后的图像编码。 |
| `WOSAI_OmniSlider` | 工具 | 单个动态数值输出控制节点。前端将配置保存到隐藏 `ch1_cfg`，后端按配置输出 FLOAT 或 INT，通配端口可连接两类数值输入。 |
| `WOSAI_TitleNote` | 画布 | 无输入输出的纯前端标题/注释节点；样式与内容保存在工作流中。 |
| `WOSAI_IgnoreGroups` | 画布 | 无输入输出的输出节点；前端用于选择并切换工作流编组的忽略/旁路状态。 |
| `WOSAI_LogicSwitch` | 逻辑 | 逻辑开关节点（布尔条件切换）：在 `true_input` / `false_input` 之间切换输出；`condition` 未连接时由 `Default_Input` 开关决定回落到哪一路。输入/输出均为任意类型（anytype），端口标签随界面语言切换。 |
| `WOSAI_Selector` | 逻辑 | 可编辑标签按钮选择器，输出从零开始的整数序号。 |
| `WOSAI_BooleanSelector` | 逻辑 | 使用紧凑双按钮选择并输出布尔值。 |
| `WOSAI_CommonColor` | 工具 | 提供 46 个随中英文界面本地化的常用颜色预设（含 WOSAI 品牌与语义色）和自定义取色器；输出可直连空图像颜色的整数值，以及规范化的 `#RRGGBB` 字符串。 |
| `WOSAI_PointsEditor` | 图像 | 在批次图像上标注正向点、负向点与矩形框，输出原图像素坐标和帧序号。 |
| `WOSAI_ImageCompare` | 图像 | 使用交互式分割线对比两张图像。 |
| `WOSAI_PresetPromptSelector` | 提示词 | 中英文提示词预设管理；默认显示 6 个预设，支持分页、重命名、导入、导出、清空和单条/全部输出切换。 |
| `WOSAI_BatchLoadImages` | 图像 | 支持上传列表或扫描 input/output 文件夹，来源可选「本机磁盘」访问任意盘符的绝对路径，文件夹路径支持拖入文件夹识别（优先读取 Electron/file URI 完整路径；桌面文件夹按名称反查真实桌面目录并直接以本机路径扫描；其余无法读取路径时自动递归读取文件夹并复制到输入目录加载），含目录浏览、勾选子集、自然/时间排序、格式筛选、子目录、RGBA 与遮罩；输出图像、文件名、透明遮罩与元数据。批量模式会把选中图片统一到出现最多的尺寸（等比缩放 + 居中填充），尺寸不一致不再报错。 |
| `WOSAI_PromptQueue` | 提示词 | 面板维护提示词队列，支持新增、导入 TXT/文件夹与拖拽拆分，逐条或当前入队；也可接上游文本列表按序号取词。 |
| `WOSAI_BatchPrompt` | 提示词 | 可编辑提示词卡片网格：支持批量执行、单选执行、新增/移动/删除卡片、文本追加/替换导入、按行与 TXT 文件夹导入、清空、停止执行及撤销；输出当前提示词与编号，支持上游 `prompts` 覆盖与最大任务数内联确认。 |
| `WOSAI_BatchEnhancedSettings` | 提示词 | 批量增强设置输出：执行间隔时间、从指定编号继续、随机编号执行与执行范围（只执行当前线/执行整个工作流），连接批量提示词后控制提交顺序与工作流裁剪。 |
| `WOSAI_BatchSaveImages` | 图像 | 把图像批次保存到输出目录内的子目录；支持保持原文件名/前缀/后缀/原名+序号/原名+时间戳/自定义模板（`%原文件名% %序号% %date:yyyyMMdd% %宽% %高% %扩展名%`），文件夹策略（固定/新建序号/新建时间戳）、同名文件策略（加序号/覆盖）、格式转换与质量、工作流信息嵌入（PNG/JPG/WebP/GIF/TIFF，BMP 跳过），可接批量加载图片的文件名输出沿用原文件名；输出本次实际保存目录（绝对路径）与保存数量。 |
| `WOSAI_ClearCache` | 工具 | 任意内容透传，按开关释放已加载模型与执行缓存（与原生 `/free` 同一套队列标志位）。 |
| `WOSAI_TextListDisplay` | 图像 | 批量展示文本：把批量文本逐条显示为可滚动卡片列表，面板高度随内容自适应；自动拆分 QwenTE 逐帧拼接文本（`====== 第N帧 ======`，反推节点需设为「逐帧」模式才会输出多条），可选接入批量加载图片的文件名标注来源，支持单条/全部复制与导出 TXT。 |
| `WOSAI_QwenTEModelLoader` | 提示词 | 基于 llama.cpp 加载本地 Qwen3-VL / Qwen3.5-VL / Qwen3.6-VL / Qwen3.8-VL / Qwen3.8-Flash-Next 模型（models/LLM）；支持 mmproj、思考模式、上下文、GPU 层数、KV 缓存量化、MoE 专家上 CPU、推理强度、MTP 推测解码与 Flash Attention；输出 `qwen_model`。 |
| `WOSAI_QwenTEImageInfer` | 提示词 | 使用已加载 Qwen 模型推理，支持图片（最多 8 路多图）、逐帧、视频抽帧与纯文本模式；可配置帧数、最大边长、生成参数、种子、保留 think 块与生成后自动卸载；可选接入 Skill 加载器，输出 `text`。 |
| `WOSAI_QwenTEUnload` | 提示词 | 卸载 Qwen 模型并释放显存，任意输入原样透传。 |

### SizeSelect

- 预设分辨率：SD 480P、HD 720P、FHD 1080P、QHD 2K+。
- 支持 3:2、2:3、4:3、3:4、16:9、9:16、21:9、1:1。
- 手动宽高最小 256、按 `align_multiple` 对齐（默认 8 = latent 压缩率，可在节点上改，1–128），UI 输入上限 16384（ComfyUI 通用分辨率上限，原为 2048；通过 API 调用时后端不夹上限）；超大尺寸会显著增加显存/内存占用，请按需设置。
- 节点底部实时回显**真实像素总量（MP）与 latent 网格**：同一档位切换宽高比时面积并不守恒（例：FHD 档位 1:1 为 1.00 MP，21:9 为 2.64 MP），显存与采样耗时正比于面积而非单边长度，超过 4 MP 会以警示色提示。
- `Crop` 按目标比例中心裁剪后缩放；`Scale` 按输入尺寸与倍率缩放。
- 连接 image 时同步处理 image/mask；仅连接 latent 时处理 latent；无图像和 latent 时输出尺寸与空 latent。
- latent 缩放保留 `batch_index` 等附加元数据，支持 VAE/latent 声明的非 8× 空间压缩比，并同步处理 `noise_mask`。

### LogicSwitch

- `condition`（可选）：为 True 时输出 `true_input`，为 False 时输出 `false_input`。
- `Default_Input`（开关）：当 `condition` 未连接时，决定回落到 `true_input`（开）还是 `false_input`（关）。
- 某一路输入缺失时按逻辑返回另一路或 `None`，便于做条件短路与缺省兜底。

### BatchPrompt / BatchEnhancedSettings

- 批量提示词把卡片内容保存到 `prompts_json`，`index` 输出当前选中的提示词与 1 起始编号；空卡片保留槽位但不参与后端索引。
- 文本导入支持逐行、编号/项目符号列表、`---` 分段、代码围栏与 JSON 数组/对象，条目上限 512、单条长度上限 65536，超出自动截断并提示。
- 批量执行按「从指定编号继续」过滤、按「随机编号执行」打乱顺序；超过最大任务数时只在面板内联确认，不使用浏览器原生弹窗。
- 批量增强设置控制提交间隔、续跑编号、随机顺序与执行范围；只执行当前线时仅保留提示词节点、下游节点及其上游祖先。
- 停止执行会清除已提交与尚未执行的队列任务；删除、清空与替换导入支持撤销，界面文案随 ComfyUI 语言即时切换。

### QwenTE

- 从 `comfyUI-llama-TE` 迁移图像推理及其依赖：模型加载器、图像推理、卸载模型；模型类型为 `WOSAI_QWEN_TE_MODEL`，与原插件并存不冲突。
- 模型文件放在 `models/LLM` 根目录内，加载前校验路径穿越与符号链接逃逸；分片 GGUF 只显示第一片并校验分片完整性。
- 图像推理输入模式内部值 `image` / `frames` / `video` / `text`，界面随中英文切换显示；逐帧模式按 `====== 第N帧 ======` 拼接，多个图片端口在图片模式只取各自首帧。
- 可选 `skill_loader` 端口兼容原插件 `QWEN_TE_SKILL` 输出；未安装 Skill 加载器节点时可不连接。
- Qwen3.8 系列未手动改动采样时自动使用推荐参数，推理强度可选 `xhigh` / `medium` / `low`；MTP 在 WOSAI 中以开关 `mtp_enabled` 表示。
- 依赖 Python 包 `llama-cpp-python`；使用新节点需重启 ComfyUI，前端选项文案需硬刷新页面。

## 前端增强功能

| 模块 | 功能 |
| --- | --- |
| NodeColor / ColorBar | 节点和分组配色、纯色/渐变、标题样式、取色历史、预设与快捷悬浮球。 |
| LayoutToolkit / HubBar | 节点对齐、分布、尺寸处理、搜索、替换、连线规划和快捷 HUD。 |
| LinkFX / RunHighlight | 连线视觉效果、运行中的节点与编组高亮。 |
| SaveNode / TextFavorites | 收藏节点、收藏文本、分类、搜索、导入导出与快捷键。 |
| Settings / VisualFX / PanelDrag | WOSAI 设置面板、画布背景效果和通用浮层拖拽。 |
| i18n | 中英文界面与节点端口标签；语言变化通过设置和 DOM 事件同步。 |

### 入口分工

- 启动器：打开收藏、颜色、对齐、节点、背景、连线和设置模块。
- 选区 HUB：只显示当前选区的高频操作；低频工具放入节点操作面板。
- 悬浮条：保留高频对齐；完整对齐、尺寸和拉伸工具集中在快捷对齐面板。
- 右键菜单：提供当前上下文的单一入口，不重复铺开完整工具箱。
- 设置中心：承载背景、连线、外观、性能、菜单和配置导入导出等全局设置。

前端样式位于 `web/styles/`，共享模块位于 `web/shared/`。颜色与分辨率的前后端共享配置位于 `web/data/`。运行时按需加载的 CSS 与 `extension.json` 中的样式清单均使用 `/extensions/WOSAI-ComfyUI/styles/` 路径。

## 快速上手

- **启动器（悬浮球）**：点击画布上的 WOSAI 悬浮球，快速打开收藏、配色、对齐、节点、背景、连线与设置模块。
- **配色**：`NodeColor` / `ColorBar` 可为节点和分组上色（纯色或渐变），并保存取色历史、预设与快捷悬浮球。
- **收藏**：`SaveNode` 收藏节点、`TextFavorites` 收藏文本，支持分类、搜索、导入导出与快捷键。
- **快捷键**：`IgnoreGroups` 通过 `igShortcut`（默认 `i`，可在设置中修改）切换选中编组的忽略/旁路；收藏面板支持单条/全部输出、重命名、导入导出等快捷操作。
- **设置中心**：承载背景、连线、外观、性能、菜单与配置导入导出等全局设置；语言可在设置中切换，界面与节点端口标签随之本地化。

## 服务端接口

| 接口 | 方法 | 用途 |
| --- | --- | --- |
| `/api/wosai/color_presets` | GET / POST | 读取或保存 NodeColor 的最近颜色与自定义预设。 |
| `/api/wosai/device_info` | GET | 读取已脱敏的运行环境、硬件和路径状态。 |
| `/api/wosai/device_info/open_path` | POST | 打开设备面板中已登记的目录；拒绝显式跨站请求。 |
| `/api/wosai/probe_image_size` | GET | 探测 ComfyUI 输入目录中的图片尺寸，供 SizeSelect 前端兜底使用。 |
| `/api/wosai/batch_save/open_output` | POST | 打开批量保存图片节点当前设置的输出子目录；拒绝显式跨站请求，且只允许输出目录内的路径。 |

服务端接口不可用时，前端会对相应功能降级处理。

## 兼容性

### 版本与画布

- 最低声明的 ComfyUI 版本：`0.2.0`。
- 同时支持 **LiteGraph 经典画布** 与 **Nodes 2.0** 两套界面。

### Nodes 2.0

- `SizeSelect` 在可用时注册 Nodes 2.0 V3 Schema；旧版环境保留 V1 节点定义。

### Classic 画布

- `NodeColor`、`OmniSlider`、`SizeSelect`、`TitleNote` 与 `IgnoreGroups` 均包含 LiteGraph 经典画布的兼容处理。

### 其它

- `LogicSwitch` 为后端逻辑节点，前端仅通过 `web/logic-switch.js` 做端口标签国际化，无 Nodes 2.0 兼容负担。
- Screen EyeDropper 依赖浏览器的 `EyeDropper` API；不支持时自动降级。

## 验证与测试

```bash
npm test
npm run quality
npm run check:i18n
npm run check:integrity
npm run benchmark:frontend
npm run test:comfy
npm run test:ui
npm run release:package
npm run lint
```

- `npm test`：运行 `web/shared/` 中的纯函数单元测试。
- `npm run quality`：依次运行 ESLint、设计令牌检查、前端测试、i18n、版本/作者、共享数据、项目完整性、体积预算、性能基准和发布静态检查；GitHub Actions 使用同一命令。
- `npm run check:i18n`：校验中英文语言包、静态 `t()` 调用、节点元数据和紧凑英文标签长度。
- `npm run check:integrity`：解析全部 JSON，核对内部导入、扩展资源、依赖声明、包锁版本和代码空白字符。
- `npm run benchmark:frontend`：重复测量 800 节点布局、5000 条节点搜索和 2000 条 SaveNode 数据清洗，并执行中位数/P95 预算。
- `npm run test:comfy`：访问已启动 ComfyUI 的真实资源服务，从清单入口递归验证共享模块、清单样式与运行时动态样式路径。
- `npm run test:ui`：使用 Playwright 在 Classic 与 Nodes 2.0 中验证 CommonColor 的真实指针/下拉/端口交互、176% 缩放命中、Preset Manager 窄宽度布局、180 节点压力和连续重载。
- `npm run release:package`：生成确定性 ZIP 和 SHA-256，并在隔离的 `ComfyUI/custom_nodes` 目录验证校验和、内部 import、安装内容与语法。
- `npm run lint`：检查 WOSAI CSS/JS 中的设计令牌、硬编码样式与 i18n 问题。

正式发布仍需在目标 ComfyUI 版本中保留 Classic / Nodes 2.0 截图，并对实际 GPU/VAE 模型组合做一次完整工作流执行。

## 项目结构

```text
WOSAI-ComfyUI/
├── nodes/                 # 后端节点定义
├── wosai_core/            # 注册表、配置与服务端接口
├── web/
│   ├── *.js               # ComfyUI 前端扩展入口
│   ├── shared/            # 可复用模块与单元测试
│   ├── styles/            # 设计令牌、主题与功能样式
│   ├── locales/           # 中英文翻译
│   └── data/              # 调色板数据
├── scripts/               # Lint 与 ComfyUI 宿主回归脚本
├── dev/                   # 未接入运行时的前端地基与内部审计（不随发布包分发）
├── tests/                 # Python、aiohttp 与 Playwright 宿主测试
├── workflows/             # 示例工作流
├── docs/                  # 技术报告、发布清单与 README 截图
└── extension.json         # 扩展资源清单
```

## 许可证

[MIT License](LICENSE) · 作者：穿山阅海

本项目**主体**按 MIT 授权。其中 5 个前端文件是 GPL-3.0 许可项目的衍生作品，
按 **GPL-3.0-or-later** 授权，**不适用** MIT 条款：

| 文件 | 来源项目（许可） |
| --- | --- |
| `web/auto-connect.js` | [ComfyUI-KJNodes](https://github.com/kijai/ComfyUI-KJNodes)（GPL-3.0，kijai） |
| `web/performance-mode.js` | 同上 |
| `web/shared/graph-utils.js` | 同上 |
| `web/ignore-groups.js` | [Goohaitools-comfyui](https://github.com/goohai/Goohaitools-comfyui)（GPL-3.0，goohai） |

完整条款见 [LICENSE-GPL-3.0](LICENSE-GPL-3.0)；完整署名、出处与审计记录见
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 发布维护

- 版本变更见 [CHANGELOG.md](CHANGELOG.md)。
- 双前端兼容工作流见 `workflows/WOSAI_frontend_compat_test.json`。
- 发布前按 [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) 完成自动门禁与人工回归。
- 已启动本地 ComfyUI 时，可执行 `npm run release:check` 完成质量门禁、真实资源/UI 回归和发布包验证。
