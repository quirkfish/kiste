import { createRequire } from "node:module";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { licenseNotices } from "../../../scripts/license-notices.ts";

// The build plugin that carries third-party license texts into the bundles (web app and this CLI).
const apiRequire = createRequire(fileURLToPath(new URL("../../api/package.json", import.meta.url)));
const openapiFetch = dirname(apiRequire.resolve("openapi-fetch/package.json"));

type Hook = (this: unknown, options: unknown, bundle: Record<string, unknown>) => void;

function run(plugin: ReturnType<typeof licenseNotices>, bundle: Record<string, unknown>) {
  const ctx = {
    emitFile: vi.fn(),
    error: vi.fn((message: string) => {
      throw new Error(message);
    }),
  };
  (plugin.generateBundle as Hook).call(ctx, {}, bundle);
  return ctx;
}

test("appends the license of every bundled package to the single chunk, and nothing for own code", () => {
  const chunk = {
    type: "chunk",
    code: "console.log(1);",
    modules: { [`${openapiFetch}/dist/index.mjs`]: {}, "/repo/packages/core/src/index.ts": {} },
  };
  run(licenseNotices(), { "kiste.mjs": chunk });
  expect(chunk.code).toMatch(
    /^console\.log\(1\);\n\/\*\nThird-party licenses\n\nopenapi-fetch \d+\.\d+\.\d+ \(MIT\)/,
  );
  expect(chunk.code).toContain("Permission is hereby granted");
  expect(chunk.code.trimEnd().endsWith("*/")).toBe(true);
  expect(chunk.code).not.toContain("@kiste/core");
});

test("with a file name it emits an asset and leaves the code alone; extra packages are included", () => {
  const plugin = licenseNotices({ file: "third-party-licenses.txt", extra: ["openapi-fetch"] });
  (plugin.configResolved as (config: { root: string }) => void)({ root: dirname(openapiFetch) });
  const chunk = { type: "chunk", code: "x", modules: {} };
  const ctx = run(plugin, { "index.js": chunk });
  expect(chunk.code).toBe("x");
  expect(ctx.emitFile).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "asset",
      fileName: "third-party-licenses.txt",
      source: expect.stringContaining("openapi-fetch"),
    }),
  );
});
