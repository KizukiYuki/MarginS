import { invoke } from "@tauri-apps/api/core";
import type {
  AppInfo,
  ExportProgress,
  ExportRequest,
  ExportSummary,
  FontListResponse,
  ImportOutcome,
  PhotoInfo,
  PreviewHeader,
  PreviewRequest,
  SceneRequest,
  SaveTemplateRequest,
  SessionFile,
  PersistedSettings,
  Template,
  TemplateEntry,
  TemplateImportResult,
} from "../types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function describeError(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

async function invokeBinary(command: string, args?: Record<string, unknown>): Promise<ArrayBuffer> {
  const result = await invoke<unknown>(command, args);
  if (result instanceof ArrayBuffer) return result;
  if (ArrayBuffer.isView(result)) {
    const view = result as ArrayBufferView;
    return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength) as ArrayBuffer;
  }
  if (Array.isArray(result)) {
    // Some IPC paths may deliver a numeric array for small payloads.
    return new Uint8Array(result as number[]).buffer;
  }
  if (result && typeof result === "object" && "buffer" in result) {
    const maybe = result as { buffer: ArrayBufferLike; byteOffset?: number; byteLength?: number };
    if (maybe.buffer instanceof ArrayBuffer) {
      return maybe.buffer.slice(maybe.byteOffset ?? 0, (maybe.byteOffset ?? 0) + (maybe.byteLength ?? maybe.buffer.byteLength));
    }
  }
  throw new Error(`命令 ${command} 没有返回二进制数据`);
}

export interface ParsedPreviewPacket {
  header: PreviewHeader;
  imageBytes: Uint8Array<ArrayBuffer>;
}

export function parsePreviewPacket(buffer: ArrayBuffer): ParsedPreviewPacket | null {
  if (buffer.byteLength === 0) return null; // superseded frame
  if (buffer.byteLength < 5) throw new Error("预览数据包不完整");
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  if (4 + headerLength > buffer.byteLength) throw new Error("预览数据头长度无效");
  const headerBytes = new Uint8Array(buffer, 4, headerLength);
  const header = JSON.parse(new TextDecoder().decode(headerBytes)) as PreviewHeader;
  const imageBytes = new Uint8Array(buffer, 4 + headerLength) as Uint8Array<ArrayBuffer>;
  return { header, imageBytes };
}

export const bridge = {
  getAppInfo: () => invoke<AppInfo>("get_app_info"),
  getFonts: () => invoke<FontListResponse>("get_fonts"),
  rescanFonts: () => invoke<FontListResponse>("rescan_fonts"),

  async renderPreview(request: PreviewRequest): Promise<ParsedPreviewPacket | null> {
    const buffer = await invokeBinary("render_preview", { request });
    return parsePreviewPacket(buffer);
  },

  importPaths: (paths: string[]) => invoke<ImportOutcome>("import_paths", { paths }),

  async getThumbnail(path: string): Promise<Blob> {
    const buffer = await invokeBinary("get_thumbnail", { path });
    return new Blob([buffer], { type: "image/jpeg" });
  },

  forgetPhoto: (path: string) => invoke<void>("forget_photo", { path }),
  copyPhotoToClipboard: (path: string, scene: SceneRequest, maxDimension = 2560) =>
    invoke<void>("copy_photo_to_clipboard", { path, scene, maxDimension }),
  readClipboardImage: () => invoke<PhotoInfo>("read_clipboard_image"),
  getPhotoInfo: (path: string) => invoke<import("../types").PhotoInfo | null>("get_photo_info", { path }),

  exportPhotos: (request: ExportRequest) => invoke<ExportSummary>("export_photos", { request }),
  cancelExport: () => invoke<boolean>("cancel_export"),

  listTemplates: () => invoke<TemplateEntry[]>("list_templates"),

  async getTemplatePreview(id: string): Promise<Blob> {
    const buffer = await invokeBinary("get_template_preview", { id });
    return new Blob([buffer], { type: "image/png" });
  },

  saveUserTemplate: (request: SaveTemplateRequest) => invoke<Template>("save_user_template", { request }),
  deleteUserTemplate: (id: string) => invoke<void>("delete_user_template", { id }),
  renameUserTemplate: (id: string, newName: string) =>
    invoke<Template>("rename_user_template", { id, newName }),
  importTemplateFiles: (paths: string[]) =>
    invoke<TemplateImportResult[]>("import_template_files", { paths }),
  exportTemplateFile: (id: string, dest: string) =>
    invoke<string>("export_template_file", { id, dest }),

  loadSettings: () => invoke<PersistedSettings | null>("load_state_file", { name: "settings" }),
  saveSettings: (value: PersistedSettings) =>
    invoke<void>("save_state_file", { name: "settings", value }),
  loadSession: () => invoke<SessionFile | null>("load_state_file", { name: "session" }),
  saveSession: (value: SessionFile) =>
    invoke<void>("save_state_file", { name: "session", value }),

  openFolder: (path: string) => invoke<void>("open_folder", { path }),
  revealFile: (file: string) => invoke<void>("reveal_file", { file }),

  loadPresets: () => invoke<import("../types").RecipePreset[] | null>("load_state_file", { name: "presets" }),
  savePresets: (value: import("../types").RecipePreset[]) =>
    invoke<void>("save_state_file", { name: "presets", value }),
  setCustomLogo: (path: string) =>
    invoke<import("../types").CustomLogoInfo>("set_custom_logo", { path }),
  clearCustomLogo: () => invoke<void>("clear_custom_logo"),
  getCustomLogo: () => invoke<import("../types").CustomLogoInfo | null>("get_custom_logo"),
};

export type { ExportProgress };
