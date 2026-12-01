import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";
import { licenseNotices } from "../../scripts/license-notices.ts";
import pkg from "./package.json" with { type: "json" };

export default defineConfig({
  plugins: [
    tanstackRouter({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    licenseNotices({
      file: "third-party-licenses.txt",
      // The fonts come in through CSS `@import` (index.css), not as JavaScript modules.
      extra: Object.keys(pkg.dependencies).filter((name) => name.startsWith("@fontsource")),
    }),
  ],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    // The 3D viewer's chunk (three.js, ~1 MB) is above that; it is only loaded when a model is shown.
    chunkSizeWarningLimit: 1100,
    // Never inline fonts as data: URIs: the CSP (ADR 0007) does not allow data: for fonts, and the smallest subset of
    // JetBrains Mono (cyrillic-ext, 2 KB) would be under the default limit of 4 KiB.
    assetsInlineLimit: (file) => (file.endsWith(".woff2") ? false : undefined),
  },
  server: {
    proxy: { "/api": "http://localhost:3000" },
  },
  test: {
    environment: "jsdom",
    // e2e/ belongs to Playwright (`pnpm e2e`).
    exclude: [...configDefaults.exclude, "e2e/**"],
    setupFiles: ["./src/test-setup.ts"],
    // The CI runner occasionally stalls for several seconds; `--hookTimeout` does not apply in projects (Vitest 5).
    hookTimeout: process.env.CI ? 60_000 : undefined,
  },
});
