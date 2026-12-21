import { defineConfig } from "vitest/config";

/**
 * The load tests (N-3) measure queries against a fixed budget of milliseconds, the storage memory test a budget of bytes. Next to the other test files, which run in
 * parallel on every core, they measure the machine's load as much as the query (on Windows they regularly went over
 * the budget, #53). They therefore run as their own group after all other tests, one file at a time.
 */
const LOAD_TESTS = "src/**/*-load.test.ts";

// Not `extends` of the package's config: that one excludes the load tests, and `extends` would keep the exclusion.
const loadProject = (name: string, root: string) => ({
  test: {
    name: `${name} (load)`,
    root: `./${root}`,
    include: [LOAD_TESTS],
    hookTimeout: process.env.CI ? 60_000 : undefined,
    fileParallelism: false,
    sequence: { groupOrder: 1 },
  },
});

export default defineConfig({
  test: {
    projects: [
      "apps/*",
      "packages/*",
      "scripts",
      loadProject("@kiste/core", "packages/core"),
      loadProject("@kiste/server", "apps/server"),
    ],
    globalSetup: ["./vitest.global-setup.ts"],
  },
});
