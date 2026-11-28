import { useQueryClient } from "@tanstack/react-query";
import { Link, useRouteContext, useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { COMMENTS_KEY, refreshAfterJobs, STATUS_KEY } from "@/api";
import { heldActions, useHeldActions } from "@/components/sets/held";
import { Button } from "@/components/ui/button";
import { errorText, isVersionChanged } from "@/lib/errors";
import {
  type HeldAction,
  type HeldTarget,
  heldLabel,
  noticesOf,
  targetName,
  unknownTarget,
} from "@/lib/held-actions";

/** Der Link eines gescheiterten Hinweises zum Ziel der Aktion. */
function ToTarget({ target }: { target: HeldTarget }): ReactNode {
  const { t } = useTranslation();
  switch (target.kind) {
    case "set":
      return (
        <Link
          to="/p/$project/sets/$set"
          params={{ project: target.projectSlug, set: target.slug }}
          search={{ c: undefined, size: undefined }}
        >
          {t("sets.held.toSet")}
        </Link>
      );
    case "asset":
      return (
        <Link
          to="/p/$project/a/$asset"
          params={{ project: target.projectSlug, asset: target.slug }}
          search={{ v: target.version }}
        >
          {t("sets.held.toAsset")}
        </Link>
      );
    case "project":
      return (
        <Link to="/p/$project" params={{ project: target.slug }}>
          {t("sets.held.toProject")}
        </Link>
      );
    default:
      return unknownTarget(target);
  }
}

/** Unter welchem Schlüssel stehen die Fehlertexte, die zum Ziel passen (sonst die allgemeinen)? */
function errorScope(target: HeldTarget): string | undefined {
  switch (target.kind) {
    case "set":
      return "sets.held";
    case "asset":
      return "status";
    case "project":
      return undefined;
    default:
      return unknownTarget(target);
  }
}

function Notice({ action, more }: { action: HeldAction; more: number }) {
  const { t } = useTranslation();
  const router = useRouter();
  const { target, state, result } = action;

  function undo() {
    const undone = heldActions.undo(action.id);
    // Zurück zu dem Set, an dem gehandelt wurde: Man will es meist gleich anders entscheiden.
    if (undone && router.state.location.href !== undone.from) router.history.push(undone.from);
  }

  return (
    <div
      data-slot="held-notice"
      data-state={state}
      className="pointer-events-auto flex max-w-full items-center gap-2 rounded-xl border bg-card py-1.5 pr-1.5 pl-4 text-sm shadow-lg"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 break-words">
          {state === "failed" && (
            <span className="font-semibold text-destructive">{t("sets.held.failed")}: </span>
          )}
          <span className="font-semibold">{heldLabel(t, action)}</span>
          <span className="text-muted-foreground"> · {targetName(target)}</span>
          {state === "sending" && (
            <span className="text-muted-foreground"> · {t("sets.held.sending")}</span>
          )}
          {more > 0 && (
            <span data-slot="held-more" className="text-muted-foreground">
              {" "}
              · {t("sets.held.more", { count: more })}
            </span>
          )}
        </p>
        {state === "failed" && action.error && (
          <p className="basis-full text-muted-foreground text-xs">
            {errorText(t, action.error, errorScope(target))}
          </p>
        )}
        {state === "held" && (
          <Button type="button" variant="outline" size="sm" onClick={undo}>
            {t("sets.held.undo")}
          </Button>
        )}
        {state === "failed" && (
          <>
            <Button asChild variant="outline" size="sm">
              <ToTarget target={target} />
            </Button>
            {/* Gehört die angezeigte Version nicht mehr zur Wahl, scheiterte ein zweiter Versuch genauso. */}
            {!isVersionChanged(action.error) && (
              <Button type="button" size="sm" onClick={() => void heldActions.retry(action.id)}>
                {t("sets.held.retry")}
              </Button>
            )}
          </>
        )}
        {state === "done" && result && "unbuilt" in result && (
          <p data-slot="unbuilt" className="basis-full text-muted-foreground text-xs">
            {t("sets.raw.unbuilt")}
          </p>
        )}
        {state === "done" && result && !("unbuilt" in result) && (
          <Button asChild variant="outline" size="sm">
            <Link
              to="/p/$project/a/$asset"
              params={{ project: result.projectSlug, asset: result.slug }}
              search={{ v: result.version }}
              onClick={() => heldActions.dismiss(action.id)}
            >
              {t("sets.held.openAsset")}
            </Link>
          </Button>
        )}
      </div>
      {(state === "failed" || state === "done") && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("common.close")}
          onClick={() => heldActions.dismiss(action.id)}
        >
          <XIcon />
        </Button>
      )}
    </div>
  );
}

/**
 * Die Hinweise zu den zurückgehaltenen Aktionen am oberen Rand (ADR 0020; „Alles gesehen“ ADR 0025: „Als gesehen markiert ·
 * Projekt · Rückgängig“, gescheitert mit „Zum Projekt“). Für Aktionen an Kandidaten-Sets: „Genommen: #3 · Set · Rückgängig“, solange die
 * Aktion wartet; danach kurz „Asset öffnen“, bei einer nicht gebauten Wahl eines Rohmaterial-Sets statt dessen, dass das
 * Asset bleibt, bis der Agent eine neue Version gebaut hat (ADR 0021); gescheitert bleibt der Hinweis mit „Zum Set“ und
 * „Erneut versuchen“, bis man ihn schließt. Warten mehrere, steht nur der jüngste da, mit „+n weitere“ (`noticesOf`).
 * Liegt einmal über der ganzen App; die Aktionen gehören der angemeldeten Person (`claim`).
 *
 * Verlässt jemand die Seite, gehen die wartenden Aktionen sofort raus: bei `pagehide` (Neuladen, Tab schließen) und schon,
 * wenn die Seite verdeckt wird (`visibilitychange`). Am Handy ist das oft das letzte Ereignis: Wer die App wechselt oder
 * sperrt, bekommt kein `pagehide`, die Fristen stehen im Hintergrund still, und ein verworfener Tab hört nie mehr etwas.
 * Dafür endet „Rückgängig“ auch beim Wechsel des Tabs. Nach jedem Versuch laden Listen, Sets, Kommentare und Status neu.
 */
export function HeldNotices() {
  const actions = useHeldActions();
  const queryClient = useQueryClient();
  const { me } = useRouteContext({ from: "/_app" });

  useEffect(() => heldActions.claim(me.id), [me.id]);

  useEffect(() => {
    const leave = () => void heldActions.flush();
    const hidden = () => {
      if (document.visibilityState === "hidden") leave();
    };
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", hidden);
    const stop = heldActions.onSettled((action) => {
      const refreshed = refreshAfterJobs(queryClient);
      void queryClient.invalidateQueries({ queryKey: COMMENTS_KEY });
      void queryClient.invalidateQueries({ queryKey: STATUS_KEY });
      // „Alles gesehen“ hat keinen Hinweis zum Erfolg: Erst wenn Besetzung und Zahlen neu geladen sind, endet die Sicht „alles
      // gesehen“ der Ansichten (`useProjectNew`), sonst sprängen die alten Zahlen kurz zurück, und ein eben hochgeladenes
      // Asset bliebe bis zum Ende des Hinweises unsichtbar.
      if (action.kind === "seen" && action.state === "done") {
        void refreshed.then(() => heldActions.dismiss(action.id));
      }
    });
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", hidden);
      stop();
    };
  }, [queryClient]);

  return (
    // Kein `role="status"`: Das ist die Rolle der Ladeanzeigen, und die Seite soll fertig keine mehr haben.
    <div
      aria-live="polite"
      data-slot="held-notices"
      className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-50 flex flex-col items-center gap-2 px-2"
    >
      {noticesOf(actions).map(({ action, more }) => (
        <Notice key={action.id} action={action} more={more} />
      ))}
    </div>
  );
}
