import type { Composition, FontRequest, PhotoInfo, SceneRequest, Template, TextLayerOverride, TextOverrides } from "../types";
import { textLayerSpecs } from "./templates";

export interface PrimaryTextStyleInput {
  visible: boolean;
  content: string;
  font: FontRequest;
  color: string;
  opacity: number;
  autoFit: boolean;
  letterSpacingEm: number;
}

/** Pure D5/D8 text override synthesis (per-layer keyed by layerId, per-photo applied last). */
export function composeSceneTextOverrides(args: {
  template: Template;
  primary: PrimaryTextStyleInput;
  layerTextStyles: Record<string, TextLayerOverride>;
  photoTextOverrides?: Record<string, TextLayerOverride>;
  captionPx: number;
}): { text: TextOverrides; textLayers?: Record<string, TextLayerOverride> } {
  const { template, primary, layerTextStyles, photoTextOverrides, captionPx } = args;
  const textSpecs = textLayerSpecs(template);
  let textBase: TextOverrides = {
    visible: primary.visible,
    content: primary.content,
    font: { ...primary.font, fallback: [...primary.font.fallback] },
    color: primary.color,
    opacity: primary.opacity,
    autoFit: primary.autoFit,
    letterSpacing: primary.letterSpacingEm !== 0 ? primary.letterSpacingEm * captionPx : undefined,
  };
  const textLayers: Record<string, TextLayerOverride> = {};
  const primaryId = textSpecs[0]?.id ?? null;
  if (textSpecs.length > 1) {
    textBase = { visible: true };
    for (const ts of textSpecs) {
      const custom = layerTextStyles[ts.id] ?? {};
      if (ts.id === primaryId) {
        textLayers[ts.id] = {
          visible: primary.visible,
          content: primary.content,
          font: { ...primary.font, fallback: [...primary.font.fallback] },
          color: primary.color,
          opacity: primary.opacity,
          autoFit: primary.autoFit,
          ...(primary.letterSpacingEm !== 0 ? { letterSpacing: primary.letterSpacingEm * captionPx } : {}),
          ...custom,
        };
      } else if (Object.keys(custom).length > 0) {
        textLayers[ts.id] = { ...custom };
      }
    }
  } else if (primaryId && Object.keys(layerTextStyles[primaryId] ?? {}).length > 0) {
    textLayers[primaryId] = { ...layerTextStyles[primaryId] };
  }
  if (photoTextOverrides) {
    for (const [lid, patch] of Object.entries(photoTextOverrides)) {
      textLayers[lid] = { ...(textLayers[lid] ?? {}), ...patch };
    }
  }
  const clean: Record<string, TextLayerOverride> = {};
  for (const [lid, val] of Object.entries(textLayers)) {
    clean[lid] = JSON.parse(JSON.stringify(val)) as TextLayerOverride;
  }
  return {
    text: JSON.parse(JSON.stringify(textBase)) as TextOverrides,
    ...(Object.keys(clean).length > 0 ? { textLayers: clean } : {}),
  };
}

export type ExtraSceneInputs = Pick<SceneRequest, "brandLogo" | "customLogo">;
export type { PhotoInfo, Composition };
