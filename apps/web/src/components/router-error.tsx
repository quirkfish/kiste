import { type ErrorComponentProps, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/states";
import { Button } from "@/components/ui/button";
import { isChunkError, isNetworkError } from "@/lib/errors";

/**
 * Fehlerseite des Routers (`defaultErrorComponent`): Was beim Laden einer Route oder beim Rendern schiefgeht,
 * etwa wenn `GET /auth/me` nach dem Neustart des Servers 500 liefert, bekommt eine übersetzte Meldung statt
 * des englischen Standards. „Erneut versuchen“ setzt die Fehlergrenze zurück und lädt die Routen neu. Ließ sich
 * ein Teil der App nicht laden (meist eine neuere Version auf dem Server), hilft nur das Neuladen der Seite.
 */
export function RouterError({ error: thrown, reset }: ErrorComponentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  // Geworfen werden kann alles, nicht nur ein `Error`.
  const error = thrown instanceof Error ? thrown : new Error(String(thrown));
  const chunk = isChunkError(error);
  // Eigene Fehler tragen ihren Code als Meldung (siehe `errorText`), so kommen sie zu ihrem Text.
  const shown = chunk
    ? new Error("chunk_load")
    : isNetworkError(error)
      ? new Error("network")
      : error;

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
