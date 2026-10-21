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

/** Ein Runner, den der Test von Hand steuert: jeder Aufruf wartet, bis er `finish` oder `fail` ruft. */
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
    if (!call) throw new Error(`${name} läuft nicht`);
    return call;
  };
  return { run, calls, named };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const states = (queue: ReturnType<typeof createUploadQueue>) =>
  Object.fromEntries(queue.getSnapshot().map((u) => [u.file.name, u.status]));

test("jede Datei wird ein eigener Upload mit Fortschritt, Ergebnis und Meldung am Ende", async () => {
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

test("höchstens drei Uploads laufen gleichzeitig, ein fertiger gibt den Platz frei", async () => {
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

  // Auch ein Fehler gibt den Platz frei.
  named("a").fail(new Error("kaputt"));
  await tick();
  expect(states(queue)).toMatchObject({ a: "error", e: "uploading" });
  expect(run).toHaveBeenCalledTimes(5);
});

test("zehn Dateien auf einmal: nie mehr als drei gleichzeitig, am Ende alle fertig", async () => {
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

test("Abbrechen stoppt einen laufenden Upload, nimmt ihn aus der Liste und startet den nächsten", async () => {
  const { run, calls, named } = manualRunner();
  const onDone = vi.fn();
  const queue = createUploadQueue({ run, concurrency: 1, onDone });
  queue.add([file("a"), file("b"), file("c")], PROJECT);
  const [a, b] = queue.getSnapshot();

  // Ein wartender Upload startet nie.
  if (!b) throw new Error("b fehlt");
  queue.cancel(b.id);
  expect(states(queue)).toEqual({ a: "uploading", c: "queued" });

  if (!a) throw new Error("a fehlt");
  const { signal } = named("a").hooks;
  queue.cancel(a.id);
  expect(signal.aborted).toBe(true);
  expect(states(queue)).toEqual({ c: "uploading" });
  await tick();

  // Der abgebrochene meldet weder Fortschritt noch Fehler noch Erfolg zurück.
  named("a").hooks.onProgress(50);
  named("a").finish();
  await tick();
  expect(states(queue)).toEqual({ c: "uploading" });
  expect(onDone).not.toHaveBeenCalled();
  expect(calls.map((c) => c.upload.file.name)).toEqual(["a", "c"]);
});

test("ein Fehler bleibt mit seiner Meldung stehen; Erneut versuchen läuft ihn noch einmal", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("a"), file("b")], PROJECT);

  named("a").fail(new Error("Verbindung weg"));
  await tick();
  const failed = queue.getSnapshot().find((u) => u.file.name === "a");
  expect(failed).toMatchObject({
    status: "error",
    error: expect.objectContaining({ message: "Verbindung weg" }),
  });
  // Die anderen laufen unbeeindruckt weiter.
  expect(states(queue)).toEqual({ a: "error", b: "uploading" });

  queue.retry(failed?.id ?? -1);
  expect(states(queue)).toEqual({ a: "uploading", b: "uploading" });
  expect(queue.getSnapshot()[0]?.error).toBeUndefined();
  expect(calls.filter((c) => c.upload.file.name === "a")).toHaveLength(2);

  named("a").finish();
  await tick();
  expect(states(queue).a).toBe("done");

  // Nur ein fehlgeschlagener Upload lässt sich wiederholen.
  const before = calls.length;
  queue.retry(queue.getSnapshot()[0]?.id ?? -1);
  expect(calls).toHaveLength(before);
});

/** Dieselbe Datei, wie sie ein zweites Mal gewählt wird: neues `File` mit gleichem Namen, gleicher Größe und Änderungszeit. */
const picked = (name: string, size = 100) =>
  new File([new Uint8Array(size)], name, { lastModified: 1_700_000_000_000 });

test("dieselbe Datei für dasselbe Ziel steht nur einmal in der Liste", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run, concurrency: 1 });
  const other: UploadTarget = { kind: "asset", project: "space-boys" };
  const hull: UploadTarget = {
    kind: "version",
    asset: { id: "a1", name: "Hull", slug: "hull", projectSlug: "moon-base" },
  };
  const anchor: UploadTarget = {
    kind: "version",
    asset: { id: "a2", name: "Anchor", slug: "anchor", projectSlug: "moon-base" },
  };
  const names = () => queue.getSnapshot().map((u) => u.file.name);

  // Zweimal gewählt (auch in einem Zug): Es bleibt ein Upload, ob er läuft oder wartet.
  queue.add([picked("a.png"), picked("a.png")], PROJECT);
  queue.add([picked("a.png")], PROJECT);
  queue.add([picked("b.png")], PROJECT);
  queue.add([picked("b.png")], PROJECT);
  expect(names()).toEqual(["a.png", "b.png"]);

  // Anderes Ziel, andere Größe, anderes Asset: eigene Uploads.
  queue.add([picked("a.png")], other);
  queue.add([picked("a.png", 101)], PROJECT);
  queue.add([picked("a.png")], hull);
  queue.add([picked("a.png")], anchor);
  queue.add([picked("a.png")], hull);
  expect(queue.getSnapshot()).toHaveLength(6);
  expect(calls).toHaveLength(1);

  // Ein fertiger Upload ist nichts mehr, was zusammenzufassen wäre: Dieselbe Datei darf noch einmal hinauf.
  named("a.png").finish();
  await tick();
  expect(queue.getSnapshot()[0]).toMatchObject({ status: "done" });
  queue.add([picked("a.png")], PROJECT);
  expect(queue.getSnapshot()).toHaveLength(7);
});

test("dieselbe Datei noch einmal gewählt, nachdem ihr Upload scheiterte: derselbe Upload läuft erneut", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([picked("a.png")], PROJECT);
  named("a.png").fail(new Error("Verbindung weg"));
  await tick();
  expect(states(queue)).toEqual({ "a.png": "error" });
  const [failed] = queue.getSnapshot();

  queue.add([picked("a.png")], PROJECT);
  expect(queue.getSnapshot()).toHaveLength(1);
  expect(queue.getSnapshot()[0]).toMatchObject({ id: failed?.id, status: "uploading" });
  expect(queue.getSnapshot()[0]?.error).toBeUndefined();
  expect(calls).toHaveLength(2);
});

test("derselbe Upload wird beim Wiederholen mit denselben Daten erneut gestartet", async () => {
  const { run, calls, named } = manualRunner();
  const version: UploadTarget = {
    kind: "version",
    asset: { id: "a1", name: "Hull", slug: "hull", projectSlug: "moon-base" },
    note: "zweiter Versuch",
  };
  const queue = createUploadQueue({ run });
  const big = file("big.bin");
  queue.add([big], version);
  named("big.bin").fail(new Error("aus"));
  await tick();
  queue.retry(queue.getSnapshot()[0]?.id ?? -1);

  // Gleiche Datei, gleiches Ziel: So kann der Runner sich den Stand des vorigen Versuchs merken.
  expect(calls.map((c) => [c.upload.file, c.upload.target])).toEqual([
    [big, version],
    [big, version],
  ]);
  // Derselbe Idempotency-Key bei jedem Versuch; ein anderer Upload hat einen eigenen.
  expect(calls[1]?.upload.key).toBe(calls[0]?.upload.key);
  queue.add([file("other.bin")], version);
  expect(named("other.bin").upload.key).not.toBe(calls[0]?.upload.key);
});

test("retryFailed versucht nur die Fehlgeschlagenen, deren Fehler passt", async () => {
  const { run, calls, named } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("netz"), file("abgelehnt"), file("läuft")], PROJECT);
  named("netz").fail(new TypeError("Failed to fetch"));
  named("abgelehnt").fail(new Error("ungültig"));
  await tick();

  queue.retryFailed((error) => error instanceof TypeError);
  expect(states(queue)).toEqual({ netz: "uploading", abgelehnt: "error", läuft: "uploading" });
  expect(calls.filter((c) => c.upload.file.name === "netz")).toHaveLength(2);
  expect(calls.filter((c) => c.upload.file.name === "läuft")).toHaveLength(1);
});

test("fertige Uploads lassen sich ausblenden, offene bleiben", async () => {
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

test("cancelAll bricht alles ab und leert die Liste", async () => {
  const { run, calls } = manualRunner();
  const queue = createUploadQueue({ run });
  queue.add([file("a"), file("b"), file("c"), file("d")], PROJECT);
  void queue.cancelAll();
  expect(queue.getSnapshot()).toEqual([]);
  expect(calls.every((c) => c.hooks.signal.aborted)).toBe(true);
  expect(run).toHaveBeenCalledTimes(3); // d war nie dran
});

test("cancelAll verwirft laufende (nach dem Ende ihres Laufs), wartende und fehlgeschlagene, fertige nicht; erfüllt danach", async () => {
  const { run, named } = manualRunner();
  const order: string[] = [];
  let release = () => {};
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onDiscard = vi.fn(async (upload: Upload) => {
    order.push(`discard ${upload.file.name}`);
    if (upload.file.name === "b") await slow;
    // Ein Fehler beim Verwerfen hält nichts auf.
    if (upload.file.name === "c") throw new Error("Server weg");
  });
  const queue = createUploadQueue({ run, onDiscard, concurrency: 2 });
  queue.add([file("fertig"), file("a"), file("b"), file("c")], PROJECT);
  named("fertig").finish();
  await tick();
  named("a").fail(new Error("kaputt"));
  await tick();
  expect(states(queue)).toEqual({ fertig: "done", a: "error", b: "uploading", c: "uploading" });

  let settled = false;
  const all = queue.cancelAll().then(() => {
    settled = true;
  });
  expect(queue.getSnapshot()).toEqual([]);
  await tick();
  expect(order.sort()).toEqual(["discard a", "discard b", "discard c"]);
  expect(settled).toBe(false); // b verwirft noch
  release();
  await all;
  expect(settled).toBe(true);
});

test("ein abgebrochener Lauf wird erst verworfen, wenn er geendet hat: So kommt keine Adresse mehr nach", async () => {
  let end = () => {};
  // Ein Lauf, der den Abbruch erst später bemerkt (etwa mitten im Lesen der Datei).
  const run = () =>
    new Promise<UploadResult>((_resolve, reject) => {
      end = () => reject(new Error("abgebrochen"));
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

test("cancel eines fehlgeschlagenen Uploads (✕) verwirft seinen Stand; eines fertigen nicht", async () => {
  const { run, named } = manualRunner();
  const onDiscard = vi.fn();
  const queue = createUploadQueue({ run, onDiscard });
  queue.add([file("a"), file("b")], PROJECT);
  named("a").fail(new Error("kaputt"));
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

test("isActive: wartend und laufend zählen, fertig und fehlgeschlagen nicht", async () => {
  const { run, named } = manualRunner();
  const queue = createUploadQueue({ run, concurrency: 1 });
  expect(isActive(queue.getSnapshot())).toBe(false);
  queue.add([file("a"), file("b")], PROJECT);
  expect(isActive(queue.getSnapshot())).toBe(true);
  named("a").fail(new Error("x"));
  await tick();
  expect(isActive(queue.getSnapshot())).toBe(true); // b läuft
  named("b").finish();
  await tick();
  expect(isActive(queue.getSnapshot())).toBe(false);
});

test("getSnapshot bleibt gleich, solange sich nichts ändert (useSyncExternalStore)", () => {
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
