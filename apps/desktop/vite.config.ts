import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Tauri expects a fixed dev port and leaves stdout usable for its own logs.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_"],
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      include: [
        "src/lib/previewScheduler.ts",
        "src/lib/persistence.ts",
        "src/lib/closeGuard.ts",
        "src/lib/workflow.ts",
        "src/lib/sceneOverrides.ts",
        "src/lib/cropGeometry.ts",
        "src/lib/shortcuts.ts",
        "src/lib/coachMarks.ts",
        "src/store/historyCore.ts",
      ],
      thresholds: {
        lines: 80,
        statements: 80,
      },
    },
  },
});
