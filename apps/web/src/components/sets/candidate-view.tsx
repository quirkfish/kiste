import type { Asset, Candidate, Version } from "@kiste/api";
import { LayoutGridIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CompareSlider } from "@/components/asset-detail/compare-slider";
import { MetadataPanel } from "@/components/asset-detail/metadata-panel";
import { OrientationEditProvider } from "@/components/asset-detail/model-orientation";
import { VersionByline } from "@/components/asset-detail/version-byline";
import { Viewer } from "@/components/asset-detail/viewer";
import { STAGE_SLOT, useStageFit } from "@/components/asset-detail/viewer-ui";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { Pins, PinsProvider } from "@/components/pins/pins-provider";
import { CandidateBadges, Kbd } from "@/components/sets/candidate-badges";
import { SpriteEditProvider } from "@/components/sprite/sprite-edit";
import { Button } from "@/components/ui/button";
import type { CandidateState } from "@/lib/candidates";
import { fileName } from "@/lib/candidates";
import { useFocusOnMount } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { seedOf, viewableImage } from "@/lib/version-info";

/**
 * „Bisher“ auf der Seite eines Sets: die aktuelle Version des Ziels, gegen die man einen Kandidaten hält. `name` steht auf
 * dem Bild und im Satz über der Bühne („Bisher · v2“).
 */
export type SetBefore = { target: { id: string; name: string }; version: Version; name: string };

/**
 * Was auf der Bühne steht: der Kandidat im Viewer der Seite eines Assets (mit Punkten, Sprite und Ausrichtung des Sets),
 * mit `before` der Vergleich. Sind beide Bilder, die der Browser zeigt, ist es der Schieberegler (Bisher links, der
 * Kandidat rechts, F-13); sonst steht „Bisher“ allein auf der Bühne, ohne Punkte (`Pins` leer): weder die Marker des
 * Kandidaten noch „Punkt setzen“.
 */
function CandidateStage({
  set,
  candidate,
  candidates,
  before,
}: {
  set: Asset;
  candidate: Candidate;
  candidates: readonly Candidate[];
  before?: SetBefore;
}) {
  const { t } = useTranslation();
  if (before) {
    if (viewableImage(before.version) && viewableImage(candidate)) {
      return (
        <CompareSlider
          key={`${before.version.id}/${candidate.id}`}
          asset={before.target}
          a={before.version}
          b={candidate}
          bAsset={set}
          names={{ a: before.name, b: `#${candidate.number}` }}
          bAlt={t("sets.origin.candidate", { number: candidate.number, name: set.name })}
        />
      );
    }
    // Ohne Punkte: Die des Kandidaten gehören nicht auf das Ziel, und ein neuer Punkt würde am Kandidaten mit einem Ort
    // im Ziel gespeichert.
    return (
      <Pins.Provider value={null}>
        <Viewer asset={{ ...before.target, type: set.type }} version={before.version} />
      </Pins.Provider>
    );
  }
  return (
    <SpriteEditProvider asset={set} shown={candidate} candidates={candidates}>
      <OrientationEditProvider asset={set} shown={candidate}>
        <Viewer asset={set} version={candidate} />
      </OrientationEditProvider>
    </SpriteEditProvider>
  );
}

/**
 * Große Ansicht eines Kandidaten (F-21, F-23; ADR 0029, Abschnitt 5): oben der Weg zurück zum Kontaktabzug (Esc), die
 * Überschrift, die Marken (Favorit des Agenten, Gewählt, Behalten), Dateiname, Seed und Herkunft; darunter links die Bühne
 * mit dem Kandidaten (oder dem Vergleich mit „Bisher“), rechts `facts` (die Angaben zum Set), Metadaten und die Kommentare
 * mit Punkten zu diesem Kandidaten, unter beiden über die ganze Breite `bar` (Filmstreifen und Urteilstasten, so in
 * einer Zeile, #427). Am Handy steht alles in einer Spalte, `bar` als letztes,
 * damit es unten am Rand kleben kann. Kommt die Ansicht aus dem Raster (`focusHeading`), nimmt ihre Überschrift den
 * Fokus: Die Kachel, auf der er lag, ist verschwunden, und der Screenreader liest, wo er ist.
 */
export function CandidateView({
  set,
  candidate,
  candidates,
  state,
  target,
  before,
  facts,
  bar,
  focusHeading = false,
  onBack,
}: {
  set: Asset;
  candidate: Candidate;
  /** Alle Kandidaten des Sets (für die Versionen im Kommentarbereich und die Gesamtzahl). */
  candidates: readonly Candidate[];
  state: CandidateState;
  /** Das Ziel des Sets als `projekt/asset`, für den Link der Wahl („Gewählt“, vor einer Entscheidung der Favorit). */
  target: string | null;
  /** Mit „Bisher“ steht der Vergleich auf der Bühne. */
  before?: SetBefore;
  /** Oben in der rechten Spalte, über den Metadaten: die Angaben zum Set (am Rechner, #427). */
  facts?: ReactNode;
  /** Unter Bühne und rechter Spalte: Filmstreifen und Urteilstasten; als Kind des Rasters setzt es seine Lage selbst (`lg:col-span-2`). */
  bar?: ReactNode;
  /** Der Fokus geht beim Erscheinen auf die Überschrift (nur der Wert beim ersten Rendern zählt). */
  focusHeading?: boolean;
  /** Zurück ins Raster (Esc). */
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnMount(focusHeading, heading);
  const seed = seedOf(candidate);
  const name = fileName(candidate);
  const stageSlot = useRef<HTMLDivElement>(null);
  const stageContent = useRef<HTMLDivElement>(null);
  useStageFit(stageSlot, stageContent);

  return (
    // Am Handy ohne eigene Boxen (`contents`): Die Leiste klebt dann im Rahmen der ganzen Seite, nicht nur unter dem Kopf
    // dieser Ansicht. Quer hielte sie sonst der Rand des Rasters zu tief (sie ist höher als der Platz darunter).
    <div
      data-slot="candidate-view"
      className="grid min-w-0 gap-3 max-lg:contents lg:flex lg:flex-1 lg:flex-col"
    >
      {/* Am Rechner eine Zeile, wo die Breite reicht: Zurück, Überschrift, Marken, Dateiname, Seed und Herkunft (#427). Am
          Handy zwei Zeilen wie zuvor (`contents`). */}
      <div className="min-w-0 max-lg:contents lg:flex lg:items-center lg:gap-x-4">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 lg:shrink-0">
          <Button type="button" variant="outline" aria-keyshortcuts="Escape" onClick={onBack}>
            <LayoutGridIcon />
            {/* Auf dem Handy nur das Symbol: Der Platz gehört dem Titel. */}
            <span className="max-md:sr-only">{t("sets.single.back")}</span>
            <Kbd>Esc</Kbd>
          </Button>
          {/* `tabIndex={-1}`: fokussierbar per Programm, nicht in der Tab-Reihenfolge; ohne Rahmen, es ist keine Bedienfläche. */}
          <h2 ref={heading} tabIndex={-1} className="type-row-title outline-none">
            {t("sets.single.title", { number: candidate.number, total: candidates.length })}
          </h2>
          <CandidateBadges candidate={candidate} state={state} target={target} />
        </div>
        {/* Am Rechner einzeilig: Ein langer Dateiname wird gekürzt (ganz im `title` und für Screenreader), statt die Zeile
            umzubrechen und die Bühne kleiner zu machen (#427). */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm lg:flex-1 lg:flex-nowrap lg:justify-end">
          {name && (
            <p title={name} className="mono text-muted-foreground lg:min-w-0 lg:truncate">
              {name}
            </p>
          )}
          {seed && (
            <p className="lg:shrink-0 lg:whitespace-nowrap">
              <span className="text-muted-foreground">{t("assetDetail.metadata.fact.seed")} </span>
              <span className="font-medium font-mono">{seed}</span>
            </p>
          )}
          <div className="lg:shrink-0 lg:whitespace-nowrap">
            <VersionByline version={candidate} />
          </div>
        </div>
      </div>
      <PinsProvider asset={set} shown={candidate}>
        {/* Am Rechner füllt dieses Raster den Platz unter dem Kopf (`basis-0 grow`): links die Bühne mit dem Rest neben
            „Bisher“-Satz und Werkzeugleiste (`useStageFit`), rechts Angaben, Metadaten und Kommentare, die darin scrollen;
            darunter die Leiste über beide Spalten.
            Beide Spalten tragen nichts zur Höhe bei (`h-0 min-h-full`), so kommt sie nie aus dem Inhalt. Die Zeile der Bühne
            ist mindestens 15 rem hoch (Werkzeugleiste, „Bisher“-Satz und 10 rem Bühne); darunter scrollt die Seite, statt dass die Bühne
            unter die Leiste rutscht (#419). */}
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-start gap-4 max-lg:contents lg:grow lg:basis-0 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[minmax(15rem,1fr)_auto]">
          <div ref={stageSlot} className={cn("min-w-0 lg:h-0 lg:min-h-full", STAGE_SLOT)}>
            <div ref={stageContent} className="grid min-w-0 gap-2">
              {before && (
                <p data-slot="set-before" className="text-muted-foreground text-sm">
                  {t("sets.before.showing", {
                    before: before.name,
                    target: before.target.name,
                    number: candidate.number,
                  })}
                </p>
              )}
              <CandidateStage
                set={set}
                candidate={candidate}
                candidates={candidates}
                before={before}
              />
            </div>
          </div>
          {/* Quer bei geringer Höhe folgt der Filmstreifen der Leiste gleich auf die Bühne; Angaben und Kommentare danach. */}
          <div className="grid min-w-0 content-start gap-4 lg:relative lg:-mx-1 lg:h-0 lg:min-h-full lg:overflow-y-auto lg:px-1 lg:pb-1 max-lg:[@media(max-height:30rem)]:order-1">
            {facts}
            <MetadataPanel version={candidate} />
            {/* Mit `key`: Ein angefangener Kommentar gehört zu diesem Kandidaten, nicht zum nächsten, zu dem man blättert. */}
            <CommentsPanel key={candidate.id} asset={set} versions={candidates} shown={candidate} />
          </div>
          {/* Ein Kind des Rasters, nicht eingepackt: Nur so klebt es am Handy unten (`sticky` gilt im Raster). */}
          {bar}
        </div>
      </PinsProvider>
    </div>
  );
}
