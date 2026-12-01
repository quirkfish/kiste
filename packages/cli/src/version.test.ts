import { expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { CLI_VERSION } from "./version.ts";

declare const __KISTE_CLI_VERSION__: string | undefined;

// The build bakes the version in (`define` in vite.config.ts, checked in `apps/server/src/cli.e2e.test.ts`); the tests
// run with `vitest.config.ts` without that `define` and so exercise the fallback to package.json.
test("without the build `define` the version comes from package.json", () => {
  expect(typeof __KISTE_CLI_VERSION__).toBe("undefined");
  expect(CLI_VERSION).toBe(pkg.version);
  expect(CLI_VERSION).toMatch(/^\d+\.\d+\.\d+/);
});
