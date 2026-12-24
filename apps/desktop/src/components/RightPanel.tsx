import * as Tabs from "@radix-ui/react-tabs";
import { Frame, Image as ImageIcon, Type } from "lucide-react";
import { useAppStore, type PanelTab } from "../store/useAppStore";
import BorderPanel from "./BorderPanel";
import PhotoPanel from "./PhotoPanel";
import TextPanel from "./TextPanel";

const TABS: { value: PanelTab; label: string; icon: React.ReactNode }[] = [
  { value: "border", label: "边框", icon: <Frame size={14} /> },
  { value: "text", label: "文字", icon: <Type size={14} /> },
  { value: "photo", label: "照片", icon: <ImageIcon size={14} /> },
];

export default function RightPanel() {
  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  return (
    <aside className="flex w-[352px] shrink-0 flex-col border-l border-line/70 bg-surface-app/75">
      <Tabs.Root
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as PanelTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="shrink-0 px-3 pb-2 pt-3">
          <Tabs.List className="grid grid-cols-3 gap-1 rounded-xl border border-line/70 bg-surface-panel/80 p-1">
            {TABS.map((tab) => (
              <Tabs.Trigger
                key={tab.value}
                value={tab.value}
                className="flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-ui-small font-medium text-content-muted outline-none transition-all duration-150 hover:text-content-primary data-[state=active]:bg-surface-control data-[state=active]:text-content-strong data-[state=active]:shadow-sm"
              >
                {tab.icon}
                {tab.label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </div>
        <Tabs.Content value="border" className="panel-scroll px-4 pb-6 outline-none">
          <BorderPanel />
        </Tabs.Content>
        <Tabs.Content value="text" className="panel-scroll px-4 pb-6 outline-none">
          <TextPanel />
        </Tabs.Content>
        <Tabs.Content value="photo" className="panel-scroll px-4 pb-6 outline-none">
          <PhotoPanel />
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
}
