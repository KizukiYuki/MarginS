import { useAppStore } from "../store/useAppStore";
import { formatChordLabel, getEffectiveBindings, type ShortcutActionId } from "./shortcuts";

export function useShortcutLabel(id: ShortcutActionId): string {
  return useAppStore((s) => formatChordLabel(getEffectiveBindings(s.shortcutOverrides)[id]));
}
