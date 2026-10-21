import { useQueryClient } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { type ReactNode, useEffect, useState } from "react";
import { ASSETS_KEY, client } from "@/api";
import { UploadBar } from "@/components/uploads/upload-bar";
import { UploadContext } from "@/components/uploads/use-uploads";
import { isResumable } from "@/lib/errors";
import { createResumeStore } from "@/lib/resume-store";
import { createUploader } from "@/lib/upload-file";
import { createUploadQueue } from "@/lib/upload-queue";
import { createJobWatcher } from "@/lib/watch-jobs";

/**
 * Die Upload-Warteschlange der ganzen App samt Upload-Leiste. Sie liegt über den Seiten, damit Uploads beim
 * Wechsel zwischen Projekt und Detailseite weiterlaufen; wer die App verlässt (Abmelden), bricht sie ab.
 * Nach jedem Upload laden Liste und Detailseiten neu (`ASSETS_KEY`), danach, wenn die Jobs des Servers
 * (Thumbnails, Metadaten) durch sind, noch einmal. Ist der Browser nach einem Verbindungsabbruch wieder online, setzt
 * sie die daran gescheiterten Uploads von selbst fort.
 */
export function UploadProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  // Der Stand angefangener Uploads gehört dem Benutzer; `_app` baut den Provider für jeden Benutzer neu auf.
  const { me } = useRouteContext({ from: "/_app" });
  const [queue] = useState(() => {
    const watcher = createJobWatcher(queryClient);
    const uploader = createUploader({ client, store: createResumeStore({ userId: me.id }) });
    return createUploadQueue({
      run: uploader,
      onDiscard: uploader.discard,
      onDone: ({ result }) => {
        void queryClient.invalidateQueries({ queryKey: ASSETS_KEY });
        watcher.watch(result.assetId, result.version);
      },
    });
  });
  // Das Netz: Wer die App ohne Abmelden verlässt, bricht die Uploads ab und verwirft ihren Stand.
  useEffect(() => () => void queue.cancelAll(), [queue]);
  useEffect(() => {
    const resume = () => queue.retryFailed(isResumable);
    window.addEventListener("online", resume);
    return () => window.removeEventListener("online", resume);
  }, [queue]);

  return (
    <UploadContext value={queue}>
      {children}
      <UploadBar />
    </UploadContext>
  );
}
