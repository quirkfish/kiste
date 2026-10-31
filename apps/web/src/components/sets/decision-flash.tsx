import { Link } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** Was eine Entscheidung hinterlässt: der Satz, das Set und, wenn übernommen wurde, das Ziel. */
export type Flash = {
  message: string;
  set: { projectSlug: string; slug: string };
  asset?: { projectSlug: string; slug: string };
};

/** So lange steht der Hinweis; Asset und Set bleiben danach über Bibliothek und Eingang erreichbar. */
const FLASH_MS = 10_000;

// Außerhalb von React: Die Ansicht, die entschieden hat, ist beim Anzeigen schon weg (es geht zum nächsten Set).
let current: Flash | null = null;
const listeners = new Set<() => void>();
function setFlash(flash: Flash | null) {
  current = flash;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const showFlash = (flash: Flash) => setFlash(flash);

/**
 * Der Hinweis nach einer Entscheidung am oberen Rand: was geschehen ist, dazu die Links zum neuen Asset und zurück zum Set
 * (zum Zurücknehmen oder um weitere Kandidaten zu übernehmen). Liegt einmal über der ganzen App.
 */
export function DecisionFlash() {
  const { t } = useTranslation();
  const flash = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    if (!flash) return;
    const timer = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flash]);
  // Verlässt jemand die App (Abmelden), gilt der Hinweis nicht mehr.
  useEffect(() => () => setFlash(null), []);

  return (
    // Kein `role="status"`: Das ist die Rolle der Ladeanzeigen, und die Seite soll fertig keine mehr haben.
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-[max(0.5rem,env(safe-area-inset-top))] z-50 flex justify-center px-2"
    >
      {flash && (
        <div className="pointer-events-auto flex items-center gap-2 rounded-xl border bg-card py-1.5 pr-1.5 pl-4 text-sm shadow-lg">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p className="font-semibold">{flash.message}</p>
            {flash.asset && (
              <Link
                to="/p/$project/a/$asset"
                params={{ project: flash.asset.projectSlug, asset: flash.asset.slug }}
                search={{ v: undefined }}
                className="underline underline-offset-3 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
                onClick={() => setFlash(null)}
              >
                {t("inbox.header.openAsset")}
              </Link>
            )}
            <Link
              to="/p/$project/sets/$set"
              params={{ project: flash.set.projectSlug, set: flash.set.slug }}
              search={{ c: undefined, mark: undefined, size: undefined }}
              className="underline underline-offset-3 max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
              onClick={() => setFlash(null)}
            >
              {t("sets.flash.backToSet")}
            </Link>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="max-lg:size-11"
            aria-label={t("common.close")}
            onClick={() => setFlash(null)}
          >
            <XIcon />
          </Button>
        </div>
      )}
    </div>
  );
}
