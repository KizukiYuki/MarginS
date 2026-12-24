# MarginS 架构说明

## 1. 总览

```text
┌───────────────────────────── WebView（只做界面）─────────────────────────────┐
│ React 19 + TypeScript + Vite + Tailwind CSS + Radix Primitives + Zustand    │
│ 空状态 / 模板图库 / 缩略图栏 / 画布显示 / 边框·文字·照片面板 / 导出 / Toast   │
└──────────────▲───────────────────────────────────────────────┬──────────────┘
               │ 二进制预览包（4B 头长 + JSON 布局头 + JPEG 帧）       │ 类型化 JSON 命令
               │ frameId/revision 丢弃过期帧；请求 latest-wins        ▼
┌──────────────────────────── Tauri 2（apps/desktop/src-tauri）─────────────────┐
│ commands.rs：命令路由  preview.rs：预览渲染线程（LRU + latest-wins）           │
│ import.rs：路径展开/解码/缩略图  export.rs：批处理导出（独立 SceneRenderer）     │
│ templates.rs：模板管理  state.rs：应用数据/字体/GPU 就绪状态                   │
└───────┬───────────────────┬───────────────────┬──────────────────────────────┘
        │                   │                   │
┌───────▼────────┐  ┌───────▼────────┐  ┌───────▼────────────┐
│ margin-render  │  │  margin-media  │  │     margin-io      │
│ Fontique/Parley│  │ zune-jpeg/png  │  │ .msframe zip 校验  │
│ Swash 字形      │  │ kamadak-exif   │  │ 安全命名 / 原子写入 │
│ wgpu 合成/模糊  │  │ lcms2 ICC→sRGB │  │ 状态 JSON / 内置模板│
│ JPEG/PNG 编码   │  │ Lanczos3 缩放  │  │                    │
└───────┬────────┘  │ EXIF 白名单写回 │  └────────────────────┘
        │           └───────┬────────┘
┌───────▼───────────────────▼────────────────────────────────────────────────┐
│ margin-domain：模板数据模型 / 受限表达式 / 画布求解 / 场景快照 / 变量 / 相机词典 │
└────────────────────────────────────────────────────────────────────────────┘
```

## 2. 场景快照（Preview / Export 共用）

前端每次将完整 `SceneRequest` 交给 Rust，不依赖任何隐藏后端状态，因此可重放、可测试：

- `template`：模板 JSON 定义（含参数声明、变量表达式、图层、字体描述、缺失值策略）。
- `params`：参数覆盖值；求解器按模板范围夹取后使用。
- `text`：文字内容、显示开关、字体覆盖、颜色、不透明度、自动缩放、字距。
- `author`、`metadata`（含用户相机显示名覆盖）、`source`（旋正后 `SW×SH`）、`composition`（`zoom`/`centerX`/`centerY`）。
- `preview`：选择缺失值策略（预览 `—`，导出留空）。
- `maxDimension`：仅在导出时按 GPU `max_texture_dimension_2d` 与 16384 上限保护。

`margin-domain::solve_scene` 输出 `SolvedLayout`：最终画布、自然画布、缩放系数、背景色、解析后的图层（Backdrop/Photo/Text）、解析后的参数（含像素换算标签）、警告、字体请求。表达式求值器按需递归解析变量并检测循环依赖；画布先求 `W` 再求 `H`，保证 `slotW → W → H → bar` 的依赖顺序。

## 3. 文字管线

1. `FontCatalog` 在启动时由后台线程通过 Fontique（Windows DirectWrite 后端）枚举系统字体；Swash 读取每个字体的 PostScript 名与本地化家族名。字体目录只存数据，不嵌入字体文件。
2. 渲染线程持有独立 `parley::FontContext` / `LayoutContext` / `swash::ScaleContext`。为每个文字层构建有序字体族列表（模板/用户首选 → 模板回退列表 → `sans-serif` 通用族）。
3. 首次排版测量自然宽度；当 `autoFit.enabled` 且超出可用宽度时，按比例迭代缩小到 `minScale`；仍超限才标记 `overflow`（内置模板 `maxLines=1`）。
4. **视觉对齐**：第一遍遍历使用 Swash 测量实际字形墨迹的包围盒，把可见像素中心对齐到文字框中心 + 模板偏移（`captionOffsetRatio × H`），再在第二遍按最终位置栅格化。这样在不同字体的 ascent/descent 差异下，PSD 署名位置仍保持 ±1–2 px。
5. 输出与文字框同尺寸的 straight-alpha RGBA 位图；`wgpu` 用 `SrcAlpha / OneMinusSrcAlpha` 混合合成。导出时按目标自然像素重新栅格化，不复用预览位图。
6. 诊断信息随帧返回前端：首选字体是否找到、实际使用字体族、是否发生回退、缺字数、是否溢出、实际字号与行数。

## 4. wgpu 合成管线

- 设备：DX12 硬件适配器优先（`HighPerformance`）；请求失败时使用 `force_fallback_adapter: true` 获取 WARP 软件适配器。启动时报告适配器名称、类型、驱动、`max_texture_dimension_2d`。
- 所有颜色纹理为 `Rgba8Unorm`，在 sRGB 编码值空间做混合（与常见 2D 编辑器一致）。
- 每帧顺序：
  1. **背景**：目标纹理 `LoadOp::Clear(模板背景色)`。
  2. **模糊背景**（若有）：创建 A/B/C 三张长边约 1600 px（预览 ≤1024 px）的代理纹理；先将源图以 `cover_transform(zoom=overscan=1.12)` 画入代理 A（透明 PNG 先与模板背景合成，使用 alpha 混合）；再做水平高斯（A→B）与垂直高斯（B→C）两遍可分离卷积，采样器 `ClampToEdge` + overscan 避免边缘透明/发黑晕边；将代理 C 放大绘制到目标；叠加 `dimColor × dim` 的纯色层。
  3. **照片层**：`natural` 层直接以完整源图绘制到 `frame`；cover 层在导出时由 CPU 按 `CoverTransform` 用 Lanczos3 裁切缩放到槽尺寸后 1:1 上传绘制，在预览时直接用代理纹理 + UV 裁切绘制。透明 PNG 与背景自然合成。
  4. **文字层**：按布局顺序绘制 Swash RGBA 位图，纹理尺寸与目标像素 1:1。
  5. **读回**：`copy_texture_to_buffer`（256 字节行对齐）→ `map_async` → 去掉行填充 → RGBA 缓冲。
- 代理尺寸与模糊半径：`σ_proxy = blurRadius × proxyWidth / layout.canvas.width`；半径为 `ceil(3σ)`。模糊参数通过两个独立 uniform buffer（H/V）提供，避免同一提交内写入覆盖。

## 5. 预览调度（latest-wins）

前端 `previewScheduler.ts`：

- 同一时刻最多一个 `render_preview` 在途；在途期间只保留最新待发请求（中间请求直接丢弃）。
- 交互中（输入/拖动参数）立即发送低清请求（自适应上限 1280×720 框）；停手 180 ms 后发送视口物理像素尺寸的高清请求（DPR 感知，长边上限 2560）。
- 后端预览线程同样维护 `latest` 原子 revision：排队任务若已过期立即返回空包；前端丢弃 `revision < 最新请求` 的帧，且校验返回帧属于当前活动照片。
- 返回包格式：`[u32 LE 头长度][UTF-8 JSON 预览头][JPEG 字节]`，通过 Tauri `ipc::Response` 原始二进制返回，不使用 JSON 数组或 Base64。前端 `Blob` + `URL.createObjectURL` 显示，旧 URL 延迟回收。
- 预览线程持有 2 张照片的 LRU（全尺寸 RGBA + 长边 2048 px Lanczos3 代理）；同一路径文件修改时间变化时自动重新解码。

## 6. 导入与内存策略

- `import_paths` 展开文件/文件夹（递归深度 8，仅收集 JPG/PNG；显式传入的其他格式保留给解码器报告具体原因），两线程有界并行解码，每张生成 `PhotoInfo` + 480 px JPEG 缩略图后立即丢弃全尺寸像素，只保留元数据与缩略图。
- 预览线程按需解码并缓存 2 张。
- 导出线程逐张重新解码 → 渲染 → 编码 → 原子写入 → 释放，不对全尺寸照片做长期缓存；导出使用独立 `SceneRenderer`，不阻塞预览，但受“同一时间仅一个导出任务”保护。
- 峰值内存的主要来源是单张 42MP 照片（RGBA 约 142 MB）+ CPU cover 缩放副本 + wgpu 纹理与读回缓冲。

## 7. 导出原子写入

`margin-io::write_export_atomic`：创建目标目录 → 生成唯一文件名（`base.ext`、`base (2).ext`…）→ 在同目录创建 `.margins-export-<id>.tmp` → 写入 + flush → `rename` 到最终路径。Windows 上 `rename` 在目标已存在时失败，因此不会静默覆盖；失败时清理临时文件。`settings.json` / `session.json` 与用户模板采用同样的临时文件 + 替换写入。

## 8. 撤销/重做

前端保存轻量编辑快照（模板对象、参数、文字样式、署名、逐张构图；不含照片像素）。滑块通过 `dragBefore` 在首次拖动时记录前态，`onValueCommit` 时入栈；文本/署名/颜色/相机别名输入按 500 ms 合并；模板切换、开关、字体选择、构图重置等单步入栈。撤销栈上限 60 步。

## 9. 模板格式与安全

- 详细规范见规划文档第 5 节与 `templates/*/template.json`。
- `margin-io::load_msframe` 对 ZIP 逐条目校验名称与声明大小，限制条目数/包体/解压总量，拒绝路径穿越、绝对路径、盘符与可执行扩展名；`template.json` 解析后执行 `validate_template_deep`：在横图/竖图/方图/宽图上分别以 preview/export 两种策略试算，确保变量均已定义、无循环、有几何有效解。
- 渲染器不执行任何脚本；表达式解析器不提供条件、字符串、赋值或外部访问。

## 10. 前端外观与主题

- `src/lib/appearance.ts` 负责把 `settings.json` 中的 `themeMode / uiScale / uiFontScale / reduceMotion` 应用到 DOM 与原生窗口：`<html data-theme>` 切换语义 CSS token（`index.css` 中 `surface/line/content/accent/状态色/舞台` 两套 RGB 变量），`--ui-font-scale` 驱动语义排版 token，`getCurrentWebview().setZoom(uiScale)` 做整界面缩放，`getCurrentWindow().setTheme/setBackgroundColor` 同步标题栏与窗口底色。
- `index.html` 内联脚本仅读取 `localStorage["margins.appearance"]` 作为首帧同步缓存；`boot()` 加载 `settings.json` 后以文件为准覆盖缓存并校正。
- 外观只影响界面 CSS/窗口，不进入 Rust 渲染与导出管线，切换主题、缩放或界面字号不会触发重新渲染导出像素。
- 弹窗居中由独立 flex 视口负责，面板只动画 `opacity/transform`；模板图库通过 `galleryMotion.ts` 的 WAAPI FLIP 从触发矩形展开/收回，`modalMotion.ts` 统一判断减少动效。

## 11. 持久化队列与关闭流程

- `src/lib/persistence.ts` 是设置/会话的唯一写入通道：settings 约 300 ms、session 约 600 ms 防抖，每次写入前从 store 取最新状态构造载荷（settings v2 / session v2），同一文件串行写入并保留最新待写状态；失败会通知界面 Toast，`flushPersistence()` 取消防抖并立即落盘且返回失败信息。
- `settings.json` v1 自动补齐 v2 默认值（默认关闭“启动时恢复上次照片”）；`session.json` 仅在恢复开关开启时保存/恢复照片路径、当前照片与逐张构图，关闭时写空并在启动时清除旧照片路径。
- `src/lib/closeGuard.ts` 通过 `onCloseRequested` 拦截原生关闭：未完成初始化时不拦截；先 flush 再按 `confirmOnClose`/导出状态决定弹确认框或直接退出；确认后若正在导出先调用 `cancelExport` 稍候再 `destroy()`（单例 `closing` 防重复触发）。
- 关闭当前/全部图片只移除会话引用，调用 `forgetPhoto` 释放后端缓存、回收 Object URL、作废在途预览并立即保存会话，绝不触碰原文件。
