import { Link } from "@tanstack/react-router";
import { AlertCircleIcon, CheckIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useUploadQueue, useUploads } from "@/components/uploads/use-uploads";
import { uploadErrorText } from "@/lib/errors";
import { formatBytes } from "@/lib/format";
import { useBeforeUnload } from "@/lib/hooks";
import { isActive, type Upload } from "@/lib/upload-queue";
import { cn } from "@/lib/utils";

function UploadRow({ upload }: { upload: Upload }) {
  const { t, i18n } = useTranslation();
  const queue = useUploadQueue();
  const { file, target, status, sent } = upload;
  const bytes = (value: number) => formatBytes(value, i18n.resolvedLanguage);
  const percent = file.size > 0 ? Math.round((sent / file.size) * 100) : 0;
  const open = upload.result && (
    <Link
      to="/p/$project/a/$asset"
      params={{ project: upload.result.projectSlug, asset: upload.result.slug }}
      search={{ v: undefined }}
      aria-label={t("uploads.openLabel", { name: file.name })}
      className="text-foreground underline underline-offset-2"
    >
      {t("uploads.open")}
    </Link>
  );

  return (
    <li className="grid gap-1.5 text-sm">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={file.name}>
            {file.name}
          </p>
          {target.kind === "version" && (
            <p className="truncate text-muted-foreground text-xs">
              {t("uploads.versionOf", { name: target.asset.name })}
            </p>
          )}
        </div>
        {status === "error" && (
          <Button
            variant="outline"
            size="xs"
            aria-label={t("uploads.retryLabel", { name: file.name })}
            onClick={() => queue.retry(upload.id)}
          >
            <RotateCcwIcon />
            {t("common.retry")}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t(
            status === "queued" || status === "uploading"
              ? "uploads.cancelLabel"
              : "uploads.dismissLabel",
            { name: file.name },
          )}
          // Abbrechen wie Verwerfen eines fehlgeschlagenen Uploads verwirft auch seinen Stand auf dem Server.
          onClick={() => void queue.cancel(upload.id)}
        >
          <XIcon />
        </Button>
      </div>
      {status !== "done" && (
        <div
          role="progressbar"
          aria-label={t("uploads.progressLabel", { name: file.name })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="h-1.5 overflow-hidden rounded-full bg-secondary"
        >
          {/* Bei einem Fehler zeigt der Balken, wo der Upload stehen blieb; „Erneut versuchen“ setzt dort fort. */}
          <div
            className={cn(
              "h-full transition-[width]",
              status === "error" ? "bg-destructive" : "bg-primary",
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      <p
        className={
          status === "error"
            ? "flex items-start gap-1 text-destructive text-xs"
            : "flex flex-wrap items-center gap-x-1.5 text-muted-foreground text-xs"
        }
      >
        {status === "queued" && t("uploads.waiting")}
        {status === "uploading" &&
          (sent >= file.size
            ? t("uploads.finishing")
            : t("uploads.progress", { sent: bytes(sent), total: bytes(file.size) }))}
        {status === "done" && (
          <>
            <CheckIcon className="size-3.5 text-emerald-600" aria-hidden />
            {upload.result && target.kind === "version"
              ? t("uploads.createdVersion", { number: upload.result.version })
              : t("uploads.createdAsset")}
            {open}
          </>
        )}
        {status === "error" && upload.error && (
          <>
            <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span role="alert">{uploadErrorText(t, upload.error)}</span>
          </>
        )}
      </p>
    </li>
  );
}

/**
 * Upload-Leiste unten rechts (auf dem Handy über die ganze Breite): Fortschritt je Datei, Abbrechen,
 * bei Fehlern „Erneut versuchen“. Solange Uploads laufen, warnt der Browser beim Verlassen der Seite.
 */
export function UploadBar() {
  const { t } = useTranslation();
  const queue = useUploadQueue();
  const uploads = useUploads();
  const active = isActive(uploads);
  useBeforeUnload(active);
  if (uploads.length === 0) return null;

  const finished = uploads.filter((upload) => upload.status === "done").length;
  const failed = uploads.filter((upload) => upload.status === "error").length;
  const summary = active
    ? t("uploads.summary.active", { done: finished + failed, total: uploads.length })
    : failed > 0
      ? t("uploads.summary.failed", { count: failed })
      : t("uploads.summary.done", { count: finished });

  return (
    <section
      aria-label={t("uploads.title")}
      className="fixed right-[max(0.75rem,env(safe-area-inset-right))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-30 grid gap-2 rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg sm:left-auto sm:w-96"
    >
      <div className="flex items-center gap-2">
        <h2 aria-live="polite" className="min-w-0 flex-1 truncate font-medium text-sm">
          {summary}
        </h2>
        <Button
          variant="ghost"
          size="xs"
          disabled={finished === 0}
          onClick={() => queue.clearFinished()}
        >
          {t("uploads.clear")}
        </Button>
      </div>
      <ul className="grid max-h-[40dvh] gap-3 overflow-y-auto">
        {uploads.map((upload) => (
          <UploadRow key={upload.id} upload={upload} />
        ))}
      </ul>
    </section>
  );
}
