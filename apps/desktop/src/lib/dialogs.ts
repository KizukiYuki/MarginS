import { open, save } from "@tauri-apps/plugin-dialog";
import { isTauriRuntime } from "./bridge";

function ensureTauri(): boolean {
  return isTauriRuntime();
}

export async function pickPhotos(): Promise<string[]> {
  if (!ensureTauri()) return [];
  const result = await open({
    multiple: true,
    title: "添加照片",
    filters: [{ name: "照片 (JPG / PNG / WebP / TIFF / HEIC)", extensions: ["jpg", "jpeg", "png", "webp", "tif", "tiff", "heic", "heif"] }],
  });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

export async function pickFolder(title = "选择照片文件夹"): Promise<string | null> {
  if (!ensureTauri()) return null;
  const result = await open({ directory: true, multiple: false, title });
  if (!result) return null;
  return Array.isArray(result) ? result[0] ?? null : result;
}

export async function pickExportDir(current?: string): Promise<string | null> {
  if (!ensureTauri()) return null;
  const result = await open({
    directory: true,
    multiple: false,
    title: "选择导出位置",
    defaultPath: current || undefined,
  });
  if (!result) return null;
  return Array.isArray(result) ? result[0] ?? null : result;
}

export async function pickTemplateFiles(): Promise<string[]> {
  if (!ensureTauri()) return [];
  const result = await open({
    multiple: true,
    title: "导入 .msframe 模板",
    filters: [{ name: "MarginS 模板 (.msframe)", extensions: ["msframe"] }],
  });
  if (!result) return [];
  return Array.isArray(result) ? result : [result];
}

export async function pickSaveTemplatePath(defaultName: string): Promise<string | null> {
  if (!ensureTauri()) return null;
  const result = await save({
    title: "导出模板",
    defaultPath: `${defaultName}.msframe`,
    filters: [{ name: "MarginS 模板 (.msframe)", extensions: ["msframe"] }],
  });
  return result ?? null;
}


export async function pickLogoImage(): Promise<string | null> {
  if (!ensureTauri()) return null;
  const result = await open({
    multiple: false,
    title: "选择自定义水印图片（PNG / JPG）",
    filters: [{ name: "水印图片 (PNG / JPG)", extensions: ["png", "jpg", "jpeg"] }],
  });
  if (!result) return null;
  return Array.isArray(result) ? result[0] ?? null : result;
}
