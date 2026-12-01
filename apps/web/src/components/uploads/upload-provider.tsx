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
 * The app-wide upload queue together with the upload bar. It sits above the pages so uploads continue while switching
 * between project and detail page; leaving the app (sign-out) cancels them. After each upload the list and detail
 * pages reload (`ASSETS_KEY`), and once more when the server's jobs (thumbnails, metadata) are done. When the browser
 * is back online after a connection loss, it resumes the uploads that failed because of it on its own.
 */
export function UploadProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  // The state of started uploads belongs to the user; `_app` rebuilds the provider for each user.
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
  // Safety net: leaving the app without signing out cancels the uploads and discards their state.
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
