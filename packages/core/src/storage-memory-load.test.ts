import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { expect, test } from "vitest";
import { createLocalBlobStore } from "./storage.ts";

// Measures heap and array buffers while streaming. Next to other test files the garbage collector runs later and the
// peak drifts over the budget without any leak, so this file belongs to the load group (root `vitest.config.ts`).
const store = createLocalBlobStore(join(mkdtempSync(join(tmpdir(), "kiste-blobs-")), "blobs"));

test("128 MB with constant memory use", { timeout: 60_000 }, async () => {
  const chunk = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < chunk.length; i++) chunk[i] = (i * 31) % 251;
  const chunks = 128;
  const expected = createHash("sha256");
  for (let i = 0; i < chunks; i++) expected.update(chunk);

  const usage = () => {
    const m = process.memoryUsage();
    return m.heapUsed + m.arrayBuffers;
  };
  const before = usage();
  let peak = before;
  const timer = setInterval(() => {
    peak = Math.max(peak, usage());
  }, 2);
  // Each chunk is a new buffer, so collecting in memory would show.
  const source = Readable.from(
    (function* () {
      for (let i = 0; i < chunks; i++) yield Buffer.from(chunk);
    })(),
  );

  const result = await store.put(source);
  peak = Math.max(peak, usage());
  clearInterval(timer);

  expect(result).toEqual({ sha256: expected.digest("hex"), size: chunks * chunk.length });
  // Buffering the stream would peak at 128 MB or more. The peak includes chunks the garbage collector has not freed yet,
  // which reached 65 MB on Linux, so the budget leaves room for that and still catches buffering.
  expect(peak - before).toBeLessThan(96 * 1024 * 1024);
});
