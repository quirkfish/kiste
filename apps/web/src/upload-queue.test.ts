import { expect, test, vi } from "vitest";
import {
  createUploadQueue,
  isActive,
  MAX_PARALLEL_UPLOADS,
  type Upload,
  type UploadHooks,
  type UploadResult,
  type UploadTarget,
} from "./lib/upload-queue";

const PROJECT: UploadTarget = { kind: "asset", project: "moon-base" };
const file = (name: string, size = 100) => new File([new Uint8Array(size)], name);
const result = (name: string): UploadResult => ({
  assetId: `id-${name}`,
  projectSlug: "moon-base",
  slug: name,
  version: 1,
});

/** A runner the test drives by hand: each call waits until the test calls `finish` or `fail`. */
function manualRunner() {
  type Call = {
    upload: Upload;
    hooks: UploadHooks;
    finish: () => void;
    fail: (error: Error) => void;
  };
  const calls: Call[] = [];
  const run = vi.fn(
    (upload: Upload, hooks: UploadHooks) =>
      new Promise<UploadResult>((resolve, reject) => {
        hooks.signal.addEventListener("abort", () => reject(hooks.signal.reason));
        calls.push({
          upload,
          hooks,
          finish: () => resolve(result(upload.file.name)),
          fail: reject,
        });
      }),
  );
  const named = (name: string) => {
    const call = calls.findLast((c) => c.upload.file.name === name);
    if (!call) throw new Error(`${name} is not running`);
    return call;
  };
  return { run, calls, named };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const states = (queue: ReturnType<typeof createUploadQueue>) =>
  Object.fromEntries(queue.getSnapshot().map((u) => [u.file.name, u.status]));

test("each file becomes its own upload with progress, result and a notification at the end", async () => {
  const { run, named } = manualRunner();
  const onDone = vi.fn();
  const queue = createUploadQueue({ run, onDone });
  const seen: number[] = [];
  queue.subscribe(() => seen.push(queue.getSnapshot()[0]?.sent ?? -1));

  queue.add([file("a.png", 1000)], PROJECT);
  expect(queue.getSnapshot()).toMatchObject([{ status: "uploading", sent: 0 }]);

  named("a.png").hooks.onProgress(400);
  expect(queue.getSnapshot()[0]).toMatchObject({ status: "uploading", sent: 400 });
  named("a.png").finish();
  await tick();

  expect(queue.getSnapshot()[0]).toMatchObject({
    status: "done",
    sent: 1000,
    result: result("a.png"),
  });
  expect(onDone).toHaveBeenCalledOnce();
  expect(onDone.mock.calls[0]?.[0]).toMatchObject({ target: PROJECT, result: result("a.png") });
  expect(seen).toContain(400);
});

test("at most three uploads run at once, a finished one frees its slot", async () => {
  expect(MAX_PARALLEL_UPLOADS).toBe(3);
  const { run, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add(
    ["a", "b", "c", "d", "e"].map((name) => file(name)),
    PROJECT,
  );

  expect(states(queue)).toEqual({
    a: "uploading",
    b: "uploading",
    c: "uploading",
    d: "queued",
    e: "queued",
  });
  expect(run).toHaveBeenCalledTimes(3);

  named("b").finish();
  await tick();
  expect(states(queue)).toEqual({
    a: "uploading",
    b: "done",
    c: "uploading",
    d: "uploading",
    e: "queued",
  });

  // An error frees the slot too.
  named("a").fail(new Error("broken"));
  await tick();
  expect(states(queue)).toMatchObject({ a: "error", e: "uploading" });
  expect(run).toHaveBeenCalledTimes(5);
});

test("ten files at once: never more than three at a time, all done at the end", async () => {
  let running = 0;
  let peak = 0;
  const queue = createUploadQueue({
    run: async (upload) => {
      peak = Math.max(peak, ++running);
      await tick();
      running--;
      return result(upload.file.name);
    },
  });
  queue.add(
    Array.from({ length: 10 }, (_, i) => file(`img-${i}.png`)),
    PROJECT,
  );

  await vi.waitFor(() => expect(queue.getSnapshot().every((u) => u.status === "done")).toBe(true));
  expect(queue.getSnapshot()).toHaveLength(10);
  expect(peak).toBe(3);
});

test("cancel stops a running upload, removes it from the list and starts the next", async () => {
  const { run, calls, named } = manualRunner();
  const onDone = vi.fn();
  const queue = createUploadQueue({ run, concurrency: 1, onDone });
  queue.add([file("a"), file("b"), file("c")], PROJECT);
  const [a, b] = queue.getSnapshot();

  // A queued upload never starts.
  if (!b) throw new Error("b missing");
  queue.cancel(b.id);
  expect(states(queue)).toEqual({ a: "uploading", c: "queued" });

  if (!a) throw new Error("a missing");
  const { signal } = named("a").hooks;
  queue.cancel(a.id);
  expect(signal.aborted).toBe(true);
  expect(states(queue)).toEqual({ c: "uploading" });
  await tick();

  // The cancelled one reports neither progress nor error nor success.
  named("a").hooks.onProgress(50);
  named("a").finish();
  await tick();
  expect(states(queue)).toEqual({ c: "uploading" });
  expect(onDone).not.toHaveBeenCalled();
  expect(calls.map((c) => c.upload.file.name)).toEqual(["a", "c"]);
});

test("an error stays with its message; Retry runs it again", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("a"), file("b")], PROJECT);

  named("a").fail(new Error("connection lost"));
  await tick();
  const failed = queue.getSnapshot().find((u) => u.file.name === "a");
  expect(failed).toMatchObject({
    status: "error",
    error: expect.objectContaining({ message: "connection lost" }),
  });
  // The others carry on unaffected.
  expect(states(queue)).toEqual({ a: "error", b: "uploading" });

  queue.retry(failed?.id ?? -1);
  expect(states(queue)).toEqual({ a: "uploading", b: "uploading" });
  expect(queue.getSnapshot()[0]?.error).toBeUndefined();
  expect(calls.filter((c) => c.upload.file.name === "a")).toHaveLength(2);

  named("a").finish();
  await tick();
  expect(states(queue).a).toBe("done");

  // Only a failed upload can be retried.
  const before = calls.length;
  queue.retry(queue.getSnapshot()[0]?.id ?? -1);
  expect(calls).toHaveLength(before);
});

/** The same file picked a second time: a new `File` with the same name, size and modification time. */
const picked = (name: string, size = 100) =>
  new File([new Uint8Array(size)], name, { lastModified: 1_700_000_000_000 });

test("the same file for the same target is listed only once", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run, concurrency: 1 });
  const other: UploadTarget = { kind: "asset", project: "starfield" };
  const hull: UploadTarget = {
    kind: "version",
    asset: { id: "a1", name: "Hull", slug: "hull", projectSlug: "moon-base" },
  };
  const anchor: UploadTarget = {
    kind: "version",
    asset: { id: "a2", name: "Anchor", slug: "anchor", projectSlug: "moon-base" },
  };
  const names = () => queue.getSnapshot().map((u) => u.file.name);

  // Picked twice (also in one go): it stays one upload, whether running or queued.
  queue.add([picked("a.png"), picked("a.png")], PROJECT);
  queue.add([picked("a.png")], PROJECT);
  queue.add([picked("b.png")], PROJECT);
  queue.add([picked("b.png")], PROJECT);
  expect(names()).toEqual(["a.png", "b.png"]);

  // Other target, other size, other asset: separate uploads.
  queue.add([picked("a.png")], other);
  queue.add([picked("a.png", 101)], PROJECT);
  queue.add([picked("a.png")], hull);
  queue.add([picked("a.png")], anchor);
  queue.add([picked("a.png")], hull);
  expect(queue.getSnapshot()).toHaveLength(6);
  expect(calls).toHaveLength(1);

  // A finished upload is nothing to merge with any more: the same file may be uploaded again.
  named("a.png").finish();
  await tick();
  expect(queue.getSnapshot()[0]).toMatchObject({ status: "done" });
  queue.add([picked("a.png")], PROJECT);
  expect(queue.getSnapshot()).toHaveLength(7);
});

test("the same file picked again after its upload failed: the same upload runs again", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([picked("a.png")], PROJECT);
  named("a.png").fail(new Error("connection lost"));
  await tick();
  expect(states(queue)).toEqual({ "a.png": "error" });
  const [failed] = queue.getSnapshot();

  queue.add([picked("a.png")], PROJECT);
  expect(queue.getSnapshot()).toHaveLength(1);
  expect(queue.getSnapshot()[0]).toMatchObject({ id: failed?.id, status: "uploading" });
  expect(queue.getSnapshot()[0]?.error).toBeUndefined();
  expect(calls).toHaveLength(2);
});

test("on retry the same upload is restarted with the same data", async () => {
  const { run, calls, named } = manualRunner();
  const version: UploadTarget = {
    kind: "version",
    asset: { id: "a1", name: "Hull", slug: "hull", projectSlug: "moon-base" },
    note: "second attempt",
  };
  const queue = createUploadQueue({ run });
  const big = file("big.bin");
  queue.add([big], version);
  named("big.bin").fail(new Error("off"));
  await tick();
  queue.retry(queue.getSnapshot()[0]?.id ?? -1);

  // Same file, same target: this way the runner can remember the progress of the previous attempt.
  expect(calls.map((c) => [c.upload.file, c.upload.target])).toEqual([
    [big, version],
    [big, version],
  ]);
  // The same Idempotency-Key on every attempt; another upload has its own.
  expect(calls[1]?.upload.key).toBe(calls[0]?.upload.key);
  queue.add([file("other.bin")], version);
  expect(named("other.bin").upload.key).not.toBe(calls[0]?.upload.key);
});

test("retryFailed retries only the failed ones whose error matches", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("network"), file("rejected"), file("running")], PROJECT);
  named("network").fail(new TypeError("Failed to fetch"));
  named("rejected").fail(new Error("invalid"));
  await tick();

  queue.retryFailed((error) => error instanceof TypeError);
  expect(states(queue)).toEqual({ network: "uploading", rejected: "error", running: "uploading" });
  expect(calls.filter((c) => c.upload.file.name === "network")).toHaveLength(2);
  expect(calls.filter((c) => c.upload.file.name === "running")).toHaveLength(1);
});

test("finished uploads can be cleared, open ones stay", async () => {
  const { run, named } = manualRunner();
  const queue = createUploadQueue({ run, concurrency: 2 });
  queue.add([file("a"), file("b"), file("c")], PROJECT);
  named("a").finish();
  named("b").fail(new Error("x"));
  await tick();
  expect(states(queue)).toEqual({ a: "done", b: "error", c: "uploading" });

  queue.clearFinished();
  expect(states(queue)).toEqual({ b: "error", c: "uploading" });
});

test("cancelAll cancels everything and empties the list", async () => {
  const { run, calls } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("a"), file("b"), file("c"), file("d")], PROJECT);
  void queue.cancelAll();
  expect(queue.getSnapshot()).toEqual([]);
  expect(calls.every((c) => c.hooks.signal.aborted)).toBe(true);
  expect(run).toHaveBeenCalledTimes(3); // d never got its turn
});

test("cancelAll discards running (after their run ended), queued and failed ones, not finished ones; resolves afterwards", async () => {
  const { run, named } = manualRunner();
  const order: string[] = [];
  let release = () => {};
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onDiscard = vi.fn(async (upload: Upload) => {
    order.push(`discard ${upload.file.name}`);
    if (upload.file.name === "b") await slow;
    // An error while discarding holds nothing up.
    if (upload.file.name === "c") throw new Error("server gone");
  });
  const queue = createUploadQueue({ run, onDiscard, concurrency: 2 });
  queue.add([file("finished"), file("a"), file("b"), file("c")], PROJECT);
  named("finished").finish();
  await tick();
  named("a").fail(new Error("broken"));
  await tick();
  expect(states(queue)).toEqual({ finished: "done", a: "error", b: "uploading", c: "uploading" });

  let settled = false;
  const all = queue.cancelAll().then(() => {
    settled = true;
  });
  expect(queue.getSnapshot()).toEqual([]);
  await tick();
  expect(order.sort()).toEqual(["discard a", "discard b", "discard c"]);
  expect(settled).toBe(false); // b is still discarding
  release();
  await all;
  expect(settled).toBe(true);
});

test("a cancelled run is discarded only once it has ended: so no upload URL arrives afterwards", async () => {
  let end = () => {};
  // A run that notices the cancellation only later (e.g. while reading the file).
  const run = () =>
    new Promise<UploadResult>((_resolve, reject) => {
      end = () => reject(new Error("cancelled"));
    });
  const onDiscard = vi.fn();
  const queue = createUploadQueue({ run, onDiscard });
  queue.add([file("a")], PROJECT);
  const cancelled = queue.cancelAll();
  await tick();
  expect(onDiscard).not.toHaveBeenCalled();
  end();
  await cancelled;
  expect(onDiscard).toHaveBeenCalledTimes(1);
});

test("cancel of a failed upload (✕) discards its progress; of a finished one does not", async () => {
  const { run, named } = manualRunner();
  const onDiscard = vi.fn();
  const queue = createUploadQueue({ run, onDiscard });
  queue.add([file("a"), file("b")], PROJECT);
  named("a").fail(new Error("broken"));
  named("b").finish();
  await tick();
  const [failed, done] = queue.getSnapshot();

  await queue.cancel(failed?.id ?? 0);
  expect(onDiscard).toHaveBeenCalledTimes(1);
  expect(onDiscard.mock.calls[0]?.[0]).toMatchObject({ id: failed?.id, status: "error" });
  await queue.cancel(done?.id ?? 0);
  expect(onDiscard).toHaveBeenCalledTimes(1);
  expect(queue.getSnapshot()).toEqual([]);
});

test("isActive: queued and running count, finished and failed do not", async () => {
  const { run, named } = manualRunner();
  const queue = createUploadQueue({ run, concurrency: 1 });
  expect(isActive(queue.getSnapshot())).toBe(false);
  queue.add([file("a"), file("b")], PROJECT);
  expect(isActive(queue.getSnapshot())).toBe(true);
  named("a").fail(new Error("x"));
  await tick();
  expect(isActive(queue.getSnapshot())).toBe(true); // b is running
  named("b").finish();
  await tick();
  expect(isActive(queue.getSnapshot())).toBe(false);
});

test("getSnapshot stays the same as long as nothing changes (useSyncExternalStore)", () => {
  const { run } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("a")], PROJECT);
  expect(queue.getSnapshot()).toBe(queue.getSnapshot());
  const listener = vi.fn();
  const unsubscribe = queue.subscribe(listener);
  queue.clearFinished();
  expect(listener).toHaveBeenCalledOnce();
  unsubscribe();
  queue.cancelAll();
  expect(listener).toHaveBeenCalledOnce();
});
