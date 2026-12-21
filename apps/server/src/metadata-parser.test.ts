// A parser that hangs (#11): the metadata job stops it at the time limit, and the server keeps answering meanwhile.
import { createAsset, createProject, createVersion } from "@kiste/core/db";
import { applyAutoMetadata } from "@kiste/core/metadata";
import { expect, test } from "vitest";
import { testApp } from "./testing.ts";

const LOOPING_PARSER = new URL(
  "../../../packages/core/test/fixtures/looping-parser.ts",
  import.meta.url,
);

test("GET /api/v1/health answers within 100 ms while a parser loops, which is stopped at the limit", {
  timeout: 20_000,
}, async () => {
  const { app, db, blobs, upload } = testApp();
  const sha256 = await upload(JSON.stringify({ asset: { version: "2.0" } }), "model/gltf+json");
  const asset = createAsset(db, { project: createProject(db, { name: "P" }).id, name: "A" });
  const version = createVersion(db, {
    assetId: asset.id,
    files: [{ path: "a.gltf", sha256, role: "main" }],
  });

  let running = true;
  const job = applyAutoMetadata(db, blobs, version.id, undefined, {
    parser: LOOPING_PARSER,
    timeoutMs: 1500,
  }).finally(() => {
    running = false;
  });
  const latencies: number[] = [];
  while (running) {
    const start = performance.now();
    const res = await app.request("/api/v1/health");
    latencies.push(performance.now() - start);
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  expect(latencies.length).toBeGreaterThan(5);
  expect(Math.max(...latencies)).toBeLessThan(100);
  expect((await job).metadata.auto).toEqual({
    warnings: [{ code: "metadata_timeout", params: { seconds: 1.5 } }],
  });
});
