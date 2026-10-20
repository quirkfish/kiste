import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { CheckIcon, StarIcon } from "lucide-react";
import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import type { SharedImageView } from "@/components/asset-detail/use-image-view";
import { DraftPinsProvider, type PointStore } from "@/components/pins/draft-pins";
import type { PointHandle } from "@/components/pins/pins-provider";
import { FinaleMedia, type FinaleModelView } from "@/components/sets/finale/finale-media";
import { Badge } from "@/components/ui/badge";
import { isPromotable } from "@/lib/candidates";
import { autoFacts, type FactKey, seedOf } from "@/lib/version-info";

/** Die Angaben, die der Vergleich zeigt, in dieser Reihenfolge: Maße, Dreiecke, Meshes, Kanten; Format und Größe als Rest. */
const FACTS: readonly FactKey[] = [
  "dimensions",
  "triangles",
  "meshes",
  "boundingBox",
  "format",
  "size",
];

/**
 * Eine Karte des Finales: Nummer, Favorit, Seed, die Vorschau, die Angaben (Maße, Dreiecke, …) und die Wahl **Bester**.
 * Die Karte des Besten trägt einen Rahmen in der Signalfarbe und die Punkte (`DraftPinsProvider`); die anderen zeigen nur
 * die Vorschau. Ein übernommener Kandidat nennt sein Ziel und lässt sich nicht noch einmal wählen.
 */
export function FinaleCard({
  set,
  candidate,
  isBest,
  store,
  shared,
  model,
  toolRef,
  onBest,
}: {
  set: Asset;
  candidate: Candidate;
  isBest: boolean;
  store: PointStore;
  shared?: SharedImageView;
  model: FinaleModelView;
  /** Das Werkzeug „Punkt setzen“ der Bühne dieser Karte, wenn sie Bild oder Modell hat (nur die Karte des Besten bekommt es). */
  toolRef?: Ref<PointHandle>;
  onBest: () => void;
}) {
  const { t, i18n } = useTranslation();
  const seed = seedOf(candidate);
  const facts = autoFacts(candidate, i18n.resolvedLanguage).filter((fact) =>
    FACTS.includes(fact.key),
  );
  const [project = set.projectSlug, asset = ""] = candidate.promoted?.ref.split("/") ?? [];
  const name = t("sets.candidate", { number: candidate.number });

  return (
    <article
      aria-label={name}
      data-number={candidate.number}
      className={cn(
        "grid min-w-0 content-start gap-2.5 rounded-xl border bg-card p-3",
        isBest && "outline-2 outline-offset-2 outline-signal",
      )}
    >
      <header className="flex items-center gap-2">
        <h2 className="mono font-semibold text-[13px]">#{candidate.number}</h2>
        {candidate.mark === "favorite" && (
          <StarIcon
            aria-label={t("sets.mark.favorite")}
            className="size-3.5 fill-amber-500 text-amber-500"
          />
        )}
        {candidate.promoted && (
          <Badge className="gap-1 bg-green-100 text-green-900 dark:bg-green-500/20 dark:text-green-200">
            <CheckIcon className="size-3" aria-hidden />
            <Link
              to="/p/$project/a/$asset"
              params={{ project, asset }}
              search={{ v: undefined }}
              className="underline"
            >
              {candidate.promoted.ref}
            </Link>
          </Badge>
        )}
        {seed && (
          <span className="mono ml-auto text-muted-foreground text-xs">
            {t("finale.card.seed", { seed })}
          </span>
        )}
      </header>
      <div className="min-w-0 overflow-hidden rounded-lg">
        <DraftPinsProvider store={store} asset={set} shown={candidate} active={isBest}>
          <FinaleMedia
            set={set}
            candidate={candidate}
            shared={shared}
            model={model}
            toolRef={toolRef}
          />
        </DraftPinsProvider>
      </div>
      {facts.length > 0 && (
        <dl className="mono grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
          {facts.map((fact) => (
            <div key={fact.key} className="contents">
              <dt className="text-muted-foreground">
                {t(`assetDetail.metadata.fact.${fact.key}`)}
              </dt>
              <dd className="break-words">{fact.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <label
        className={cn(
          "flex min-h-9 items-center gap-2 rounded-lg border px-3 font-semibold text-[13.5px]",
          isBest && "border-signal bg-signal/10 text-signal",
          !isPromotable(candidate) && "opacity-50",
        )}
      >
        <input
          type="radio"
          name="best"
          className="size-4 accent-signal"
          checked={isBest}
          disabled={!isPromotable(candidate)}
          onChange={onBest}
        />
        {t("finale.card.best")}
      </label>
    </article>
  );
}
