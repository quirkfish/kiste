import type { Asset, Candidate } from "@kiste/api";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon, ChevronRightIcon, LayoutGridIcon } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { MetadataPanel } from "@/components/asset-detail/metadata-panel";
import { OrientationEditProvider } from "@/components/asset-detail/model-orientation";
import { VersionByline } from "@/components/asset-detail/version-byline";
import { Viewer } from "@/components/asset-detail/viewer";
import { CommentsPanel } from "@/components/comments/comments-panel";
import { PinsProvider } from "@/components/pins/pins-provider";
import { CandidateActions, CandidateBadges, Kbd } from "@/components/sets/candidate-badges";
import { SpriteEditProvider } from "@/components/sprite/sprite-edit";
import { Button } from "@/components/ui/button";
import type { CandidateSearch, CandidateState } from "@/lib/candidates";
import { fileName } from "@/lib/candidates";
import { useFocusOnMount } from "@/lib/hooks";
import { seedOf } from "@/lib/version-info";

/**
 * Schaltfläche zum vorigen oder nächsten Kandidaten: ein Link, der den Eintrag der Einzelansicht im Verlauf ersetzt (die
 * Zurück-Taste führt so ins Raster, nicht durch alle gesehenen Kandidaten). Ohne Ziel gesperrt.
 */
function StepButton({
  set,
  search,
  target,
  direction,
  label,
}: {
  set: Asset;
  search: CandidateSearch;
  target?: Candidate;
  direction: "previous" | "next";
  label: string;
}) {
  const Icon = direction === "previous" ? ChevronLeftIcon : ChevronRightIcon;
  if (!target) {
    return (
      <Button variant="outline" size="icon" disabled aria-label={label}>
        <Icon />
      </Button>
    );
  }
  return (
    <Button asChild variant="outline" size="icon">
      <Link
        to="/p/$project/sets/$set"
        params={{ project: set.projectSlug, set: set.slug }}
        search={{ ...search, c: target.number }}
        replace
        aria-label={label}
        aria-keyshortcuts={direction === "previous" ? "ArrowLeft" : "ArrowRight"}
      >
        <Icon />
      </Link>
    </Button>
  );
}

/**
 * Einzelansicht eines Kandidaten (F-21, F-23): das Bild groß (der Viewer der Detailseite), Seed, Herkunft und Prompt,
 * darunter die Kommentare und Punkte zu diesem Kandidaten. Darüber stehen die Marken (Favorit des Agenten, Gewählt,
 * Behalten), **Nehmen** und **+ Behalten** (auf dem Handy groß, nur mit `write`), der Weg zurück ins Raster und zum
 * vorigen und nächsten Kandidaten; fehlt ein Nachbar, ist die Schaltfläche gesperrt. Kommt die Ansicht aus dem Raster
 * (`focusHeading`), nimmt ihre Überschrift den Fokus: Die Kachel, auf der er lag, ist verschwunden, und der Screenreader
 * liest, wo er ist.
 */
export function CandidateView({
  set,
  candidate,
  candidates,
  state,
  target,
  previous,
  next,
  search,
  focusHeading = false,
  onTake,
  onKeep,
  onBack,
}: {
  set: Asset;
  candidate: Candidate;
  /** Alle Kandidaten des Sets (für die Versionen im Kommentarbereich und die Gesamtzahl). */
  candidates: readonly Candidate[];
  state: CandidateState;
  /** Das Ziel des Sets als `projekt/asset`, für den Link der Wahl („Gewählt“, vor einer Entscheidung der Favorit). */
  target: string | null;
  previous?: Candidate;
  next?: Candidate;
  /** Adresse der Ansicht ohne die Einzelansicht. */
  search: CandidateSearch;
  /** Der Fokus geht beim Erscheinen auf die Überschrift (nur der Wert beim ersten Rendern zählt). */
  focusHeading?: boolean;
  /** Nehmen und Behalten; ohne fehlen die Knöpfe (nur mit `write` im Projekt). */
  onTake?: () => void;
  onKeep?: () => void;
  /** Zurück ins Raster (Esc). */
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusOnMount(focusHeading, heading);
  const seed = seedOf(candidate);
  const name = fileName(candidate);

  return (
    <div data-slot="candidate-view" className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" aria-keyshortcuts="Escape" onClick={onBack}>
          <LayoutGridIcon />
          {/* Auf dem Handy nur das Symbol: Der Platz gehört dem Titel und den Pfeilen. */}
          <span className="max-md:sr-only">{t("sets.single.back")}</span>
          <Kbd>Esc</Kbd>
        </Button>
        {/* `tabIndex={-1}`: fokussierbar per Programm, nicht in der Tab-Reihenfolge; ohne Rahmen, es ist keine Bedienfläche. */}
        <h2 ref={heading} tabIndex={-1} className="font-medium outline-none">
          {t("sets.single.title", { number: candidate.number, total: candidates.length })}
        </h2>
        <div className="ml-auto flex gap-1">
          <StepButton
            set={set}
            search={search}
            target={previous}
            direction="previous"
            label={t("sets.single.previous")}
          />
          <StepButton
            set={set}
            search={search}
            target={next}
            direction="next"
            label={t("sets.single.next")}
          />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        <CandidateBadges candidate={candidate} state={state} target={target} />
        {onTake && onKeep && (
          <CandidateActions
            candidate={candidate}
            state={state}
            keys
            className="max-md:w-full max-md:[&>*]:min-w-0 max-md:[&>*]:flex-1"
            onTake={onTake}
            onKeep={onKeep}
          />
        )}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        {name && <p className="mono text-muted-foreground">{name}</p>}
        {seed && (
          <p>
            <span className="text-muted-foreground">{t("assetDetail.metadata.fact.seed")} </span>
            <span className="font-medium font-mono">{seed}</span>
          </p>
        )}
        <VersionByline version={candidate} />
      </div>
      <PinsProvider asset={set} shown={candidate}>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="min-w-0">
            <SpriteEditProvider asset={set} shown={candidate} candidates={candidates}>
              <OrientationEditProvider asset={set} shown={candidate}>
                <Viewer asset={set} version={candidate} />
              </OrientationEditProvider>
            </SpriteEditProvider>
          </div>
          <div className="grid min-w-0 gap-4">
            <MetadataPanel version={candidate} />
            {/* Mit `key`: Ein angefangener Kommentar gehört zu diesem Kandidaten, nicht zum nächsten, zu dem man blättert. */}
            <CommentsPanel key={candidate.id} asset={set} versions={candidates} shown={candidate} />
          </div>
        </div>
      </PinsProvider>
    </div>
  );
}
