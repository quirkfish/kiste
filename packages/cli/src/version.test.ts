import { expect, test } from "vitest";
import pkg from "../package.json" with { type: "json" };
import { CLI_VERSION } from "./version.ts";

declare const __KISTE_CLI_VERSION__: string | undefined;

// Der Build setzt die Version fest ein (`define` in vite.config.ts, geprüft in `apps/server/src/cli.e2e.test.ts`);
// die Tests laufen mit `vitest.config.ts` ohne dieses `define` und üben so den Rückgriff auf die package.json.
test("ohne Build-`define` kommt die Version aus der package.json", () => {
  expect(typeof __KISTE_CLI_VERSION__).toBe("undefined");
  expect(CLI_VERSION).toBe(pkg.version);
  expect(CLI_VERSION).toMatch(/^\d+\.\d+\.\d+/);
});
