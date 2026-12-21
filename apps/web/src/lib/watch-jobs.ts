import { KisteApiError } from "@quirkfish/kiste-api";
import type { QueryClient } from "@tanstack/react-query";
import { refreshAfterJobs, renditionsQuery } from "@/api";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * After uploads, waits for the background jobs (metadata, thumbnails) of the new versions and then refreshes the list and
 * detail pages so thumbnails appear without a reload. It polls the renditions of the oldest waiting version: the server
 * processes jobs in upload order, so one query every `intervalMs` is enough for any number of uploads. After
 * `timeoutMs` the watcher gives up on a version (stuck or failed job).
 */
export function createJobWatcher(
  queryClient: QueryClient,
  { intervalMs = 2000, timeoutMs = 5 * 60_000 } = {},
) {
  /** `since`: since when the version has been up; missing until it is polled for the first time. */
  const waiting: { assetId: string; version: number; since?: number }[] = [];
  let running = false;

  async function loop() {
    running = true;
    try {
      for (let next = waiting[0]; next; next = waiting[0]) {
        next.since ??= Date.now();
        let pending = true;
        try {
          const list = await queryClient.fetchQuery(renditionsQuery(next.assetId, next.version));
          pending = list.status === "pending";
        } catch (error) {
          pending = !(error instanceof KisteApiError && error.status < 500);
        }
        if (pending && Date.now() - next.since < timeoutMs) {
          await sleep(intervalMs);
          continue;
        }
        waiting.shift();
        void refreshAfterJobs(queryClient);
      }
    } finally {
      running = false;
    }
  }

  return {
    watch(assetId: string, version: number) {
      waiting.push({ assetId, version });
      if (!running) void loop();
    },
  };
}
