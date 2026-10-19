import { defineConfig } from "vitest/config";

// Eigene Konfiguration, damit die Tests nicht die von `vite.config.ts` erben (Build-`define` der Version,
// `ssr.noExternal`): Im Test gilt der Rückgriff auf die `package.json` in `src/version.ts`.
export default defineConfig({});
