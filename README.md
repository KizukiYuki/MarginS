# MarginS

> 相机照片边框与署名工具 · Windows 桌面应用 · 本地离线运行

MarginS 按《MarginS 产品与技术规划（v0.3）》从零构建：拖入 JPG/PNG 照片，按原图分辨率自动生成画布并套用边框，自动填入相机与拍摄参数，支持系统字体、可编辑署名、批量构图与导出。

- 技术栈：**Tauri 2 + Rust + WebView**（React 19 / TypeScript / Vite / Tailwind CSS / Radix Primitives / Zustand）
- 引擎：**Rust workspace**（`margin-domain` / `margin-media` / `margin-render` / `margin-io`）
  - 文字：Parley + Fontique + Swash（枚举系统字体、复杂文本排版与字形栅格化）
  - 合成：wgpu（DX12，硬件优先，自动回退 WARP；预览与导出共用同一套场景与渲染管线）
  - 图像：JPG/PNG 解码、EXIF Orientation、ICC → sRGB、Lanczos3 高质量缩放
- 平台：Windows 10 22H2 / Windows 11 x64（主要验证环境：Windows 11 + NVIDIA RTX 5060 Laptop GPU）

## 首发功能

### 三个内置边框（`.msframe` 打包资源）

| 模板 | 处理方式 | 默认参数（按原图短边 / 指定比例换算） | 6000×4000 示例 |
|---|---|---|---|
| 高斯模糊包围边框 `blur-frame`（默认推荐） | 完整保留原图，四周用同一张照片的放大模糊副本包围，底部放署名 | 左右/顶部留白 6%，底部署名区 12%，模糊强度 4.5%，背景压暗 14%，字号 2.8% | 6480×4720，留白 240，底 480，字 112 |
| 纯白相纸边框 `white-paper` | 纯白 `#FFFFFF` 底，完整保留原图，底部署名区更宽 | 左右/顶部 5%，底 10.5%，字号 2.6% | 6400×4620，留白 200，底 420，字 104 |
| 影院黑边 16:9 `cinema-black` | 16:9 纯黑画布，照片按约 2.35:1 cover 裁切，可拖动/滚轮缩放构图 | 上下留白 12.16%（可解锁分别设置），字号 150/4473，垂直偏移 9.5/4473 | 6000×3375，留白 410，槽 6000×2555，字 113 |

- **PSD 对照**：输入 7952×5304 的 3:2 照片时，`cinema-black` 得到 7952×4473，上下留白 544 px，照片槽 7952×3385，字号 150 px。使用 `Ink Free` 且署名为 `©Kizuki` 时，渲染出的文字可见包围盒为 x=3076–4874、y=4135–4284，PSD 参考为 x=3075–4874、y=4135–4284，中心差 ≤1 px。
- **高斯模糊**：在长边 1600 px 的降采样代理纹理上执行水平 + 垂直两遍可分离高斯模糊（预览用约 1024 px 代理），overscan 1.12 避免边缘暗晕；模糊后的背景上叠加压暗层，清晰照片保持 1:1 原始像素。

### 文字、署名与字体

- 占位符变量：`{camera}` `{make}` `{model}` `{lens}` `{focal}` `{aperture}` `{shutter}` `{iso}` `{date}` `{author}`；`{{` / `}}` 输出字面花括号。
- 相机市场名规范化词典（如 `SONY + ILCE-7RM3 → Sony a7RIII`），未命中时清洗 `Make + Model` 回退；可在“照片”页签为某台相机固定显示名，自动用于之后导入的同型号照片。
- 全局署名：随时修改、立即应用到全部照片与模板；留空时预览显示 `—`、导出时留空并提示；`©` 快捷按钮不强制加前缀。
- 系统字体：枚举全部已安装字体（当前测试机 225 个），下拉列表用当前文字做 WYSIWYG 预览，支持中文名/英文名/PostScript 名搜索、最近使用、收藏、滚动虚拟化。
- 缺失首选字体时按模板回退列表渲染并给出黄色提示（“选择替代字体” / “重新扫描字体”）；缺字时自动逐字回退并提示；文字过长自动缩小字号（`autoFit`）。
- 画布内双击署名区可直接编辑（`Enter` 确认、`Esc` 取消）。

### 界面、设置与主题

- **设置入口**：顶栏齿轮按钮或 `Ctrl+,` 打开设置弹窗，分“通用 / 外观 / 关于”三页；所有设置即时生效并自动保存到 `settings.json`（v2，兼容旧版配置并自动补默认值）。
  - 通用：关闭应用前确认（默认开）、启动时恢复上次照片（默认关）。
  - 外观：主题（跟随系统 / 浅色 / 深色）、界面缩放（80%–150%，步进 5%）、界面字体大小（小 / 标准 / 大 / 特大，仅影响软件界面，不影响照片边框文字）、减少动画（同时遵循 Windows“减少动态效果”设置），以及“恢复外观默认值”。
  - 关于：版本号、渲染设备（GPU/后端/是否软件渲染）、系统字体数量与 Ink Free 可用性、应用数据与模板目录（可直接打开文件夹）、本地离线说明。
- **明暗主题**：完整语义化颜色 token（surface/line/content/accent/状态色/舞台），支持跟随系统、浅色、深色；顶栏太阳/月亮按钮可一键在浅色与深色间切换（跟随系统模式下切换为与当前实际主题相反的固定模式）；窗口标题栏与底色同步；主题只影响界面，不改变导出像素。
- **弹窗动效**：所有弹窗居中由独立 flex 视口负责，面板只做 opacity/scale/translateY 动画，修复了动画覆盖居中 transform 导致的“先右下角再跳中间”；模板图库使用 FLIP 从触发按钮/卡片位置展开并收回，支持“减少动画”与系统减少动效偏好。
- **界面缩放与字体**：界面缩放通过 WebView 原生 `setZoom` 实现，画布会重新测量适配；界面字号统一收敛为语义排版 token（`ui-micro` 到 `ui-display`），按钮/输入框改为自适应最小高度，大字号下不裁切。

### 关闭图片、退出确认与会话

- **关闭当前图片**：顶栏“关闭图片”按钮、照片页签底部按钮或 `Ctrl+W`；只从当前列表/会话移除，释放缩略图与预览缓存、作废在途预览，**不删除、不移动、不修改原文件**；自动选中相邻照片，没有照片时回到空状态，并弹出轻提示。
- **全部关闭**：照片侧栏顶部“全部关闭”；超过 1 张时先确认（导出进行中会提示“当前导出任务会继续完成”），只关闭 1 张时等同关闭当前图片。
- **启动恢复策略**：默认**不恢复上次照片列表**（升级后首次启动会忽略并清理旧 `session.json` 中的照片路径），模板、参数、文字样式、署名与其它设置仍照常恢复；需要恢复照片可在“设置 → 通用”打开“启动时恢复上次照片”，切换时立即重写会话。
- **退出确认**：点击窗口关闭按钮、任务栏关闭或 `Alt+F4` 默认弹出“退出 MarginS？”确认框（默认焦点在“取消”，危险按钮“退出应用”）；正在导出时始终提示并可在确认后取消剩余导出；可勾选“以后不再询问”（同步关闭设置开关）；无照片时按 `Ctrl+W` 也走同一退出流程。
- **持久化队列**：设置约 300 ms、会话约 600 ms 防抖，同一文件只保留最新载荷并串行写入；关闭图片、切换恢复开关、窗口失焦/隐藏、退出确认前都会立即 `flush` 落盘；保存失败会以 Toast 或退出确认框内红色提示告知，退出确认中可选择“仍要退出”或“取消”。

### 照片与批量

- 输入只支持 JPG/JPEG/PNG；读取 EXIF Orientation、Make/Model/LensModel/焦距/光圈/快门/ISO/DateTimeOriginal/Copyright；非 sRGB ICC 自动转换到 sRGB；PNG 透明区域按模板背景合成，导出不保留透明通道。
- 多选/拖入文件或文件夹；损坏或不支持的文件（WebP、RAW 等）跳过并汇总原因；缩略图栏只在批量时出现，缺失 EXIF 的缩略图带小标记。
- **全局样式、逐张构图**：模板、边框参数、文字、署名、字体、导出设置全局生效；构图（缩放/位置）逐张保存，只在影院黑边等 cover 模板生效；提供显式的“应用到全部”按钮；切换到不裁切模板再切回时构图仍保留。
- 影院黑边：画布内按住拖动调整取景，照片槽内直滚滚轮缩放照片，`Ctrl+滚轮` / `空格+拖动` 缩放/平移整个视图；非 cover 模板不响应裁切拖动。
- 撤销/重做：参数、文字、署名、字体、颜色、构图、模板切换；滑块拖动松手记一步，连续输入按 500 ms 合并。
- 会话自动恢复：重启后恢复照片列表、当前照片、模板、参数、文字样式、署名与逐张构图；失效的照片路径会被跳过并提示。

### 模板管理

- `.msframe` = ZIP（`template.json` + `preview.png` + 可选 `assets/`），声明式模板，受限数学表达式（`+ - * /`、括号、`min/max/round/floor/ceil/clamp`）。
- 内置模板资源与用户模板走同一套解析与校验；安全限制：包 ≤4 MB、条目数 ≤24、解压总量 ≤6 MB、禁止路径穿越/可执行文件、校验未定义变量/循环依赖/越界/未知图层。
- 我的模板：调参后“另存为我的模板”、保存修改、重命名、删除、导入/导出 `.msframe`；内置模板只读。
- 模板表达式支持未来扩展的 `image` / `shape` 图层时会明确提示“模板需要更新版本”。

### 导出

- JPEG（质量 95、4:4:4 色度采样）或 PNG（无损 + sRGB chunk）；画布尺寸按每张原图自动计算，不放大照片。
- 后台队列逐张导出，进度、当前文件名、预计剩余时间、取消（已完成文件保留）、逐张错误汇总；单张失败不终止整批。
- 默认命名 `原文件名_模板名.扩展名`，同名自动追加 `(2)`/`(3)`；临时文件写入 + 重命名，绝不覆盖原图或已有文件。
- 默认不写入 GPS/EXIF；可选“保留相机与拍摄参数”（只写入白名单字段：Make/Model/LensModel/焦距/光圈/快门/ISO/DateTimeOriginal/Orientation，绝不写 GPS）与“保留版权信息”（仅原文件已有 Copyright 时写入）。
- 画布超过适配器 `max_texture_dimension_2d`（本机 16384）或 16384 px 时，按比例整体缩小并在导出摘要中明确提示实际输出尺寸。
- 导出完成后可直接“打开所在文件夹”。

### 快捷键

`Ctrl+O` 添加照片 · `Ctrl+Shift+O` 添加文件夹 · `Ctrl+E` 导出 · `Ctrl+,` 打开/关闭设置 · `Ctrl+W` 关闭当前照片（没有照片时走关闭应用流程）· `Ctrl+Z` / `Ctrl+Y` 撤销/重做 · `Delete` 从列表移除当前照片（不改原文件）· `0` 适合窗口 · `1` 100% · `空格+拖动` 平移视图 · 双击文字编辑。

### 图标与安装包同步

- 单一图标源为 `scripts/make_icons.py`：一次生成 `src-tauri/icons/` 下全部 PNG、含 16/24/32/48/64/128/256 帧的 `icon.ico`，以及前端 `src/assets/icon.png`；小尺寸单独简化细节。
- `tauri.conf.json` 配置了完整图标清单与 NSIS `installerIcon`/`uninstallerIcon`；Rust `setup` 中显式设置窗口图标，使 EXE、安装包、快捷方式、标题栏/任务栏与应用内 Logo 一致。
- 修改图标只改生成脚本（或后续母版），然后运行 `npm run icons`；打包后运行 `npm run verify:icons`（`scripts/verify_icons.py`）逐像素校验生成文件、`margins.exe` 与 NSIS 安装包图标，不一致时直接失败并指出是哪个产物未更新。

## 工程结构

```text
MarginS/
├─ apps/desktop/                 # Tauri 2 桌面应用
│  ├─ src/                       # React 界面、Zustand 状态、预览调度、组件
│  ├─ src-tauri/                 # 命令路由、预览线程、批处理导出、模板管理、图标
│  ├─ package.json
│  └─ vite.config.ts
├─ crates/
│  ├─ margin-domain/             # 模板/表达式/画布求解/场景/变量/相机词典
│  ├─ margin-media/              # JPG/PNG 解码、EXIF、ICC、缩放、编码、EXIF 写回
│  ├─ margin-render/             # 系统字体、Parley/Swash 文字、wgpu 合成、编码
│  └─ margin-io/                 # `.msframe` 打包校验、原子写入、安全命名、状态文件
├─ templates/                    # 三个内置模板（template.json + preview.png + .msframe）
├─ tests/                        # 测试说明与验证脚本入口（Rust 测试位于各 crate）
├─ scripts/                      # 模板打包、图标生成、golden 检查、窗口截图
├─ docs/                         # 架构说明、P0 验证报告、格式与测试说明
├─ Cargo.toml
└─ README.md
```

## 开发与运行

环境要求：Windows 10/11 x64、WebView2 Runtime、Rust stable（rustup，MSVC 工具链 + Windows SDK）、Node.js 20+、npm。

```powershell
# 1. 前端依赖
cd apps/desktop
npm install

# 2. 开发模式（启动 Vite 开发服务器 + Tauri 窗口）
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
npm run tauri dev

# 3. 生产构建（前端 + Rust release + NSIS 安装包）
npm run tauri build
```

也可以直接运行已编译的开发可执行文件前先执行 `npm run build`，或使用仓库根目录的 Cargo 命令：

```powershell
cargo check -p margins
cargo build -p margins
```

### 常用脚本

```powershell
# 重新生成内置模板 preview.png 与 templates/*.msframe
python scripts/build_templates.py

# 重新生成全部图标（前后端 + 多帧 ICO）
npm run icons

# 打包后校验生成文件、EXE 与 NSIS 安装包图标是否一致
npm run verify:icons

# 用渲染 CLI 生成指定模板样张（用于 PSD 对照/性能测量）
cargo run -p margin-render --example render_cli -- "input.jpg" cinema-black "out.jpg" "©Kizuki" export
```

## 测试

```powershell
# Rust 单元测试（domain / media / render 字体与编码 / io）
cargo test -p margin-domain -p margin-media -p margin-io

# 合成输入的 wgpu 黄金图测试（三模板几何、纯白边、黑边、文字、模糊边缘、1:1 照片）
cargo test -p margin-render --test synthetic_golden

# 前端辅助函数测试
cd apps/desktop && npm test
```

已覆盖的测试点：

- 规划文档 3.5 节全部输出示例数字（三模板 × 四种分辨率）。
- PSD 7952×5304 影院黑边几何与文字位置（domain 测试）。
- 表达式安全求值（拒绝未知函数/脚本字符/除零/语法错误）与循环依赖校验。
- 相机规范化词典、`{camera}` 等变量格式化、缺失值 preview/export 策略。
- EXIF Orientation 1–8（旋转/翻转/转置）、PNG 透明往返、JPEG 往返、不支持的格式提示。
- `.msframe` 打包/加载等价、ZIP 路径穿越与可执行条目拒绝、内置 id 冲突、原子导出不覆盖同名文件。
- wgpu 合成：三模板在合成 1200×800 输入上的画布尺寸、纯白边/纯黑边、照片 1:1、署名像素、模糊边缘无暗晕与透明漏边。
- 前端：参数夹取、模板修改检测、自定义模板生成、ID 清洗、标题像素估算；settings v2 迁移与缩放夹取、主题解析、界面字体档位归一化、session v2 载荷（恢复开关开/关、构图过滤）、关闭当前/全部照片后的 store 状态与立即落盘。
- 图标校验：`npm run verify:icons` 检查 PNG/ICO 每帧与母版一致，并通过 Windows `PrivateExtractIcons` 提取 EXE/安装包图标做 32/48/128/256 px 逐像素比对。
- 主题对比度：`python scripts/check_contrast.py` 检查深/浅两套 token 的关键组合（正文/标题/次级文字/强调/状态提示）均 ≥ 4.5:1。

更多验证结果与限制见 `docs/P0-验证报告.md` 和 `docs/测试说明.md`。

## 已构建产物

- Release 可执行文件：`target/release/margins.exe`
- NSIS 安装包：`target/release/bundle/nsis/MarginS_0.1.0_x64-setup.exe`（约 5.5 MB；安装时通过官方 downloadBootstrapper 准备 WebView2 Runtime；安装程序/卸载程序、快捷方式与 EXE 图标已同步为 MarginS 图标）
- 验证截图与样张：`test-output/`（不纳入版本控制）
- P0 性能与验收数据：`docs/P0-验证报告.md`

## 本地数据

应用数据目录（Windows）：`%APPDATA%\com.margins.desktop\`

- `settings.json`（v2）：署名、上次模板、最近/收藏字体、导出目录/格式、隐私选项、相机显示名覆盖，以及 `confirmOnClose`、`restorePhotosOnLaunch`、`themeMode`、`uiScale`、`uiFontScale`、`reduceMotion`；旧版 v1 自动补默认值迁移，损坏文件保留 `.corrupt` 备份后回到默认值。
- `session.json`（v2）：模板/参数/文字样式/署名始终保存；照片路径、当前照片与逐张构图仅在开启“启动时恢复上次照片”时保存和恢复，关闭时写入空照片数据并清掉旧照片路径。
- `templates/*.msframe`：我的模板。
- 外观缓存：`localStorage["margins.appearance"]` 仅用于启动首帧的主题/字号/动效同步，加载 `settings.json` 后以文件为准覆盖。
- 会话文件只保存路径，不复制用户照片；全流程离线、不上传照片、无遥测。

## 首版边界与已知限制

- 仅 Windows；仅 JPG/JPEG/PNG 8-bit 输入；不做 RAW/HEIC/WebP/AVIF；不做通用 PSD 导入。
- 不做可视化模板编辑器（模板能力为内置模板调参 + 保存/分享 `.msframe`）。
- 100% 查看时为保证流畅，预览仍由视口级高清帧（长边最高 2560 px）放大显示；M3 规划中的按视口瓦片从原图直接渲染尚未实现（导出始终按原始自然像素重新栅格化，不受影响）。
- 导出首版不写 ICC 配置文件本体：JPEG 按 sRGB 数值输出，PNG 写入 sRGB chunk；宽色域输入在导入阶段已通过 Little CMS 转换到 sRGB。
- 超大画布（超过 GPU 位图上限）采用整体等比缩小保护，分块无损渲染按规划留到 M3。
- “重新扫描字体”会刷新字体列表；应用启动后新安装的字体在重启 MarginS 后才会进入排版引擎，这是 Fontique 字体数据库初始化的限制。
