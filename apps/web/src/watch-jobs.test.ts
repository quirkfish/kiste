import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ASSETS_KEY } from "./api";
import { createJobWatcher } from "./lib/watch-jobs";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Fake-Server für die Renditions: Pro Version eine Liste von Ständen, der letzte gilt für alle weiteren Abfragen. */
function setUp(statuses: Record<string, string[]>) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      const key =
        new URL(request.url).pathname
          .match(/assets\/([^/]+)\/versions\/(\d+)/)
          ?.slice(1, 3)
          .join("/") ?? "";
      asked.push(key);
      const list = statuses[key] ?? ["none"];
      const status = list.length > 1 ? list.shift() : list[0];
      if (status === "error") {
        return Response.json({ error: { code: "internal_error", message: "x" } }, { status: 500 });
      }
      if (status === "missing") {
        return Response.json({ error: { code: "not_found", message: "x" } }, { status: 404 });
      }
      if (status === "offline") throw new TypeError("Failed to fetch");
      return Response.json({ status, items: [] });
    }),
  );
  const queryClient = new QueryClient();
  const refresh = vi.spyOn(queryClient, "invalidateQueries");
  return { asked, queryClient, refresh, watcher: createJobWatcher(queryClient) };
}

test("fragt die älteste Version alle 2 s ab, bis ihre Jobs durch sind, und frischt dann auf", async () => {
  const { asked, refresh, watcher } = setUp({
    "a1/1": ["pending", "pending", "done"],
    "a2/1": ["done"],
  });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1"]);
  expect(refresh).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(2000);
  expect(asked).toEqual(["a1/1", "a1/1"]);
  await vi.advanceTimersByTimeAsync(2000);
  // a1 ist fertig; ohne weitere Wartezeit kommt a2 dran.
  expect(asked).toEqual(["a1/1", "a1/1", "a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ASSETS_KEY }));

  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(4); // danach Ruhe
});

test("frischt auch auf, wenn der Job schon vor der ersten Abfrage fertig war", async () => {
  const { refresh, watcher } = setUp({ "a1/1": ["done"] });
  watcher.watch("a1", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("gibt eine Version auf, deren Job nicht endet, und macht mit der nächsten weiter", async () => {
  const { asked, refresh, watcher } = setUp({ "a1/1": ["pending"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(5 * 60_000 + 2000);
  expect(asked.at(-1)).toBe("a2/1");
  expect(asked.filter((key) => key === "a1/1").length).toBeGreaterThan(100);
  expect(refresh).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked.at(-1)).toBe("a2/1");
});

test("scheitert eine Abfrage (Netz weg, Serverfehler), wird weiter gefragt, bis die Jobs durch sind", async () => {
  const { asked, refresh, watcher } = setUp({
    "a1/1": ["offline", "error", "pending", "done"],
    "a2/1": ["done"],
  });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1"]);
  await vi.advanceTimersByTimeAsync(4000);
  expect(asked).toEqual(["a1/1", "a1/1", "a1/1"]);
  expect(refresh).not.toHaveBeenCalled(); // noch kein Ergebnis, nichts aufzufrischen
  await vi.advanceTimersByTimeAsync(2000);
  // Erst als a1 fertig ist, kommt a2 dran, und die Seiten werden aufgefrischt.
  expect(asked).toEqual(["a1/1", "a1/1", "a1/1", "a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalled();
});

test("eine Abfrage, die nie gelingt, gibt die Version nach der Frist auf", async () => {
  const { asked, watcher } = setUp({ "a1/1": ["offline"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(5 * 60_000 + 2000);
  expect(asked.at(-1)).toBe("a2/1");
  expect(asked.filter((key) => key === "a1/1").length).toBeGreaterThan(100);
});

test("eine Absage des Servers (das Asset ist weg) beendet das Warten auf diese Version", async () => {
  const { asked, refresh, watcher } = setUp({ "a1/1": ["missing"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("die Frist läuft ab dem Beginn der Abfragen einer Version, nicht ab dem Anmelden", async () => {
  // a1 braucht 4 Minuten; a2 danach noch 2 weitere. Seit dem Anmelden von a2 sind dann 6 Minuten vergangen (die Frist
  // beträgt 5), seit dem Beginn der Abfragen nur 2.
  const { asked, refresh, watcher } = setUp({
    "a1/1": [...Array(120).fill("pending"), "done"],
    "a2/1": [...Array(60).fill("pending"), "done"],
  });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(7 * 60_000);
  expect(asked.filter((key) => key === "a1/1")).toHaveLength(121);
  // Alle 61 Abfragen von a2 laufen; zum Schluss „done“, danach Ruhe.
  expect(asked.filter((key) => key === "a2/1")).toHaveLength(61);
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ASSETS_KEY }));
  const total = asked.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(total);
});

test("eine später hinzugekommene Version startet die Abfrage neu", async () => {
  const { asked, watcher } = setUp({ "a1/1": ["done"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  await vi.advanceTimersByTimeAsync(0);
  watcher.watch("a2", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1", "a2/1"]);
});
