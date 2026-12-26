# MarginS 架构说明

## 1. 总览

```text
┌───────────────────────────── WebView（只做界面）─────────────────────────────┐
│ React 19 + TypeScript + Vite + Tailwind CSS + Radix Primitives + Zustand    │
│ 空状态 / 模板图库 / 缩略图栏 / 画布显示 / 边框·文字·照片面板 / 导出 / Toast   │
└──────────────▲───────────────────────────────────────────────┬──────────────┘
               │ 二进制预览包（4B 头长 + JSON 布局头 + PNG 帧）       │ 类型化 JSON 命令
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

1. `FontCatalog` 在启动时由后台线程通过 Fontique（Windows DirectWrite 后端）枚举系统字体；Swash 读取每个字体的 PostScript 名与本地化家族名。字体目录存放在 `FontManager`（`RwLock<Option<Arc<FontCatalog>>>` + `generation` 原子计数）中，支持热替换。
2. 渲染线程持有独立 `parley::FontContext` / `LayoutContext` / `swash::ScaleContext`。每个预览任务前检查 `FontManager` 的 generation：调用 `rescan_fonts` 命令后 generation 递增，预览渲染器通过 `SceneRenderer::set_catalog` 重建 `TextEngine`（含全新 `FontContext`），导出任务启动时也获取最新 `Arc<FontCatalog>`，因此新安装字体无需重启进程即可生效。为每个文字层构建有序字体族列表（模板/用户首选 → 模板回退列表 → `sans-serif` 通用族）。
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
  3. **主目标按 `layout.layers` 数组顺序合成**（z 顺序完全由模板图层数组顺序决定；无 SDF 需求的照片层走原 `tex_pipeline` 直绘路径保持像素零回归）：
     - **照片层**：`natural` 直接绘制；存在 `cover` 时预览用四角 UV（`quad_vertices_uv_corners`）采样源代理纹理，导出用 `render_photo_crop_pixels` 预生成 `cover_bitmap` 后 1:1 绘制。`cornerRadius > 0` 或 `strokeWidth > 0` 时改用 `fs_photo_sdf` 着色器（SDF 圆角 + 内描边，1px 目标像素抗锯齿宽度）。
     - **贴图层（`image`）**：`image_pipeline`（`fs_image`）绘制，`fit=contain/cover` 计算居中目标矩形或 UV 裁切；`tint` 开启时片元以 `alpha × opacity` 输出纯色（alpha 乘色），`"auto"` 在 `solve_scene` 中解析为随画布底色的近黑/近白。内置 Logo 来自 `margin-render` 编译期嵌入的 PNG 字节并缓存解码，包内 `assets/` 与自定义水印位图由调用方经 `RenderInput.image_bitmaps` 传入；`GpuRenderer.image_cache` 按 `source` 键与像素指纹复用 GPU 纹理。
     - **形状层（`shape`）**：`shape_sdf_pipeline`（`fs_shape_sdf`）使用 uniform-only 绑定，SDF 圆角矩形/线条纯色填充，`color.a × opacity` 与非预乘混合保证透明圆角边缘正确。
     - **文字层**：Swash RGBA 位图按 `id` 映射回对应图层位置绘制，支持同场景多个 `text` 层各自样式独立栅格化。
  4. **读回**：`copy_texture_to_buffer`（256 字节行对齐）→ `map_async` → 去掉行填充 → RGBA 缓冲。
- 代理尺寸与模糊半径：`σ_proxy = blurRadius × proxyWidth / layout.canvas.width`；半径为 `ceil(3σ)`。模糊参数通过两个独立 uniform buffer（H/V）提供，避免同一提交内写入覆盖。


### GPU 资源复用与模糊脏缓存（B2）

`GpuRenderer` 内部通过 `RefCell` 缓存 GPU 句柄（wgpu 句柄内部引用计数，`Clone` 廉价）：

- **源纹理**：对源像素做快速步进 FNV 指纹（首尾块 + 4096 步长采样 + 长度），尺寸与指纹未变时直接复用已上传纹理和 bind group，跳过每帧 17MB `write_texture`。
- **目标纹理与读回缓冲**：按 `(target_w, target_h)` 与字节大小复用；每帧目标 pass 均以 `LoadOp::Clear` 清屏，读回前已 `unmap()` 且 `device.poll(Wait)`，无跨帧陈旧数据。
- **模糊代理池**：长边尺寸 `(pw, ph)` 不变时复用 A/B/C 三张代理纹理与 bind group；仅 sigma 变化时用 `queue.write_buffer` 更新 H/V uniform（已补 `COPY_DST` usage）而不重建缓冲。模糊结果缓存键 `last_blur_fp` 由源指纹、`pw/ph`、sigma、`overscan` 和背景清屏色混合而成，输入完全相同时跳过「合成 A + 水平模糊 + 垂直模糊」三段 pass，直接让主目标 pass 采样缓存的代理 C。文字内容、文字颜色、署名位置等参数修改不再触发模糊重算。
- `gpu_cache_golden.rs` 用「同一渲染器连续热缓存渲染 vs 每次全新渲染器」对比文字变化、颜色变化、模糊 sigma 变化和照片切换场景，断言最大像素误差 ≤ 1/255；并设置 `MARGINS_GPU_WARP=1` 开关强制 WARP 软件适配器通过同一组黄金图与缓存一致性冒烟测试。

## 5. 预览调度（latest-wins）

前端 `previewScheduler.ts`（预览帧编码经 B7 基准已切换为 PNG 无损，Blob MIME 为 `image/png`）：

- 同一时刻最多一个 `render_preview` 在途；在途期间只保留最新待发请求（中间请求直接丢弃）。
- 交互中（输入/拖动参数）立即发送低清请求（自适应上限 1280×720 框）；停手 180 ms 后发送视口物理像素尺寸的高清请求（DPR 感知，长边上限 2560）。
- 后端预览线程同样维护 `latest` 原子 revision：排队任务若已过期立即返回空包；前端丢弃 `revision < 最新请求` 的帧，且校验返回帧属于当前活动照片。
- 返回包格式：`[u32 LE 头长度][UTF-8 JSON 预览头][PNG 无损字节]`，通过 Tauri `ipc::Response` 原始二进制返回，不使用 JSON 数组或 Base64。前端先对 Blob URL 执行 `Image.decode()` 解码完成后才提交 store（布局头与像素同一 revision 原子更新），替换后立即回收上一帧 URL（不再延迟 1200 ms 堆积）；在解码等待期间被更新的 revision 取代的候选 URL 会立即 revoke。
- `PreviewScheduler` 已封装为可实例化的类（依赖注入 `render` / `prepareUrl` / `isCurrent` 等），模块级导出默认实例供应用使用，便于独立单测。
- 预览 `PhotoCache` 只保留长边 2048 px 代理（不常驻全尺寸 RGBA），按实际代理字节数执行 **512 MB 字节预算 LRU**；同一路径文件修改时间变化时自动重新解码。JPEG 长图代理通过 `margin-media::decode_jpeg_proxy` 走 zune-jpeg `JpegScale::Half` / `Quarter` 缩放 IDCT（长边 ≥ 3.5×2048 优先 1/4），再按 EXIF 转正、Lanczos 与 ICC→sRGB 处理，`PhotoInfo` 仍保留原图逻辑宽高。缩放 IDCT 只在生图时执行，预览渲染使用同一代理纹理。
- **邻图预读**：`PreviewRequest.neighborPaths` 在非交互高清请求中携带当前照片前后各 1 张路径。预览工作线程完成渲染后通过容量 2 的 `sync_channel`（`try_send` 非阻塞）发送 hint 给独立 `margins-prefetch` 线程；预读线程合并队列中的 hint 到最新 revision，每次解码前检查 `preview_latest` 原子 revision，若用户已切换/改参立即放弃后续预读。`PhotoCache` 的互斥锁只保护条目索引，慢速解码在锁外完成，因此预读不阻塞交互渲染线程。
- **预览模板载荷去重**：`PreviewRequest.templateKey` 为模板内容指纹（WeakMap 缓存的哈希字符串）。前端只有在某一 `templateKey` 的内联完整模板请求**成功返回后**才把 `confirmedTemplateKey` 更新为该值，后续请求省略 `scene.template` 只传 `templateKey`；后端预览线程缓存最近 4 份 `(key, Template)` 命中后替换 `scene.template`，未命中时返回明确错误，前端下次请求重新附带完整模板。取消或失败的请求不会提前标记模板已同步。


### B7 预览编码分流基准（实测结论）

`bench_preview_formats` 与 42MP 输入的 `bench_preview`（100 帧、991×720 目标、Intel Arc 130T 集显 release）对比结果：

- 991×720：JPEG q90 编码 8.55 ms、载荷 0.181 MB、平均像素误差 1.50/255；PNG 无损编码 **5.09 ms**、载荷 1.23 MB、误差 **0**。
- 1920×1080：JPEG q90 编码 25.36 ms、载荷 0.414 MB、误差 1.13/255；PNG 无损编码 **13.99 ms**、载荷 2.98 MB、误差 **0**。
- 整帧（渲染+读回+编码）100 帧基准：JPEG q90 **p50 12.3 ms / p95 22.9 ms / mean 14.9 ms**；PNG 无损 **p50 8.7 ms / p95 17.7 ms / mean 11.4 ms**。

因此预览链路正式切换为 PNG 无损编码：既降低帧内耗时与 p95，又消除署名文字 JPEG 振铃伪影；载荷为约 1.3–3 MB 原始二进制包（不经 JSON/Base64），WebView2 本地解码。生产 `bench_preview`（默认未设环境变量时仍编码 JPEG 以便对照 P0 历史口径；应用 `preview.rs` 走 PNG）与 B7 数据均保留可复测。

### M3 关键基准收口记录（2026-12-26 复测，release，RTX 5060 Laptop）

- 默认生产口径 `bench_preview`（100 帧、42MP 输入 `7952×4473`、默认 PNG 无损路径；`MARGINS_BENCH_ENCODE=jpeg` 可切回 JPEG q90 对照）：帧总耗时 **p50 7.8 ms / mean 9.2 ms**（目标 ≤12 ms），GPU 阶段 p50 约 2.0–3.1 ms；热缓存与全新渲染器最大像素差 ≤ 1/255。
- 12×24MP 模糊框批量导出两段重叠流水线：12/12 成功，平均 **513–535 ms/张**（目标 ≤600 ms/张）；测试内 Win32 `GetProcessMemoryInfo` + 15 ms 采样实测**流水线运行期峰值工作集约 857–863 MB**（目标 ≤1.2 GB），预算断言已固化在 `perf_tests` 中。取消延迟基准（第 0.7 s 触发 `cancel`）实测 **123–244 ms**（目标 ≤300 ms），未派发项全部记 `skipped`。
- `MARGINS_GPU_WARP=1` WARP 软件适配器冒烟测试（`synthetic_golden`、`crop_golden`、`gpu_cache_golden` 单线程）全部通过；M4 图层 SDF/tint 像素黄金测试（`m4_layers_golden`）在 DX12 硬件与 WARP 下均通过。

## 6. 导入与内存策略

- `import_paths` 展开文件/文件夹（递归深度 8，收集 JPG/JPEG/PNG/WebP/TIF/TIFF；显式传入的其他格式保留给解码器报告具体原因），两线程有界并行解码，每张生成 `PhotoInfo` + 480 px JPEG 缩略图后立即丢弃全尺寸像素，只保留元数据与缩略图。WebP 与 TIFF 通过 `image` crate（默认特性关闭，仅启用 `webp`/`tiff`）解码，再走 Orientation、ICC→sRGB 与 EXIF 管线；WebP 支持解析 RIFF `EXIF` 块。
- 预览线程按需解码代理并缓存在 512 MB 字节预算内。
- 除 `get_photo_info` / `cancel_export` 等纯内存轻命令外，磁盘读写、ZIP 模板处理、状态文件读写、缩略图拷贝与 `explorer.exe` 定位命令均改为 `async fn` + `tauri::async_runtime::spawn_blocking`，避免阻塞 Tauri 主线程。`reveal_file` 将 `/select,` 与路径分为两个独立参数传递并统一反斜杠，修复含逗号路径定位失败。
- **HEIC 输入（D3）**：`margin-media/src/heic.rs` 在 Windows 使用系统 WIC（`IWICImagingFactory` → 解码器 → 帧 → `32bppRGBA` 格式转换器 → `CopyPixels`）解码像素并读取 WIC ICC profile；`ImageFormat::Heic` 通过 `ftyp` major brand（`heic/heix/hevc/hevx/mif1/msf1`）识别，`read_exif_metadata`（kamadak-exif 支持 ISO-BMFF/HEIF）提取 EXIF 与 Orientation，随后与 JPEG/PNG 共用 ICC→sRGB 和转正管线。若解码器缺失（如 `0x88982F07`/`0x88982F50`）返回包含 Microsoft Store「HEIF 图像扩展」与「HEVC 视频扩展」安装步骤的中文引导文案。本机测试通过 WIC 编码器真实生成 HEIC 后再由我们的解码器读取，64×48 像素尺寸验证通过。
- **缩略图磁盘缓存（B6）**：导入时为每张图生成 480 px JPEG 缩略图并写入 `%APPDATA%\com.margins.desktop\cache\thumbs\<path+mtime 哈希>.jpg`（哈希随 mtime 改变，原图被覆盖后不串图），超出 200 MB 按文件 mtime 从最旧开始清理。`PhotoInfo.thumbnail_path` 记录缓存路径，`PhotoStore::PhotoEntry` 只存元数据、不再常驻缩略图字节。前端 `<img loading="lazy">` 使用 `http://margins-thumb.localhost/<文件名>` 自定义 URI scheme 由 WebView2 原生加载；协议处理器校验文件名必须是 **32 位十六进制 + `.jpg`（总长 36 字符）**，只拼接 `thumb_cache_dir` 目录读取，绝不接受路径分隔符或任意磁盘路径，作用域比通用文件访问更小。`get_thumbnail` 保留为缓存文件被 LRU 清理时的按需重生成回退。
- 剪贴板互通（`clipboard.rs`）：`copy_photo_to_clipboard` 在阻塞线程用独立渲染器按当前场景渲染长边 ≤ 2560 的成品并与背景色合成不透明 RGBA 后写入系统剪贴板；`read_clipboard_image` 把剪贴板图像编码为 `%APPDATA%\com.margins.desktop\temp\paste-<id>.png` 后复用 `import_blocking` 纳入按路径索引的照片体系，移除照片、启动及退出时清理对应临时文件。
- **导出流水线（B3 两段重叠 + 有界内存治理）**：非目标体积导出由 1 个后台 `prepare_item_cpu` 解码/求解/裁切前段线程，通过**容量 1** 的 `sync_channel` 与主线程衔接；主线程独占 `SceneRenderer` 依次执行 **GPU 渲染 → 立即释放源 RGBA 与 cover 缓冲 → 编码 → EXIF 注入（固定 `Orientation=1`，不含 GPS）→ `write_export_atomic`**，因此文件名严格按列表顺序分配且绝不并发撞名，无需重排缓冲队列。每完成 4 项在 Windows 调用一次 `SetProcessWorkingSetSize` 回收闲置页（摊薄换页成本），避免 wgpu 上传 staging/readback 缓存的闲置页在 Windows 惰性裁剪下堆叠到 1.6 GB 以上。实测运行峰值工作集稳定在 ~0.86 GB。
  取消时主线程在循环入口、渲染后、编码/写盘前检查 `cancel` 并立即 drop `prep_rx` 唤醒阻塞的 `send`，`std::thread::scope` 退出前汇合前段线程；未派发项统一补记 `skipped` 并保持原列表顺序。`target_bytes` 模式保留原串行精确重试。`dirStrategy = "photoSubdir"` 时输出目录解析为「每张源图父目录 + 消毒后的 `subdirName`（默认 `framed`）」并自动创建，绝不写回覆盖原图。
- **导出载荷去重（B5）**：Tauri 命令接收 `WireExportRequest { template: Option<Template>, items: [{ path, scene(无 template) }] }`，顶层只传一份 `template`；`WireExportRequest::resolve()` 在后台启动前把顶层模板补入每个场景 JSON 并解析为内部强类型 `ExportRequest`，N 张导出不再序列化 N 份模板。重试失败项沿用上次请求保存的顶层模板快照。
- **输出格式与编码（含 B8 色彩保真）**：`encode_export_with_quality` 支持 JPEG（4:4:4，质量参数化，注入 lcms2 `Profile::new_srgb().icc()` 生成的 `ICC_PROFILE\0` APP2 段）、PNG（无损，保留 `sRGB` chunk 并写入 zlib 压缩的标准 `iCCP` chunk）与有损 WebP（`image-webp` 纯 Rust VP8 有损编码）。sRGB profile 字节经 `OnceLock` 全局缓存。`PhotoInfo.sourceBitDepth` 对 16-bit PNG 标记 `16` 并在 `warnings` 附加「16-bit 源图当前按 8-bit 处理」提示，前端照片面板展示。WebP EXIF 通过 `inject_webp_exif` 写入 RIFF `EXIF` chunk。
- 峰值内存的主要来源是单张 42MP 照片（RGBA 约 142 MB）+ CPU cover 缩放副本 + wgpu 纹理与读回缓冲。

## 7. 导出原子写入

`margin-io::write_export_atomic`：创建目标目录 → 生成唯一文件名（`base.ext`、`base (2).ext`…）→ 在同目录创建 `.margins-export-<id>.tmp` → 写入 + flush → `rename` 到最终路径。Windows 上 `rename` 在目标已存在时失败，因此不会静默覆盖；失败时清理临时文件。`settings.json` / `session.json` 与用户模板采用同样的临时文件 + 替换写入。

## 7.1 无损裁切与无级旋转（D10）

- **数据模型**：`Composition` 增加 `angle`（度，serde 默认 `0`，归一到 `(-180, 180]`，正值 = 画面顺时针）与 `cropRatio`（`Option<f64>`，`None` 跟随照片/槽位默认比例，夹取 `[0.2, 5.0]`）。`CoverTransform` 增加 `quadSrc: Option<[[f64; 2]; 4]>`（原图坐标系 TL/TR/BR/BL 四角，`angle=0` 时为 `None` 保持旧 JSON 结构）。旧 `session.json` 无需迁移，加载后经 `clampComposition` 归一。
- **统一内接几何**：Rust `scene.rs::compute_crop_with_ratio` 与前端 `lib/cropGeometry.ts` 使用同一闭式公式求旋转后最大内接矩形 `base_w/base_h`，窗口中心经逆旋转映射后夹取到合法区间，四角严格落在原图 `[0, SW0]×[0, SH0]` 内（不露黑角）。两端用同一组 golden 四角坐标断言锁死。`angle=0` 且默认比例时数值与旧 `cover_transform` 完全一致。
- **模板几何联动**：`natural` 模板（白纸/模糊框）在非默认裁切/旋转/构图时，模板表达式变量 `SW/SH` 使用裁后逻辑尺寸（`round(crop_w)`、`round(crop_h)`），使白边、画布和文字框自动包裹裁后画面；采样源始终为原始 `(SW0, SH0)`。自定义固定比例槽位通过居中 contain 子矩形 `F` 防止拉伸；`cover` 模板画布尺寸保持稳定。
- **预览**：不修改 WGSL shader；`gpu.rs` 在 `cover_bitmap` 为空且存在 `cover` 时按 `quadSrc / (SW0, SH0)` 计算四角 UV，由 `quad_vertices_uv_corners` 写入 6 顶点缓冲，片元线性插值在 2048 代理纹理上完成任意角度仿射采样，每帧不触发 CPU 像素旋转。`angle=0` 的轴对齐窗口继续使用原有 UV 矩形。
- **导出与剪贴板**：`margin-media::render_photo_crop_pixels` 为唯一出口——`quadSrc=None` 直接走原 `resize_cover_crop`（Lanczos3，零回归）；有 `quadSrc` 时用同一组四角坐标做仿射定位 + 4×4 Catmull-Rom 预乘 alpha 采样，并通过 `rayon` 按行并行写入。`export.rs`、`clipboard.rs` 和 `render_cli` 示例统一调用它。实测 42MP（7952×5304）`15° + 1:1` 导出：局部重采样 **80.5 ms**（串行初版约 1011 ms），`render_cli` 渲染+编码阶段 **512 ms**，远低于单张 p95 ≤ 2.0s 目标，且源图 mtime / SHA-256 不变。
- **前端草稿与遮罩**：`store.cropDraft = { path, before, draft }` 在裁切期间只驱动预览请求，不写正式 `compositions` 与撤销栈；「完成 / Enter」一次 `commitPatch` 入栈（label `裁切与旋转`），「取消 / Esc」直接丢弃，切换照片或打开导出面板自动提交草稿。`CropOverlay.tsx` 用 `fill-rule="evenodd"` SVG 遮罩实现框外实时压暗（进入 α=0.20，交互中 α=0.45，退出 180ms 渐隐），叠加九宫格、地平线虚线、可开关原图投影边界和四角缩放手柄；无级滑块支持 0.05°/px、±0.35° 磁吸、非被动滚轮与方向键微调。批量「应用到全部构图」只复制 `zoom/centerX/centerY`，保留每张自身的 `angle` 与 `cropRatio`。

## 8. 撤销/重做

历史栈采用字段级 Patch（`HistoryEntry { label, before, after, compositionChanges }`），不再深拷贝全局 `compositions`：

- `commitPatch` 计算受影响标量字段与发生变化的逐张构图前后值，未产生净变化时不入栈；撤销/重做用函数式合并只回滚该 entry 记录的字段与构图路径，因此撤销 B 的边框不会覆盖 A 或 B 后来调整的构图。
- 滑块拖动通过 `dragBefore` 在首次变化时记录浅拷贝字段表，`commitInteraction` 对比首尾净差异合并为一条 entry；文本/署名/颜色/相机别名在 500 ms 内通过 `coalesceBase` 更新同一条 entry 的 `after`。
- 每条 entry 带中文标签（如“调整边框留白”“移动取景构图”），顶栏撤销/重做按钮 Tooltip 展示对应动作名称，执行后短暂显示“已撤销：xxx”提示。上限 60 步。

## 9. 模板格式与安全（schema v1 / v2）

- 详细规范见 `docs/模板格式.md` 与 `templates/*/template.json`。内置模板共 5 款：原 3 款（`margins.frame/1`）+ `mat-card`、`film-line`（`margins.frame/2`）。
- 含 `image` 或 `shape` 图层时模板必须声明 `schema: "margins.frame/2"`；`Template::from_value` 预检未知图层类型返回 `TemplateError::UnsupportedLayer`（友好提示升级应用），旧应用读 v2 报不支持 schema。`image.source` 新模板使用包内 `assets/<file>.png|jpg|jpeg`（历史 `builtin-logo:<key>` 仅保留导入语法兼容，求解时跳过该图层并产生 `removedBuiltinLogo` 警告），禁止外部路径或 URL。
- `margin-io::load_msframe` 对 ZIP 逐条目校验名称与声明大小（包体 ≤16 MB、条目 ≤48、解压总量 ≤32 MB、`assets/` 仅平铺 PNG/JPEG、单张 ≤10 MB 且头校验单边 ≤4096 px、总像素预算 ≤64 MP、魔数与扩展名双重匹配、拒绝 SVG/脚本），并检查所有 `image` 引用的 `assets/...` 均真实在包内；`template.json` 解析后执行 `validate_template_deep` 试算。用户模板重打包（另存/重命名/导入）使用 `pack_msframe_with_assets` 保留全部 `assets`。
- 运行时贴图像素解析在 Tauri `image_assets.rs`：包内 `assets/...` 从 `.msframe` 读取并经 `margin_media::decode_bytes` 解码（按模板与包 mtime 缓存于预览 worker），与自定义水印位图合成 `image_bitmaps` 传入 `RenderInput`；自定义水印由 `set_custom_logo` 命令读入用户图片、缩至长边 ≤1024、剥离 EXIF 后原子写为 `data_dir/assets/custom-logo.png`（mtime 缓存），设置页可换可删。
- 渲染器不执行任何脚本；表达式解析器不提供条件、字符串、赋值或外部访问。

## 10. 前端外观与主题

- `src/lib/appearance.ts` 负责把 `settings.json` 中的 `themeMode / uiScale / uiFontScale / reduceMotion` 应用到 DOM 与原生窗口：`<html data-theme>` 切换语义 CSS token（`index.css` 中 `surface/line/content/accent/状态色/舞台` 两套 RGB 变量），`--ui-font-scale` 驱动语义排版 token，`getCurrentWebview().setZoom(uiScale)` 做整界面缩放，`getCurrentWindow().setTheme/setBackgroundColor` 同步标题栏与窗口底色。
- `index.html` 内联脚本仅读取 `localStorage["margins.appearance"]` 作为首帧同步缓存；`boot()` 加载 `settings.json` 后以文件为准覆盖缓存并校正。
- 外观只影响界面 CSS/窗口，不进入 Rust 渲染与导出管线，切换主题、缩放或界面字号不会触发重新渲染导出像素。
- 弹窗居中由独立 flex 视口负责，面板只动画 `opacity/transform`；模板图库通过 `galleryMotion.ts` 的 WAAPI FLIP 从触发矩形展开/收回，`modalMotion.ts` 统一判断减少动效。
- 当前界面采用 ThoughtStream 视觉体系：暖白 `#FAFAF9` 背景、`#F5F5F4` 次级表面、石灰 `#78716C` 主色、墨色 `#1C1917` 标题；全局直角（0px）、零阴影、零渐变、零毛玻璃，通过 `#E7E5E4` / `#D6D3D1` 发丝边框分隔；标题与品牌字标使用 Libre Baskerville / Georgia 衬线体，UI 控件使用 Inter / 系统无衬线体，等宽信息使用 Source Code Pro / Consolas。深色主题对应暖黑石灰变体。

## 11. 持久化队列与关闭流程

- `src/lib/persistence.ts` 是设置/会话的唯一写入通道：settings 约 300 ms、session 约 600 ms 防抖，每次写入前从 store 取最新状态构造载荷（settings v5 / session v3），同一文件串行写入并保留最新待写状态；失败会通知界面 Toast，`flushPersistence()` 取消防抖并立即落盘且返回失败信息。
- `settings.json` 当前为 **v5**：v1–v3 补齐导出尺寸/质量/命名等 D1 字段并令 `onboardingVersion = 1`（老用户升级不弹新手引导）；v4 引入 `onboardingVersion`/`onboardingDismissed`（默认 `0`/`false`）与 `shortcuts`（只存用户差量，`null` 表示主动清空，经 `sanitizeShortcutOverrides` 白名单/黑名单/冲突清洗）；v5 追加 Logo 配置与导出目录策略字段。`normalizeSettings` 对 `null`（全新）返回 `onboardingVersion = 0` 以便自动启动阶段 A 引导。`session.json` 为 **v3**，增加 `photoOverrides`（按 `path → layerId` 的单张文字覆盖与单张相机显示名覆盖）和 `flaggedPaths`（星标收藏），仅在恢复开关开启时持久化照片路径/构图/覆盖/星标；多选集合 `selectedPaths` 仅驻留内存且不进撤销栈。
- 用户配方存于 `presets.json`（`load_state_file`/`save_state_file` 白名单名称 `presets`），与内置两个不可删除配方合并；`RecipePreset.template` 内嵌完整模板快照，应用配方走单次 `commitPatch`（label `切换配方：xxx`）。
- `src/lib/closeGuard.ts` 通过 `onCloseRequested` 拦截原生关闭：未完成初始化时不拦截；先 flush 再按 `confirmOnClose`/导出状态决定弹确认框或直接退出；确认后若正在导出先调用 `cancelExport` 稍候再 `destroy()`（单例 `closing` 防重复触发）。
- 关闭当前/全部图片只移除会话引用，调用 `forgetPhoto` 释放后端缓存、回收 Object URL、作废在途预览并立即保存会话，绝不触碰原文件。

## 12. 前端 Store 分片、类型契约与快捷键/引导架构（M2.6 / C1–C3）

- **Store 拆分与索引（C1）**：`useAppStore.ts` 保留组合后的唯一 Zustand store 与导出纯辅助函数，动作实现拆分为 `src/store/slices/` 下 `editorSlice.ts`、`historySlice.ts`、`photosSlice.ts`、`previewSlice.ts`、`exportSlice.ts`、`templateSlice.ts`、`settingsSlice.ts`，共享 `commitPatch` / `livePatch` / `coalescePatch` / `pushStandaloneHistory` 等通过 `SliceDeps` 注入，外部组件 import 路径与行为不变。`photos` 数组在 store 写入点同步维护 `photosByPath` / `photoOrder` 索引，`src/store/selectors.ts` 提供 WeakMap 缓存引用稳定的 `selectOrderedPhotos` 与 O(1) `selectPhotoByPath`。
- **历史 Patch 纯核心**：`src/store/historyCore.ts` 存放纯函数 `captureEditorSnapshot`、`buildHistoryEntry`、`applyHistoryEntry`、`shouldStartCoalescePush`、`mergePastEntry`（60 步截断）与 `inferHistoryLabel`，供 store 闭包辅助函数与 D8 批量操作共用；文字覆盖合成抽为纯函数 `src/lib/sceneOverrides.ts::composeSceneTextOverrides`（多文字按 `layerId` 映射、单张 `photoOverrides` 最后合并，单文字且无覆盖时不输出 `textLayers` 字段保持旧请求字节结构）。
- **类型契约自动生成（C2）**：`margin-domain` 的模板、场景与元数据 DTO 派生 `ts_rs::TS`（`Option` 容器标注 `#[ts(optional_fields = nullable)]` 同时保留 `?` 与 `| null`），`cargo test -p margin-domain --test export_bindings`（或 `npm run generate:types`）将全部依赖导出到 `apps/desktop/src/types/generated/*.ts`。`types.ts` 直接 re-export 这些生成类型，并用 `Extract<GeneratedLayerSpec, { type: "..." }>` 与 `Extract<GeneratedResolvedLayer, { kind: "..." }>` 派生图层成员类型，保证字段名、serde 标签与可空性来自 Rust 单一事实源（前端仅保留输入侧少量可选便利别名与 UI 类型）。
- **测试基座（C3）**：`vite.config.ts` 配置 `@vitest/coverage-v8`，对 `previewScheduler`、`persistence`、`closeGuard`、`workflow`（D8 槽位单边裁切损失与范围解析纯函数）、`sceneOverrides`、`historyCore`、`cropGeometry`、`shortcuts`、`coachMarks` 强制 **行与语句覆盖率 ≥80%** 阈值，`npm run test:coverage` 作为发布前必跑脚本（当前整体行覆盖率约 91.9%）。
- **统一快捷键注册表（D12）**：`src/lib/shortcuts.ts` 纯函数模块定义 `SHORTCUT_DEFS`（含默认主键/副键/兼容键、`scope`（`global`/`canvas`/`crop`）、`fixed` 固定交互键）、`normalizeChordFromEvent`、`validateShortcutChord`（黑名单 `Ctrl+R`/`F5`/`Alt+F4`/`F12`/`Ctrl+Shift+I`/裸 `Enter`/`Escape`、全局动作禁裸键、冲突检测）、`swapShortcutBindings` 与 `resolveShortcut`。`App.tsx` 单一 window 监听分发动作并处理固定 `Enter`/`Esc`（模态打开时让位给 Radix）；`CropOverlay` 不再重复监听全局 Esc/Enter；快捷键录制组件 `ShortcutsSection.tsx` 在 `window` capture 阶段 `preventDefault + stopImmediatePropagation` 阻断 `keydown`/`keyup`，保证录制 `Esc` 只退出录制而不关闭 `SettingsDialog`。`useShortcutLabel` hook 使顶栏 tooltip、裁切按钮和引导 `<kbd>` 实时跟随覆盖表。
- **Lightroom 式引导（D11）**：`src/lib/coachMarks.ts` 提供纯函数 `computeCoachPlacement`（主轴空间判断翻边 + 安全边距 12px 夹取 + 箭头指向锚点中心）、`shouldAutoStartOnboarding` 与 `resolveOnboardingClose`（区分手动查看与自动模式、勾选立即持久化、完成写版本 1）。`CoachMarks.tsx` 为非模态悬浮卡，锚点仅使用 `data-tour` 属性或 `previewHeader.layout` 首个可见文字层 `bounds` 映射屏幕矩形（与画布 `img` 实测矩形一致），锚点未挂载时 rAF 重试至多约 850ms 后跳步，不自动聚焦抢键盘；`Esc` 在 window capture 阶段拦截只关卡片，任何模态弹窗打开时自动隐藏挂起、关闭后恢复。
