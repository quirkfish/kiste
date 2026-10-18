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
      return status === "error"
        ? Response.json({ error: { code: "internal_error", message: "x" } }, { status: 500 })
        : Response.json({ status, items: [] });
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

test("ein Fehler bei der Abfrage beendet das Warten auf diese Version", async () => {
  const { asked, refresh, watcher } = setUp({ "a1/1": ["error"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("eine später hinzugekommene Version startet die Abfrage neu", async () => {
  const { asked, watcher } = setUp({ "a1/1": ["done"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  await vi.advanceTimersByTimeAsync(0);
  watcher.watch("a2", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1", "a2/1"]);
});
