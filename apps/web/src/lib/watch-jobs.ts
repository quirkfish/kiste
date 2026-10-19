import { KisteApiError } from "@kiste/api";
import type { QueryClient } from "@tanstack/react-query";
import { refreshAfterJobs, renditionsQuery } from "@/api";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wartet nach Uploads auf die Hintergrund-Jobs (Metadaten, Thumbnails) der neuen Versionen und frischt
 * danach Liste und Detailseiten auf, damit Thumbnails ohne Neuladen erscheinen. Gefragt wird nach den
 * Renditions der ältesten wartenden Version: Der Server arbeitet die Jobs in der Reihenfolge der Uploads
 * ab, also genügt eine Abfrage alle `intervalMs` für beliebig viele Uploads. Nach `timeoutMs` gibt der
 * Wächter eine Version auf (hängender oder fehlgeschlagener Job).
 */
export function createJobWatcher(
  queryClient: QueryClient,
  { intervalMs = 2000, timeoutMs = 5 * 60_000 } = {},
) {
  /** `since`: seit wann die Version an der Reihe ist; fehlt, bis sie zum ersten Mal abgefragt wird. */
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
