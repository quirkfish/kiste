import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    // Der Chunk des 3D-Viewers (three.js, ~1 MB) liegt darüber; er wird erst geladen, wenn ein Modell zu sehen ist.
    chunkSizeWarningLimit: 1100,
    // Schriften nie als data:-URI einbetten: Die CSP (ADR 0007) erlaubt data: nicht für Schriften, und die kleinste
    // Teilmenge von JetBrains Mono (cyrillic-ext, 2 KB) läge unter dem Standardlimit von 4 KiB.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
  server: {
    proxy: { "/api": "http://localhost:3000" },
  },
  test: {
    environment: "jsdom",
    // e2e/ gehört Playwright (`pnpm e2e`).
    exclude: [...configDefaults.exclude, "e2e/**"],
    setupFiles: ["./src/test-setup.ts"],
    // Der NAS-Runner hängt zeitweise mehrere Sekunden; `--hookTimeout` greift in Projekten nicht (Vitest 5).
    hookTimeout: process.env.CI ? 60_000 : undefined,
  },
});
