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
    <aside className="flex w-[364px] shrink-0 flex-col border-l border-line bg-surface-app">
      <Tabs.Root
        value={activeTab}
        onValueChange={(v) => setActiveTab(v as PanelTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="shrink-0 border-b border-line px-6">
          <Tabs.List className="grid grid-cols-3 gap-6">
            {TABS.map((tab) => (
              <Tabs.Trigger
                key={tab.value}
                value={tab.value}
                {...(tab.value === "text" ? { "data-tour": "text-panel" } : {})}
                className="-mb-px flex items-center justify-center gap-2 border-b-2 border-transparent py-4 text-ui-small font-normal text-content-muted outline-none transition-colors hover:text-content-strong data-[state=active]:border-accent data-[state=active]:font-semibold data-[state=active]:text-content-strong"
              >
                {tab.icon}
                {tab.label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>
        </div>
        <Tabs.Content value="border" className="panel-scroll px-6 pb-8 pt-5 outline-none">
          <BorderPanel />
        </Tabs.Content>
        <Tabs.Content value="text" className="panel-scroll px-6 pb-8 pt-5 outline-none">
          <TextPanel />
        </Tabs.Content>
        <Tabs.Content value="photo" className="panel-scroll px-6 pb-8 pt-5 outline-none">
          <PhotoPanel />
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
}
