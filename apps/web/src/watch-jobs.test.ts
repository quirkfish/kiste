import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ASSETS_KEY } from "./api";
import { createJobWatcher } from "./lib/watch-jobs";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Fake server for the renditions: a list of states per version; the last one applies to all further requests. */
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

test("polls the oldest version every 2 s until its jobs are done, then refreshes", async () => {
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
  // a1 is done; a2 follows without further waiting.
  expect(asked).toEqual(["a1/1", "a1/1", "a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ASSETS_KEY }));

  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(4); // quiet afterwards
});

test("also refreshes if the job was already done before the first request", async () => {
  const { refresh, watcher } = setUp({ "a1/1": ["done"] });
  watcher.watch("a1", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(refresh).toHaveBeenCalledTimes(1);
});

test("gives up on a version whose job never ends and moves on to the next", async () => {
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

test("if a request fails (network gone, server error), polling continues until the jobs are done", async () => {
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
  expect(refresh).not.toHaveBeenCalled(); // no result yet, nothing to refresh
  await vi.advanceTimersByTimeAsync(2000);
  // Only once a1 is done does a2 follow, and the pages are refreshed.
  expect(asked).toEqual(["a1/1", "a1/1", "a1/1", "a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalled();
});

test("a request that never succeeds gives up on the version after the deadline", async () => {
  const { asked, watcher } = setUp({ "a1/1": ["offline"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(5 * 60_000 + 2000);
  expect(asked.at(-1)).toBe("a2/1");
  expect(asked.filter((key) => key === "a1/1").length).toBeGreaterThan(100);
});

test("a refusal by the server (the asset is gone) ends the wait for this version", async () => {
  const { asked, refresh, watcher } = setUp({ "a1/1": ["missing"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1", "a2/1"]);
  expect(refresh).toHaveBeenCalledTimes(2);
});

test("the deadline runs from the start of a version's polling, not from its registration", async () => {
  // a1 takes 4 minutes; a2 then 2 more. By then 6 minutes have passed since a2 was registered (the deadline is 5),
  // but only 2 since its polling started.
  const { asked, refresh, watcher } = setUp({
    "a1/1": [...Array(120).fill("pending"), "done"],
    "a2/1": [...Array(60).fill("pending"), "done"],
  });
  watcher.watch("a1", 1);
  watcher.watch("a2", 1);

  await vi.advanceTimersByTimeAsync(7 * 60_000);
  expect(asked.filter((key) => key === "a1/1")).toHaveLength(121);
  // All 61 requests for a2 run; "done" at the end, quiet afterwards.
  expect(asked.filter((key) => key === "a2/1")).toHaveLength(61);
  expect(refresh).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ASSETS_KEY }));
  const total = asked.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked).toHaveLength(total);
});

test("a version added later restarts the polling", async () => {
  const { asked, watcher } = setUp({ "a1/1": ["done"], "a2/1": ["done"] });
  watcher.watch("a1", 1);
  await vi.advanceTimersByTimeAsync(0);
  watcher.watch("a2", 1);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual(["a1/1", "a2/1"]);
});
