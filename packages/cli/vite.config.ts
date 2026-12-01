import { defineConfig } from "vite";
import pkg from "./package.json" with { type: "json" };

// Builds the CLI as a single file `dist/kiste.mjs` (ADR 0010): SSR build with all dependencies, without chunk splitting.
export default defineConfig({
  define: { __KISTE_CLI_VERSION__: JSON.stringify(pkg.version) },
  build: {
    ssr: "src/index.ts",
    target: "node24",
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        entryFileNames: "kiste.mjs",
        banner: "#!/usr/bin/env node",
        codeSplitting: false,
      },
    },
  },
  ssr: { noExternal: true },
});
