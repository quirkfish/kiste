import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { isChunkError } from "@/lib/errors";

const RELOAD_KEY = "kiste:chunk-reload";

/**
 * The router's error page (`defaultErrorComponent`): anything that goes wrong while loading a route or rendering, such as
 * `GET /auth/me` returning 500 after a server restart, gets a translated message instead of the English default.
 * "Try again" resets the error boundary and reloads the routes. If part of the app failed to load (usually a newer
 * version on the server), only reloading the page helps.
 */
export function RouterError({ error: thrown, reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  // Anything can be thrown, not just an `Error`.
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  const chunk = isChunkError(error);
  // Our own errors carry their code as the message (see `errorText`), which maps it to its text.
  const shown = chunk ? new Error("chunk_load") : error;
  // Usually a tab from before a deploy: reload once by ourselves. The timestamp prevents a loop when reloading does not
  // help (network down); then the message stays.
  useEffect(() => {
    if (!chunk) return;
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < 30_000) return;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
    window.location.reload();
  }, [chunk]);

  return (
    <div className="mx-auto grid w-full max-w-md gap-3 p-4">
      <h1 className="font-semibold text-2xl">{t("routerError.title")}</h1>
      <ErrorState
        error={shown}
        onRetry={() => {
          reset();
          void router.invalidate();
        }}
      >
        {chunk && (
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            {t("routerError.reload")}
          </Button>
        )}
      </ErrorState>
    </div>
  );
}
