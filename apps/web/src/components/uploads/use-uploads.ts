import { createContext, useContext, useSyncExternalStore } from "react";
import type { UploadQueue } from "@/lib/upload-queue";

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
