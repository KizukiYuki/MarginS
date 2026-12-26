import type { AppState } from "../useAppStore";
import type { Template } from "../../types";

export interface SliceDeps {
  set: (partial: Partial<AppState> | ((s: AppState) => Partial<AppState>)) => void;
  get: () => AppState;
  commitPatch: (mutator: (s: AppState) => Partial<AppState> | null, label?: string) => void;
  livePatch: (mutator: (s: AppState) => Partial<AppState> | null, label?: string) => void;
  coalescePatch: (key: string, mutator: (s: AppState) => Partial<AppState> | null) => void;
  pushStandaloneHistory: (patch: Partial<AppState>, label: string) => void;
  showHistoryNotice: (text: string) => void;
  applyTemplateToStyle: (template: Template) => { params: Record<string, number>; barsUnlinked: boolean };
}
