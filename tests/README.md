# tests 目录

可执行测试位于各 crate 与前端工程中，便于 `cargo test` / `npm test` 直接运行：

- `crates/margin-domain/src/*.rs` 内置单元测试
- `crates/margin-media/src/*.rs` 内置单元测试
- `crates/margin-io/src/lib.rs` 内置单元测试
- `crates/margin-render/tests/synthetic_golden.rs`：wgpu 合成黄金图（合成输入，不包含用户照片）
- `apps/desktop/src/lib/templates.test.ts`：前端辅助逻辑测试
- `apps/desktop/src/lib/settings.test.ts`：settings/session v2 迁移、主题解析、关闭图片与持久化载荷测试
- `scripts/verify_icons.py`：打包后图标一致性校验（`npm run verify:icons`）

真实 PSD/样张对照使用 `scripts/inspect_golden.py`、`scripts/screenshot_window.py`、`scripts/cdp.mjs` 与 `crates/margin-render/examples/render_cli.rs` 完成，步骤见 `docs/测试说明.md`。

黄金图不提交任何用户照片或 PSD 文件；仓库只保留程序生成的模板预览图与应用图标。
