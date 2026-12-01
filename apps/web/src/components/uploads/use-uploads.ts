import { createContext, useContext, useSyncExternalStore } from "react";
import { isActive, type UploadQueue } from "@/lib/upload-queue";

/** The app's queue; set by `UploadProvider`. */
export const UploadContext = createContext<UploadQueue | null>(null);

/** The queue for adding, cancelling and retrying; it never changes, its state lives in `useUploads`. */
export function useUploadQueue(): UploadQueue {
  const queue = useContext(UploadContext);
  if (!queue) throw new Error("useUploadQueue braucht einen UploadProvider");
  return queue;
}

/** Current state of all uploads; changes on every progress update. */
export function useUploads() {
  const queue = useUploadQueue();
  return useSyncExternalStore(queue.subscribe, queue.getSnapshot);
}

/** Is an upload still running or waiting? Re-renders only on a change, not on every progress update like `useUploads`. */
export function useUploadsActive() {
  const queue = useUploadQueue();
  return useSyncExternalStore(queue.subscribe, () => isActive(queue.getSnapshot()));
}
