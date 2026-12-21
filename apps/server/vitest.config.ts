import { configDefaults, defineProject } from "vitest/config";

// Slow CI runners hang for several seconds at times; hooks have already exceeded Vitest's 10 s (`afterAll` in `mcp.test.ts`).
// `--hookTimeout` on the command line does not apply to projects (Vitest 5), hence here; locally it stays at 10 s.
export default defineProject({
  test: {
    hookTimeout: process.env.CI ? 60_000 : undefined,
    // The load tests run as a group of their own after all others (root `vitest.config.ts`).
    exclude: [...configDefaults.exclude, "src/**/*-load.test.ts"],
  },
});
