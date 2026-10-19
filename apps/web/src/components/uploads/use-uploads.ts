import { createContext, useContext, useSyncExternalStore } from "react";
import { isActive, type UploadQueue } from "@/lib/upload-queue";

/** Die Warteschlange der App; gesetzt vom `UploadProvider`. */
export const UploadContext = createContext<UploadQueue | null>(null);

/** Die Warteschlange zum Hinzufügen, Abbrechen und Wiederholen; sie ändert sich nie, ihr Stand steckt in `useUploads`. */
export function useUploadQueue(): UploadQueue {
  const queue = useContext(UploadContext);
  if (!queue) throw new Error("useUploadQueue braucht einen UploadProvider");
  return queue;
}

/** Aktueller Stand aller Uploads; ändert sich bei jedem Fortschritt. */
export function useUploads() {
  const queue = useUploadQueue();
  return useSyncExternalStore(queue.subscribe, queue.getSnapshot);
}

/** Läuft oder wartet noch ein Upload? Rendert nur bei einem Wechsel neu, nicht bei jedem Fortschritt wie `useUploads`. */
export function useUploadsActive() {
  const queue = useUploadQueue();
  return useSyncExternalStore(queue.subscribe, () => isActive(queue.getSnapshot()));
}
