import { defineConfig } from "vitest/config";

// A separate config, so that the tests do not inherit the one from `vite.config.ts` (the build `define` of the version,
// `ssr.noExternal`): in tests the fallback to `package.json` in `src/version.ts` applies.
export default defineConfig({});
