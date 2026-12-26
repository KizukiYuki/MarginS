import { Bookmark, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useAppStore } from "../store/useAppStore";

export default function RecipeBar() {
  const presets = useAppStore((s) => s.presets);
  const activePresetId = useAppStore((s) => s.activePresetId);
  const applyRecipePreset = useAppStore((s) => s.applyRecipePreset);
  const saveCurrentAsRecipe = useAppStore((s) => s.saveCurrentAsRecipe);
  const deleteRecipe = useAppStore((s) => s.deleteRecipe);
  const currentTemplateId = useAppStore((s) => s.templateId);

  const [savingOpen, setSavingOpen] = useState(false);
  const [name, setName] = useState("");

  const selectedId = activePresetId && presets.some((p) => p.id === activePresetId) ? activePresetId : "";
  const selectedPreset = presets.find((p) => p.id === selectedId);

  return (
    <div className="space-y-2 border border-line bg-surface-app p-3.5" data-tour="recipe-bar">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-ui-body font-semibold text-content-strong">
          <Bookmark size={13} className="text-accent-text" /> 配方（边框 + 署名 + 导出）
        </span>
        <div className="flex items-center gap-1">
          <button type="button" className="btn-ghost px-2 py-1 text-ui-caption" onClick={() => setSavingOpen((v) => !v)} aria-label="保存当前为配方">
            <Plus size={12} /> 存为配方
          </button>
          {selectedPreset && !selectedPreset.builtin ? (
            <button
              type="button"
              className="icon-btn min-h-6 min-w-6"
              onClick={() => void deleteRecipe(selectedPreset.id)}
              title="删除此配方"
              aria-label="删除当前配方"
            >
              <Trash2 size={12} />
            </button>
          ) : null}
        </div>
      </div>
      <select
        className="field w-full"
        value={selectedId}
        onChange={(e) => {
          if (e.target.value) applyRecipePreset(e.target.value);
        }}
        aria-label="切换配方"
      >
        <option value="" disabled>选择配方一键切换样式与导出…</option>
        {presets.map((p) => (
          <option key={p.id} value={p.id}>
            {p.builtin ? "[内置] " : ""}{p.name}
          </option>
        ))}
      </select>
      {savingOpen ? (
        <form
          className="flex items-center gap-2 pt-1"
          onSubmit={(e) => {
            e.preventDefault();
            void saveCurrentAsRecipe(name || `${currentTemplateId} 配方`).then((ok) => {
              if (ok) {
                setSavingOpen(false);
                setName("");
              }
            });
          }}
        >
          <input
            type="text"
            className="field min-w-0 flex-1"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="配方名称（内嵌当前模板副本）"
            autoFocus
            maxLength={40}
            aria-label="配方名称"
          />
          <button type="submit" className="btn-primary px-3 text-ui-caption">保存</button>
        </form>
      ) : null}
      <p className="text-ui-micro leading-relaxed text-content-faint">
        配方内嵌模板副本，原模板被删除后仍可正常使用；切换配方可用 Ctrl+Z 一次撤销。
      </p>
    </div>
  );
}
